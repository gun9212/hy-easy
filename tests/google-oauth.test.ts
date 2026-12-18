import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { signInFailurePath } from "../src/lib/auth-policy";
import {
  authorizeUrl,
  hashNonce,
  OAUTH_NONCE_COOKIE,
  OAUTH_STATE_COOKIE,
  readCookie,
  siteOrigin,
  stateMatches,
} from "../src/lib/google-oauth";
import { GET as callback } from "../src/app/auth/google/callback/route";
import { GET as login } from "../src/app/auth/login/route";

describe("authorizeUrl", () => {
  const url = new URL(
    authorizeUrl({ clientId: "client", origin: "https://hy-easy.vercel.app", state: "s1", nonce: "raw" }),
  );
  it("sends Google back to this site's callback, not the Supabase domain", () => {
    assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(url.searchParams.get("redirect_uri"), "https://hy-easy.vercel.app/auth/google/callback");
  });
  it("asks for an ID token for a school account and carries state and the hashed nonce", () => {
    assert.equal(url.searchParams.get("response_type"), "code");
    assert.equal(url.searchParams.get("scope"), "openid email profile");
    assert.equal(url.searchParams.get("hd"), "hanyang.ac.kr");
    assert.equal(url.searchParams.get("state"), "s1");
    assert.equal(url.searchParams.get("nonce"), hashNonce("raw"));
    assert.notEqual(url.searchParams.get("nonce"), "raw");
  });
});

describe("stateMatches", () => {
  it("accepts only the exact state", () => {
    assert.equal(stateMatches("abc", "abc"), true);
    assert.equal(stateMatches("abc", "abd"), false);
    assert.equal(stateMatches("abc", "abcd"), false);
    assert.equal(stateMatches(undefined, "abc"), false);
    assert.equal(stateMatches("abc", null), false);
  });
});

it("readCookie finds one cookie among several", () => {
  const request = new Request("https://x.test", { headers: { cookie: `a=1; ${OAUTH_STATE_COOKIE}=s%201; b=2` } });
  assert.equal(readCookie(request, OAUTH_STATE_COOKIE), "s 1");
  assert.equal(readCookie(request, "missing"), undefined);
});

describe("/auth/google/callback", () => {
  const call = (query: string, cookie?: string) =>
    callback(
      new Request(`https://hy-easy.vercel.app/auth/google/callback${query}`, { headers: cookie ? { cookie } : {} }),
    );

  it("rejects a callback whose state does not match this browser's cookie", async () => {
    const response = await call("?code=c&state=forged", `${OAUTH_STATE_COOKIE}=real; ${OAUTH_NONCE_COOKIE}=n`);
    assert.equal(response.status, 307);
    assert.equal(
      new URL(response.headers.get("location")!).pathname + new URL(response.headers.get("location")!).search,
      "/login?error=oauth",
    );
  });
  it("rejects a callback with no cookies at all", async () => {
    const response = await call("?code=c&state=s");
    assert.match(response.headers.get("location") ?? "", /\/login\?error=oauth$/);
  });
  it("clears the one-time cookies on the way out", async () => {
    const response = await call("?code=c&state=forged", `${OAUTH_STATE_COOKIE}=real`);
    const cleared = response.headers.getSetCookie().filter(c => /Max-Age=0/i.test(c));
    assert.equal(cleared.length, 2);
  });
});

it("/auth/login without Supabase settings goes back to the login page", async () => {
  const old = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const oldSite = process.env.NEXT_PUBLIC_SITE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SITE_URL;
  try {
    const response = await login(new Request("https://hy-easy.vercel.app/auth/login"));
    assert.match(response.headers.get("location") ?? "", /\/login\?error=setup$/);

    const loopbackReq = new NextRequest("http://127.0.0.1:3000/auth/login", {
      headers: { host: "127.0.0.1:3000" },
    });
    assert.equal(siteOrigin(loopbackReq), "http://127.0.0.1:3000");
    const loopbackRes = await login(loopbackReq);
    assert.equal(loopbackRes.headers.get("location"), "http://127.0.0.1:3000/login?error=setup");
  } finally {
    if (old) process.env.NEXT_PUBLIC_SUPABASE_URL = old;
    if (oldSite) process.env.NEXT_PUBLIC_SITE_URL = oldSite;
  }
});

it("/auth/login without the Google client secret shows the setup message instead of another sign-in flow", async () => {
  const saved = {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    id: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID,
    secret: process.env.GOOGLE_CLIENT_SECRET,
  };
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "anon";
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "client";
  delete process.env.GOOGLE_CLIENT_SECRET;
  try {
    const response = await login(new Request("https://hy-easy.vercel.app/auth/login"));
    assert.equal(response.headers.get("location"), "https://hy-easy.vercel.app/login?error=setup");
  } finally {
    const restore = (name: string, value: string | undefined) =>
      value === undefined ? delete process.env[name] : (process.env[name] = value);
    restore("NEXT_PUBLIC_SUPABASE_URL", saved.url);
    restore("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", saved.key);
    restore("NEXT_PUBLIC_GOOGLE_CLIENT_ID", saved.id);
    restore("GOOGLE_CLIENT_SECRET", saved.secret);
  }
});

describe("signInFailurePath", () => {
  it("sends a sign-up the school-only hook refused (403) to the school-account message", () => {
    assert.equal(signInFailurePath({ status: 403 }), "/login?error=school");
  });
  it("keeps every other failure on the generic error", () => {
    assert.equal(signInFailurePath({ status: 400 }), "/login?error=oauth");
    assert.equal(signInFailurePath({ status: 500 }), "/login?error=oauth");
    assert.equal(signInFailurePath(null), "/login?error=oauth");
  });
});
