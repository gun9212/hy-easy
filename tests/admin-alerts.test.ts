import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { detailFailureStreak, failedStreak, stuckOpenCount } from "../src/components/admin/admin-alerts";
import type { QueueItem, Run } from "../src/components/admin/admin-tables";

const run = (status: string, error_code: string | null = null): Run => ({
  id: Math.random().toString(),
  started_at: "2026-11-13T00:00:00Z",
  finished_at: null,
  status,
  checked: 0,
  changed: 0,
  error_code,
});

test("counts failed runs from the newest, skipping running and skipped runs", () => {
  const runs = [
    run("running"),
    run("session_expired", "LOGIN_FAILED"),
    run("skipped"),
    run("failed", "COLLECTION_FAILED"),
    run("failed"),
    run("success"),
    run("failed"),
  ];
  assert.deepEqual(failedStreak(runs), { count: 3, errorCode: "LOGIN_FAILED" });
});

test("a newest success means no streak", () => {
  assert.equal(failedStreak([run("success"), run("failed"), run("failed")]).count, 0);
  assert.equal(failedStreak([]).count, 0);
});

test("keeps counting streak when automatic login is blocked", () => {
  const runs = [
    run("session_expired", "LOGIN_BLOCKED"),
    run("session_expired", "LOGIN_FAILED"),
    run("session_expired", "LOGIN_FAILED"),
    run("session_expired", "LOGIN_FAILED"),
  ];
  assert.deepEqual(failedStreak(runs), { count: 4, errorCode: "LOGIN_BLOCKED" });
});

test("counts consecutive DETAIL_READ_FAILED partial runs while ignoring normal CHECKPOINT_SAVED runs", () => {
  const degraded = [
    run("running"),
    run("partial", "DETAIL_READ_FAILED"),
    run("skipped"),
    run("partial", "DETAIL_READ_FAILED"),
    run("partial", "DETAIL_READ_FAILED"),
    run("partial", "CHECKPOINT_SAVED"),
    run("partial", "DETAIL_READ_FAILED"),
  ];
  assert.equal(detailFailureStreak(degraded), 3);

  const normalCheckpoint = [
    run("partial", "CHECKPOINT_SAVED"),
    run("partial", "DETAIL_READ_FAILED"),
    run("partial", "DETAIL_READ_FAILED"),
    run("partial", "DETAIL_READ_FAILED"),
  ];
  assert.equal(detailFailureStreak(normalCheckpoint), 0);

  const tf = readFileSync(path.join(process.cwd(), "infra", "monitoring.tf"), "utf8");
  assert.match(tf, /hy_easy_detail_read_failed/);
  assert.match(tf, /hy_easy_collector_detail_degraded/);
  assert.match(tf, /DETAIL_READ_FAILED/);
});

test("the alert email guide covers the outage codes and does not blame the password", () => {
  const tf = readFileSync(path.join(process.cwd(), "infra", "monitoring.tf"), "utf8");
  for (const code of ["HYWEP_UNAVAILABLE", "PORTAL_LOGIN_UNAVAILABLE"]) {
    const line = tf.split("\n").find(l => l.includes(`- ${code}:`));
    assert.ok(line, code);
    assert.doesNotMatch(line, /Secret Manager/);
  }
});

test("the AI-failure alert skips closed postings and keeps ones whose schedule is unknown", () => {
  const now = new Date("2026-12-18T07:00:00Z");
  const deadline = (at: string) => ({ raw: at, at, date: at.slice(0, 10), precision: "minute" as const });
  const item = (attempts: number, posting: QueueItem["posting"]): QueueItem => ({
    posting_id: "p",
    attempts,
    last_error: null,
    posting,
  });
  const open = { recruitment: "open" as const, deadline: deadline("2026-12-20T09:00:00Z") };
  const expired = { recruitment: "open" as const, deadline: deadline("2026-12-10T15:00:00Z") };
  assert.equal(stuckOpenCount([item(3, expired), item(3, { ...open, recruitment: "closed" })], now), 0);
  assert.equal(stuckOpenCount([item(3, open), item(3, null), item(2, open), item(3, expired)], now), 2);
});
