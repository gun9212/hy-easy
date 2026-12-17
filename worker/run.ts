import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { classificationInput, sourceHash, stableHash } from "../src/lib/normalize";
import {
  classify,
  failedCallUsage,
  isServiceError,
  modelFor,
  PROMPT_VERSION,
  TAXONOMY_VERSION,
  type Provider,
} from "../src/lib/classifier";
import { recordClassificationCall } from "../src/lib/classification-ledger";
import type { Posting, PostingAttachment } from "../src/lib/domain";
import {
  dismissDialogs,
  HywepUnavailable,
  openHywep,
  parseScheduleOverride,
  readAttachment,
  readDetail,
  readListPage,
  readScheduleCardIds,
  readScheduleUrls,
  selectorsSchema,
  SessionExpired,
  sourceUrl,
} from "./adapter";
import {
  credentialsFromEnv,
  ensureSession,
  isLoginBlocked,
  LoginBlocked,
  LoginFailed,
  parseLoginGuard,
  recordLoginFailure,
  type Credentials,
  type LoginGuard,
} from "./portal-login";
import { loadSession, saveSession, sessionLocation } from "./session-store";
import { listRowHash, newerSchedules } from "./hywep-fields";
import { planListSync } from "./list-sync";
import { requeueStalePrompts } from "./requeue";
import { withAttachment } from "./attachments";
import { safeCollectorErrorCode } from "./error-codes";

const LOGIN_GUARD_STATE = "hywep_login";

const config = z
  .object({
    NEXT_PUBLIC_SUPABASE_URL: z.url(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
    HYWEP_LIST_URL: z.url(),
    HYWEP_SELECTORS_FILE: z.string().min(1),
  })
  .parse(process.env);
const selectors = selectorsSchema.parse(JSON.parse(await readFile(config.HYWEP_SELECTORS_FILE, "utf8")));
if (!selectors.verified)
  throw new Error("SELECTORS_NOT_VERIFIED: 실제 로그인 화면에서 선택자를 검증한 뒤 verified=true로 설정하세요.");
const startUrl = sourceUrl(config.HYWEP_LIST_URL),
  db = createClient(config.NEXT_PUBLIC_SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    // supabase-js retries failed reads with waits of up to 7 s. Keep the failure handling the outage tests cover.
    db: { retry: false },
  });
const startedAt = Date.now(),
  owner = randomUUID(),
  deadline = startedAt + 210_000;
// About 2.3 s per posting: 40 fit well inside the deadline after list sync (~35 s), and the loop still stops at the deadline.
const CLASSIFY_PER_RUN = 40;
const check = <T extends { error: unknown }>(result: T): T => {
  if (result.error) throw result.error;
  return result;
};
const lock = check(await db.rpc("acquire_collector_lock", { p_owner: owner }));
if (!lock.data) {
  console.log("Another collection is running; skipped.");
  process.exit(0);
}
const runId = owner;
check(await db.from("collector_runs").insert({ id: runId }));
// A pending item keeps its list row: status, deadline and counts only exist on the list page.
const pendingSchema = z.object({ id: z.string(), url: z.string(), fields: z.record(z.string(), z.string()) });
const stateSchema = z.object({
  schedulesLoaded: z.boolean(),
  queue: z.array(z.string()),
  pending: z.array(pendingSchema),
  seenPages: z.array(z.string()),
  seenIds: z.array(z.string()),
});
type State = z.infer<typeof stateSchema>;
let checked = 0,
  changed = 0,
  detailsRead = 0,
  detailFailed = 0,
  status = "success",
  errorCode: string | null = null,
  leaseLost = false;
const heartbeat = setInterval(() => {
  void db
    .from("collector_locks")
    .update({ expires_at: new Date(Date.now() + 480_000).toISOString() })
    .eq("name", "hywep")
    .eq("owner", owner)
    .select("owner")
    .then(r => {
      if (r.error || !r.data?.length) leaseLost = true;
    });
}, 30_000);
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let state: State = { schedulesLoaded: false, queue: [], pending: [], seenPages: [], seenIds: [] };
let loginGuard: LoginGuard | null = null;
const credentials: Credentials | null = credentialsFromEnv();
try {
  const stored = check(await db.from("collector_state").select("value").eq("name", "hywep").maybeSingle()).data;
  if (stored?.value && Object.keys(stored.value).length) state = stateSchema.parse(stored.value);
  const storedGuard = check(
    await db.from("collector_state").select("value").eq("name", LOGIN_GUARD_STATE).maybeSingle(),
  ).data;
  loginGuard = parseLoginGuard(storedGuard?.value);
  const sessionAt = sessionLocation();
  const storedSession = await loadSession(sessionAt);
  browser = await chromium.launch({ headless: true });
  // Storage state contains cookies/localStorage only and is never logged.
  const context = await browser.newContext(storedSession ? { storageState: storedSession } : {});
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  dismissDialogs(page);
  // Stop retrying the same password after 3 consecutive failures until Secret Manager credentials change.
  const loginBlocked = isLoginBlocked(loginGuard, credentials);
  const session = await ensureSession(page, selectors, startUrl, loginBlocked ? null : credentials).catch(
    (e: unknown) => {
      if (loginBlocked && e instanceof SessionExpired) throw new LoginBlocked();
      throw e;
    },
  );
  if (session === "logged_in") {
    await saveSession(sessionAt, await context.storageState());
    if (loginGuard) {
      check(await db.from("collector_state").upsert({ name: LOGIN_GUARD_STATE, value: {} }));
      loginGuard = null;
    }
  }
  const visited = new Set(state.seenIds);
  while (Date.now() < deadline - 30_000) {
    if (leaseLost) throw new Error("COLLECTOR_LEASE_LOST");
    if (state.pending.length) {
      const link = state.pending[0];
      try {
        // Postings whose tasks only point to an attached file also get the file's text (worker/attachments.ts).
        const { posting, retrySoon } = await withAttachment(
          await readDetail(page, selectors, link),
          () => readAttachment(page, selectors),
          async () =>
            (check(
              await db
                .from("postings")
                .select("attachment:document->attachment")
                .eq("source_id", link.id)
                .maybeSingle(),
            ).data?.attachment as PostingAttachment | null) ?? null,
        );
        if (leaseLost) throw new Error("COLLECTOR_LEASE_LOST");
        const result = check(
          await db.rpc("sync_posting", {
            p_document: posting,
            p_content_hash: sourceHash(posting),
            p_classification_hash: stableHash(classificationInput(posting)),
          }),
        );
        // Left unchecked, the next collection reads this detail (and its attachment) again instead of in 24h.
        if (!retrySoon)
          check(await db.rpc("mark_detail_checked", { p_source_id: link.id, p_list_hash: listRowHash(link.fields) }));
        checked++;
        detailsRead++;
        if (result.data) changed++;
      } catch (e) {
        if (e instanceof SessionExpired || leaseLost) throw e;
        detailFailed++;
        // Structured log line: Cloud Monitoring distinguishes repeated detail failures from normal CHECKPOINT_SAVED runs.
        console.error(
          JSON.stringify({
            severity: "ERROR",
            event: "detail_read_failed",
            sourceId: link.id,
            errorCode: "DETAIL_READ_FAILED",
            reason: safeCollectorErrorCode(e, "DETAIL_READ_FAILED"),
          }),
        );
        status = "partial";
        errorCode = "DETAIL_READ_FAILED";
      }
      state.pending.shift();
      visited.add(link.id);
      state.seenIds = [...visited];
    } else if (state.queue.length) {
      const url = sourceUrl(state.queue[0]);
      if (state.seenPages.includes(url)) throw new Error("PAGINATION_LOOP");
      await openHywep(page, url);
      const result = await readListPage(page, selectors);
      state.seenPages.push(url);
      state.queue = [...(result.nextUrl ? [result.nextUrl] : []), ...state.queue.slice(1)];
      // Only new, list-changed or stale (>24h) rows open a detail page; the rest just refresh counts.
      const rows = result.rows.filter(r => !visited.has(r.id));
      const known =
        check(
          await db
            .from("postings")
            .select("source_id,list_hash,detail_checked_at")
            .in(
              "source_id",
              rows.map(r => r.id),
            ),
        ).data ?? [];
      const plan = planListSync(
        rows,
        new Map(known.map(k => [k.source_id, { listHash: k.list_hash, detailCheckedAt: k.detail_checked_at }])),
      );
      if (plan.touch.length) {
        check(await db.rpc("touch_postings", { p_items: plan.touch }));
        checked += plan.touch.length;
      }
      for (const t of plan.touch) visited.add(t.source_id);
      state.seenIds = [...visited];
      state.pending = plan.detail.map(d => d.row);
    } else if (!state.schedulesLoaded) {
      // The list page shows one card per open term (schedule); each term is paged separately.
      await openHywep(page, startUrl);
      state.queue = await readScheduleUrls(page, selectors, parseScheduleOverride(process.env.HYWEP_SCHEDULES));
      state.schedulesLoaded = true;
      // A new round can open while HY-WEP still selects the old one by default. Report it instead of guessing:
      // the operator adds it with HYWEP_SCHEDULES (docs/HYWEP-STRUCTURE.md §2).
      const collecting = state.queue.map(url => new URL(url).searchParams.get("schedule") ?? "").filter(Boolean);
      const newer = newerSchedules(await readScheduleCardIds(page), collecting);
      if (newer.length)
        console.error(
          JSON.stringify({ severity: "WARNING", event: "newer_schedule_found", schedules: newer, collecting }),
        );
    } else break;
    // A posting missing from the list is never interpreted as closure; it is simply left unchanged.
    // Checkpoint after every successful list/detail operation, before process termination.
    check(await db.from("collector_state").upsert({ name: "hywep", value: state }));
  }
  const complete = state.schedulesLoaded && !state.pending.length && !state.queue.length;
  check(await db.from("collector_state").upsert({ name: "hywep", value: complete ? {} : state }));
  // Keep 180-day activity_days retention enforced on collector schedule too (backup/run.sh also runs it twice daily).
  await Promise.resolve(db.rpc("purge_expired_activity_days", { p_retention_days: 180 })).catch(() => null);
  if (!complete) {
    status = "partial";
    errorCode ??= "CHECKPOINT_SAVED";
  }
  if (process.env.AI_CLASSIFICATION_ENABLED === "true") {
    const provider = z
      .enum(["claude", "anthropic", "gemini"])
      .parse(process.env.MODEL_PROVIDER || "claude") as Provider;
    // Once new and changed postings are done, postings classified under an older prompt take the free slots.
    // A failure here only delays re-classification; it must not fail the run.
    await requeueStalePrompts(db, PROMPT_VERSION, CLASSIFY_PER_RUN).catch(() =>
      console.error(JSON.stringify({ severity: "WARNING", event: "requeue_failed", errorCode: "REQUEUE_FAILED" })),
    );
    const queue =
      check(
        await db.from("classification_queue").select("*").lt("attempts", 3).order("updated_at").limit(CLASSIFY_PER_RUN),
      ).data ?? [];
    for (const job of queue) {
      if (Date.now() > deadline - 35_000 || leaseLost) break;
      // Set once this job's model call is in the ledger, so a later save failure is not logged a second time.
      let recorded = false;
      try {
        const row = check(
          await db.from("postings").select("document,classification_hash").eq("id", job.posting_id).maybeSingle(),
        ).data;
        if (!row || row.classification_hash !== job.input_hash) continue;
        const result = await classify(classificationInput(row.document as Posting), provider);
        const calledAt = new Date().toISOString();
        // The call is billed whether or not the result saves, so it goes in the ledger first.
        await recordClassificationCall(db, {
          postingId: job.posting_id,
          inputHash: job.input_hash,
          provider,
          model: result.model,
          promptVersion: result.promptVersion,
          taxonomyVersion: result.taxonomyVersion,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          costUsd: result.costUsd,
          status: "succeeded",
          source: "collector",
          calledAt,
        });
        recorded = true;
        check(
          await db.from("classifications").upsert({
            posting_id: job.posting_id,
            result: result.classification,
            input_hash: job.input_hash,
            provider,
            model: result.model,
            prompt_version: result.promptVersion,
            taxonomy_version: result.taxonomyVersion,
            input_tokens: result.inputTokens,
            output_tokens: result.outputTokens,
            cost_usd: result.costUsd,
            created_at: calledAt,
          }),
        );
        check(
          await db
            .from("classification_queue")
            .delete()
            .eq("posting_id", job.posting_id)
            .eq("input_hash", job.input_hash),
        );
      } catch (e) {
        // A bad key, rate limit or outage is not this posting's fault: keep its attempts and stop this run's
        // classification (the rest would fail the same way). The next run retries the same jobs.
        const serviceError = isServiceError(e);
        // Structured log line: Cloud Logging counts these for the "AI classification failing" alert.
        console.error(
          JSON.stringify({
            severity: "ERROR",
            event: "classification_failed",
            postingId: job.posting_id,
            attempt: serviceError ? job.attempts : job.attempts + 1,
            serviceError,
            message: e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200),
          }),
        );
        if (serviceError) {
          check(
            await db
              .from("classification_queue")
              .update({ last_error: "MODEL_SERVICE_ERROR" })
              .eq("posting_id", job.posting_id)
              .eq("input_hash", job.input_hash),
          );
          break;
        }
        // Only calls that reached the model are logged, with the tokens a refused or truncated answer still billed.
        const usage = recorded ? null : failedCallUsage(e);
        if (usage)
          await recordClassificationCall(db, {
            postingId: job.posting_id,
            inputHash: job.input_hash,
            provider,
            model: modelFor(provider),
            promptVersion: PROMPT_VERSION,
            taxonomyVersion: TAXONOMY_VERSION,
            ...usage,
            status: "failed",
            source: "collector",
          });
        check(
          await db
            .from("classification_queue")
            .update({
              attempts: job.attempts + 1,
              last_error: "CLASSIFICATION_REQUIRES_REVIEW",
              updated_at: new Date().toISOString(),
            })
            .eq("posting_id", job.posting_id)
            .eq("input_hash", job.input_hash),
        );
      }
    }
  }
} catch (e) {
  let reason: string;
  if (e instanceof LoginBlocked) {
    status = "session_expired";
    errorCode = "LOGIN_BLOCKED";
    reason = "LOGIN_BLOCKED";
  } else if (e instanceof LoginFailed && !e.credentialsSubmitted) {
    // Only a submitted password counts: an unreachable portal or form-fill failure must not lock out correct credentials.
    status = "failed";
    errorCode = "PORTAL_LOGIN_UNAVAILABLE";
    reason = e.reason;
  } else if (e instanceof LoginFailed) {
    if (credentials) {
      const nextGuard = recordLoginFailure(loginGuard, credentials);
      // Supabase reports write errors in the result instead of rejecting, so check both.
      const saved = await Promise.resolve(
        db.from("collector_state").upsert({ name: LOGIN_GUARD_STATE, value: nextGuard }),
      ).catch((error: unknown) => ({ error }));
      if (saved.error)
        console.error(
          JSON.stringify({ severity: "ERROR", event: "login_guard_save_failed", failures: nextGuard.failures }),
        );
    }
    status = "session_expired";
    errorCode = "LOGIN_FAILED";
    reason = e.reason;
  } else if (e instanceof SessionExpired) {
    status = "session_expired";
    errorCode = "SESSION_EXPIRED";
    reason = "SESSION_EXPIRED";
  } else if (e instanceof HywepUnavailable) {
    status = "failed";
    errorCode = "HYWEP_UNAVAILABLE";
    reason = "HYWEP_UNAVAILABLE";
  } else {
    status = "failed";
    errorCode = "COLLECTION_FAILED";
    reason = safeCollectorErrorCode(e, "COLLECTION_FAILED");
  }
  console.error(
    JSON.stringify({
      severity: "ERROR",
      event: "collection_failed",
      errorCode,
      reason,
    }),
  );
} finally {
  clearInterval(heartbeat);
  // A crashed browser must not stop the run record and the lock release below.
  await browser?.close().catch(() => {});
  const final = await db
    .from("collector_runs")
    .update({ status, finished_at: new Date().toISOString(), checked, changed, error_code: errorCode })
    .eq("id", runId);
  const released = await db.rpc("release_collector_lock", { p_owner: owner });
  console.log(
    JSON.stringify({
      status,
      checked,
      changed,
      detailsRead,
      detailFailed,
      elapsedSec: Math.round((Date.now() - startedAt) / 1000),
      errorCode,
      recorded: !final.error,
      released: !released.error,
    }),
  );
}
if (status === "failed" || status === "session_expired") process.exitCode = 1;
