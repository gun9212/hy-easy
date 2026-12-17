import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import type { Posting } from "../src/lib/domain";
import { performLogout } from "../src/lib/auth-cookies";
import { pickCachedPosting, POSTING_CACHE_VERSION } from "../src/lib/posting-cache-fields";
import { buildSync, parseSyncResponse, SyncHttpError } from "../src/lib/posting-sync";
import { samplePostings } from "../src/lib/sample";
import { checkSession, DB_OPTIONS, supabaseFetch } from "../src/lib/supabase/session";
import { sendRequest, UserError, userMessage } from "../src/lib/user-error";
import { isRecord } from "../src/components/workspace/posting-store";

const BASE = "https://project.supabase.co";
const REFRESH = `${BASE}/auth/v1/token?grant_type=refresh_token`;
const reply = (status: number) => (async () => new Response("{}", { status })) as typeof fetch;
const hangs = ((_input, init) =>
  new Promise((_, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) reject(signal.reason as Error);
    signal?.addEventListener("abort", () => reject(signal.reason as Error));
  })) as typeof fetch;

test("refresh and key outages become 503, everything else keeps its status", async () => {
  for (const url of [REFRESH, `${BASE}/auth/v1/.well-known/jwks.json`])
    for (const status of [429, 500, 503, 522]) assert.equal((await supabaseFetch(reply(status))(url)).status, 503);
  assert.equal((await supabaseFetch(reply(400))(REFRESH)).status, 400);
  assert.equal((await supabaseFetch(reply(500))(`${BASE}/rest/v1/favorites`)).status, 500);
  assert.equal((await supabaseFetch(reply(500))(`${BASE}/auth/v1/logout`)).status, 500);
});

test("a rate-limited refresh is sent once per client", async () => {
  let sent = 0;
  const send = supabaseFetch((async () => {
    sent += 1;
    return new Response("{}", { status: 429 });
  }) as typeof fetch);
  for (let i = 0; i < 3; i += 1) assert.equal((await send(REFRESH)).status, 503);
  assert.equal(sent, 1);
});

// AbortSignal.timeout does not keep Node running, so the tests that wait on it need a timer that does.
async function keepAlive<T>(work: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => {}, 1_000);
  return work().finally(() => clearInterval(timer));
}

test("a request stops at its time limit, and refreshes share one", () =>
  keepAlive(async () => {
    await assert.rejects(supabaseFetch(hangs, 20)(`${BASE}/rest/v1/favorites`), { name: "TimeoutError" });
    let sent = 0;
    const counting = ((input, init) => {
      if (!init?.signal?.aborted) sent += 1;
      return hangs(input, init);
    }) as typeof fetch;
    const send = supabaseFetch(counting, 5_000, 20);
    for (let i = 0; i < 3; i += 1) await assert.rejects(send(REFRESH), { name: "TimeoutError" });
    assert.equal(sent, 1);
  }));

test("a failed database read is not retried, so the time limit still holds", () =>
  keepAlive(async () => {
    let sent = 0;
    const counting = (answer: typeof fetch) =>
      ((input, init) => {
        sent += 1;
        return answer(input, init);
      }) as typeof fetch;
    const read = (send: typeof fetch) =>
      createServerClient(BASE, "test", {
        db: DB_OPTIONS,
        global: { fetch: send },
        cookies: { getAll: () => [], setAll: () => {} },
      })
        .from("postings")
        .select("id");

    assert.equal((await read(supabaseFetch(counting(reply(503))))).status, 503);
    assert.equal(sent, 1);

    sent = 0;
    const started = Date.now();
    assert.ok((await read(supabaseFetch(counting(hangs), 20))).error);
    assert.equal(sent, 1);
    assert.ok(Date.now() - started < 500, "no backoff wait after the time limit");
  }));

test("checkSession keeps an outage apart from being signed out", async () => {
  const check = (error: unknown) => checkSession({ getClaims: async () => ({ data: null, error }) });
  assert.deepEqual(await check(new AuthRetryableFetchError("down", 503)), { status: "unavailable" });
  assert.deepEqual(await check(new AuthApiError("down", 500, undefined)), { status: "unavailable" });
  assert.deepEqual(await check(new AuthApiError("slow down", 429, undefined)), { status: "unavailable" });
  assert.deepEqual(await check(new AuthApiError("revoked", 400, "refresh_token_not_found")), { status: "signed-out" });
  assert.deepEqual(await check(new AuthSessionMissingError()), { status: "signed-out" });
  assert.deepEqual(await check(null), { status: "signed-out" });
  assert.deepEqual(await checkSession({ getClaims: () => new Promise(() => {}) }, 20), { status: "unavailable" });
  const claims = { sub: "user" };
  assert.deepEqual(await checkSession({ getClaims: async () => ({ data: { claims }, error: null }) }), {
    status: "ok",
    claims,
  });
  await assert.rejects(checkSession({ getClaims: () => Promise.reject(new TypeError("bug")) }), TypeError);
});

/** The real supabase-js client with an expired session, against a local auth server that answers `status`. */
async function refreshAgainst(status: number) {
  const server = createServer((_req, res) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ code: "refresh_token_not_found", msg: "test" }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = { access_token: "a.b.c", refresh_token: "test", expires_at: 1, expires_in: 1, token_type: "bearer" };
  const written: string[] = [];
  const client = createServerClient(url, "test", {
    global: { fetch: supabaseFetch(fetch, 1_000, 300) },
    cookies: {
      getAll: () => [
        {
          name: "sb-127-auth-token",
          value: `base64-${Buffer.from(JSON.stringify({ ...session, user: {} })).toString("base64url")}`,
        },
      ],
      setAll: values => void written.push(...values.filter(v => !v.value).map(v => v.name)),
    },
  });
  try {
    const result = await checkSession(client.auth, 300);
    return { status: result.status, cleared: written.length > 0 };
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test("supabase-js keeps the session cookie on any refresh outage and drops it when the token is revoked", async () => {
  for (const status of [429, 500, 503])
    assert.deepEqual(await refreshAgainst(status), { status: "unavailable", cleared: false }, String(status));
  assert.deepEqual(await refreshAgainst(400), { status: "signed-out", cleared: true });
});

test("logout still expires the cookies when the auth server never answers", { timeout: 15_000 }, async () => {
  const scopes: unknown[] = [];
  const codes: string[] = [];
  const response = await performLogout(
    new Request("http://localhost:3000/auth/logout", {
      method: "POST",
      headers: { origin: "http://localhost:3000", host: "localhost:3000", cookie: "sb-project-auth-token=x" },
    }),
    {
      isConfigured: () => true,
      supabaseUrl: () => BASE,
      createClient: async () => ({
        auth: {
          signOut: options => {
            scopes.push(options?.scope);
            return new Promise(() => {});
          },
        },
      }),
      readJarCookieNames: async () => [],
      logRevocationFailure: code => codes.push(code),
    },
  );
  assert.equal(response.status, 303);
  assert.match(response.headers.get("set-cookie") ?? "", /sb-project-auth-token=;/);
  assert.deepEqual(scopes, [undefined]);
  assert.deepEqual(codes, ["TIMEOUT"]);
});

test("only messages written for the student are shown", async t => {
  assert.equal(userMessage(new UserError("확인란을 선택해 주세요."), "기본 안내"), "확인란을 선택해 주세요.");
  assert.equal(userMessage(new SyncHttpError(503, "잠시 후"), "기본 안내"), "잠시 후");
  assert.equal(userMessage(new TypeError("Cannot read properties of null"), "기본 안내"), "기본 안내");
  t.mock.method(globalThis, "fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  await assert.rejects(sendRequest("/api/feedback"), (e: unknown) => e instanceof UserError && /연결/.test(e.message));
});

test("a sync reply is checked, but one odd posting field does not reject the list", () => {
  const good = buildSync(samplePostings, null);
  assert.equal(parseSyncResponse(good), good);
  const odd = { ...good, postings: [{ ...samplePostings[0], title: null }] };
  assert.equal(parseSyncResponse(odd), odd);
  for (const bad of [null, "x", {}, { ...good, live: null }, { ...good, postings: [null] }])
    assert.equal(parseSyncResponse(bad), null);

  for (const row of [
    ["a", 3, "2026-11-30T00:00:00Z"],
    ["a", null],
    ["a", 0, null],
  ])
    assert.ok(parseSyncResponse({ ...good, live: [row] }), JSON.stringify(row));
  for (const row of [null, [], ["a"], [1, 3], ["a", "3"], ["a", {}], ["a", 3, 5], ["a", 3, {}]])
    assert.equal(parseSyncResponse({ ...good, live: [row] }), null, JSON.stringify(row));

  // A posting without these values becomes nulls in JSON, and must still pass.
  const bare = { ...samplePostings[0], applicants: undefined, lastCheckedAt: undefined } as unknown as Posting;
  const overTheWire: unknown = JSON.parse(JSON.stringify(buildSync([bare], null)));
  assert.deepEqual((overTheWire as { live: unknown }).live, [[bare.id, null, null]]);
  assert.ok(parseSyncResponse({ ...(overTheWire as object), lastCheckedAt: null }));
});

test("a stored copy with a broken posting is not used, and every copy the app writes is", () => {
  const record = {
    version: POSTING_CACHE_VERSION,
    syncedAt: "2026-11-30T00:00:00Z",
    lastCheckedAt: null,
    postings: samplePostings.map(pickCachedPosting),
  };
  assert.equal(isRecord(record), true);
  for (const broken of [null, {}, { ...record.postings[0], deadline: null }, { ...record.postings[0], events: null }])
    assert.equal(isRecord({ ...record, postings: [...record.postings, broken] }), false);
});
