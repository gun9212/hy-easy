// Automatic operator login through the Hanyang portal (api.hanyang.ac.kr OAuth).
// Form structure measured on 2026-11-10. Credentials come only from the environment
// (HYWEP_ID / HYWEP_PW: .env.local locally, Secret Manager in the cloud) and are never logged.
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Page, Request, Response } from "playwright";
import { z } from "zod";
import { HywepUnavailable, openHywep, SessionExpired, sourceUrl, type Selectors } from "./adapter";

const HYWEP_INDEX = "https://hywep.hanyang.ac.kr/index.do";
const PORTAL_LOGIN = /^https:\/\/api\.hanyang\.ac\.kr\/oauth\/login/;
const HYWEP_PAGE = /^https:\/\/hywep\.hanyang\.ac\.kr\//;
const PORTAL_FORM = { id: "#uid", password: "#upw", submit: "#login_btn" } as const;
/** `topLogin('1')` is the student login on the HY-WEP index page. */
const STUDENT_LOGIN_SCRIPT = "topLogin('1')";
const LOGIN_TIMEOUT_MS = 30_000;
/** Stop retrying the same portal password after this many consecutive failures to avoid locking the account. */
export const MAX_LOGIN_FAILURES = 3;
const HASH_BYTES = 32;

export type Credentials = { id: string; password: string };
export type SessionResult = "reused" | "logged_in";

export type LoginFailureReason =
  | "PORTAL_NOT_REACHED"
  | "PORTAL_FORM_FILL_FAILED"
  | "PORTAL_REJECTED_OR_TIMEOUT"
  | "NOT_AUTHENTICATED_AFTER_LOGIN";

export class LoginFailed extends Error {
  readonly reason: LoginFailureReason;
  /**
   * False when the failure happened before the password was submitted (the portal could not be reached or form fill
   * failed), so it says nothing about the password and must not count toward the lockout guard.
   */
  readonly credentialsSubmitted: boolean;
  constructor(reason: LoginFailureReason, credentialsSubmitted = true) {
    super(`LOGIN_FAILED: ${reason}`);
    this.reason = reason;
    this.credentialsSubmitted = credentialsSubmitted;
  }
}

export class LoginBlocked extends Error {
  constructor() {
    super("LOGIN_BLOCKED");
  }
}

const loginGuardSchema = z.object({
  salt: z.string().regex(/^[0-9a-f]{32}$/),
  credentialHash: z.string().regex(/^[0-9a-f]{64}$/),
  failures: z.number().int().min(1),
});
export type LoginGuard = z.infer<typeof loginGuardSchema>;

function hashCredentials(credentials: Credentials, saltHex: string): Buffer {
  return scryptSync(`${credentials.id}\0${credentials.password}`, Buffer.from(saltHex, "hex"), HASH_BYTES);
}

function matchesCredentials(guard: LoginGuard, credentials: Credentials): boolean {
  const expected = Buffer.from(guard.credentialHash, "hex");
  if (expected.length !== HASH_BYTES) return false;
  const actual = hashCredentials(credentials, guard.salt);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Parses the stored login-failure guard; empty or malformed values fall back to null (unblocked). */
export function parseLoginGuard(value: unknown): LoginGuard | null {
  const parsed = loginGuardSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * True when these exact credentials have already hit the failure limit. Updating HYWEP_ID or HYWEP_PW in
 * Secret Manager changes the salted hash match, so the next run automatically retries the new credentials.
 */
export function isLoginBlocked(
  guard: LoginGuard | null,
  credentials: Credentials | null,
  maxFailures = MAX_LOGIN_FAILURES,
): boolean {
  if (!guard || !credentials || guard.failures < maxFailures) return false;
  return matchesCredentials(guard, credentials);
}

/** Increments consecutive failures for the same credentials, or starts at 1 for fresh credentials. */
export function recordLoginFailure(guard: LoginGuard | null, credentials: Credentials): LoginGuard {
  if (guard && matchesCredentials(guard, credentials)) return { ...guard, failures: guard.failures + 1 };
  const salt = randomBytes(16).toString("hex");
  const credentialHash = hashCredentials(credentials, salt).toString("hex");
  return { salt, credentialHash, failures: 1 };
}

export function credentialsFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Credentials | null {
  const id = env.HYWEP_ID?.trim();
  const password = env.HYWEP_PW;
  return id && password ? { id, password } : null;
}

async function isAuthenticated(page: Page, s: Selectors): Promise<boolean> {
  return (await page.locator(s.authenticated).count()) > 0;
}

/**
 * Follows where the sign-in goes after the password is submitted. Only the latest main-frame request counts: a
 * redirect that passes through HY-WEP and ends on the portal again is a rejection, not a HY-WEP outage.
 */
function watchReturn(page: Page) {
  let latest: Request | null = null;
  let serverError = false;
  const isMainNavigation = (request: Request) => request.isNavigationRequest() && request.frame() === page.mainFrame();
  const onRequest = (request: Request) => {
    if (!isMainNavigation(request)) return;
    latest = request;
    serverError = false;
  };
  const onResponse = (response: Response) => {
    if (response.request() === latest) serverError = response.status() >= 500;
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  return {
    /** The portal sent the browser back to HY-WEP, whether or not HY-WEP answered. */
    returned: () => latest !== null && HYWEP_PAGE.test(latest.url()),
    serverError: () => serverError,
    stop: () => {
      page.off("request", onRequest);
      page.off("response", onResponse);
    },
  };
}

/**
 * Logs in with the operator's portal account. Throws LoginFailed without revealing input values, or HywepUnavailable
 * when HY-WEP is down. A submit that stays on the portal counts as a rejected password even if it only timed out:
 * the rejection page is not known, and submitting a wrong password on every run could lock the account.
 * Returns whether HY-WEP answered the return from the portal without a server error.
 */
export async function loginWithPassword(page: Page, credentials: Credentials): Promise<boolean> {
  await openHywep(page, HYWEP_INDEX, LOGIN_TIMEOUT_MS);
  await Promise.all([
    page.waitForURL(PORTAL_LOGIN, { timeout: LOGIN_TIMEOUT_MS }),
    page.evaluate(STUDENT_LOGIN_SCRIPT),
  ]).catch(() => {
    throw new LoginFailed("PORTAL_NOT_REACHED", false);
  });

  // Catch Playwright form-fill errors and replace them with a fixed code so credentials never appear in error text.
  await page
    .locator(PORTAL_FORM.id)
    .fill(credentials.id)
    .catch(() => {
      throw new LoginFailed("PORTAL_FORM_FILL_FAILED", false);
    });
  await page
    .locator(PORTAL_FORM.password)
    .fill(credentials.password)
    .catch(() => {
      throw new LoginFailed("PORTAL_FORM_FILL_FAILED", false);
    });
  const back = watchReturn(page);
  try {
    await Promise.all([
      page.waitForURL(HYWEP_PAGE, { timeout: LOGIN_TIMEOUT_MS }),
      page.locator(PORTAL_FORM.submit).click(),
    ]).catch(() => {
      if (back.returned()) throw new HywepUnavailable();
      throw new LoginFailed("PORTAL_REJECTED_OR_TIMEOUT");
    });
    return !back.serverError();
  } finally {
    back.stop();
  }
}

/**
 * Opens the list page with the stored session; logs in again only when the session has expired.
 * Without credentials an expired session stays a SessionExpired error.
 */
export async function ensureSession(
  page: Page,
  s: Selectors,
  listUrl: string,
  credentials: Credentials | null,
): Promise<SessionResult> {
  const url = sourceUrl(listUrl);
  // During an outage the sign-in marker is missing too, so check the response before submitting the password.
  await openHywep(page, url, LOGIN_TIMEOUT_MS);
  if (await isAuthenticated(page, s)) return "reused";
  if (!credentials) throw new SessionExpired();

  const returnedCleanly = await loginWithPassword(page, credentials);
  await openHywep(page, url, LOGIN_TIMEOUT_MS);
  if (await isAuthenticated(page, s)) return "logged_in";
  // HY-WEP failed while it was creating the session.
  if (!returnedCleanly) throw new HywepUnavailable();
  throw new LoginFailed("NOT_AUTHENTICATED_AFTER_LOGIN");
}
