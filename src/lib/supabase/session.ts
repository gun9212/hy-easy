import { isAuthError, isAuthRetryableFetchError } from "@supabase/supabase-js";
import type { SchoolClaims } from "../auth-policy";

/** One Supabase request, above Supabase's default 8 s statement limit so the database's own error arrives first. */
export const REQUEST_TIMEOUT_MS = 10_000;
/** The whole session check. supabase-js alone retries a failing token refresh for up to 30 s. */
export const SESSION_TIMEOUT_MS = 5_000;

/**
 * Database options for every web client. supabase-js retries a failed read up to 3 times, 1, 2 and 4 s apart, and
 * counts the time limit above as a failure, so one stuck read could hold a page for about 47 s instead of 10 s.
 */
export const DB_OPTIONS = { retry: false } as const;

export class DeadlineError extends Error {
  readonly code = "TIMEOUT";
}

/** Rejects with DeadlineError if the work takes too long. The work itself is not cancelled. */
export function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineError(`No answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

const unavailable = () => new Response(null, { status: 503 });

/**
 * fetch for one Supabase client (one per request). Every request has a time limit, and token refreshes share one, so
 * no refresh is sent after the session check gave up. supabase-js deletes the session when a refresh fails with
 * anything but 502, 503 or 504. Other server errors and rate limits are outages too, so they are passed on as 503.
 */
export function supabaseFetch(
  send: typeof fetch = fetch,
  requestMs = REQUEST_TIMEOUT_MS,
  sessionMs = SESSION_TIMEOUT_MS,
): typeof fetch {
  let refreshDeadline: AbortSignal | undefined;
  let rateLimited = false;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const isRefresh = url.pathname.endsWith("/auth/v1/token") && url.searchParams.get("grant_type") === "refresh_token";
    const isKeys = url.pathname.endsWith("/auth/v1/.well-known/jwks.json");
    // supabase-js retries a 503. Answer those retries here instead of adding to the rate limit.
    if (isRefresh && rateLimited) return unavailable();

    const signals = [AbortSignal.timeout(requestMs)];
    if (init?.signal) signals.push(init.signal);
    if (isRefresh) signals.push((refreshDeadline ??= AbortSignal.timeout(sessionMs)));
    const response = await send(input, { ...init, signal: AbortSignal.any(signals) });
    if (!isRefresh && !isKeys) return response;
    if (response.status === 429) rateLimited = isRefresh;
    return response.status === 429 || response.status >= 500 ? unavailable() : response;
  };
}

type ClaimsReader = {
  getClaims(): Promise<{ data: { claims: SchoolClaims } | null; error: unknown }>;
};
export type SessionCheck<C> = { status: "ok"; claims: C } | { status: "signed-out" } | { status: "unavailable" };

/** Whether the auth server could not answer, which says nothing about the session. */
export function isAuthOutage(error: unknown): boolean {
  if (isAuthRetryableFetchError(error)) return true;
  const status = isAuthError(error) ? error.status : undefined;
  return status !== undefined && (status === 429 || status >= 500);
}

/** Reads the signed-in user's token claims, and keeps an auth outage apart from being signed out. */
export async function checkSession<A extends ClaimsReader>(
  auth: A,
  ms = SESSION_TIMEOUT_MS,
): Promise<SessionCheck<NonNullable<Awaited<ReturnType<A["getClaims"]>>["data"]>["claims"]>> {
  try {
    const { data, error } = await withDeadline(auth.getClaims(), ms);
    if (error && isAuthOutage(error)) return { status: "unavailable" };
    if (error || !data?.claims.sub) return { status: "signed-out" };
    return { status: "ok", claims: data.claims };
  } catch (error) {
    if (error instanceof DeadlineError) return { status: "unavailable" };
    throw error;
  }
}
