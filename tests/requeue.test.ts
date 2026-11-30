import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "../src/lib/fetch-all-rows";
import { planPromptRequeue, requeueStalePrompts } from "../worker/requeue";

const base = {
  stale: [
    { postingId: "a", promptVersion: "v1" },
    { postingId: "b", promptVersion: "v1" },
    { postingId: "c", promptVersion: "v2" },
    { postingId: "d", promptVersion: "v1" },
  ],
  currentVersion: "v2",
  runnableQueued: 0,
  queuedIds: new Set<string>(),
  overriddenIds: new Set<string>(),
  hashes: new Map([
    ["a", "ha"],
    ["b", "hb"],
    ["c", "hc"],
    ["d", "hd"],
  ]),
  limit: 5,
};

test("re-queues postings classified under an older prompt with their current hash", () => {
  assert.deepEqual(planPromptRequeue(base), [
    { posting_id: "a", input_hash: "ha" },
    { posting_id: "b", input_hash: "hb" },
    { posting_id: "d", input_hash: "hd" },
  ]);
});

test("waits while new or changed postings are still queued", () => {
  assert.deepEqual(planPromptRequeue({ ...base, runnableQueued: 1 }), []);
});

test("skips queued (including failed), overridden and hashless postings, and respects the limit", () => {
  const plan = planPromptRequeue({
    ...base,
    queuedIds: new Set(["a"]),
    overriddenIds: new Set(["b"]),
    hashes: new Map([["d", "hd"]]),
  });
  assert.deepEqual(plan, [{ posting_id: "d", input_hash: "hd" }]);
  assert.equal(planPromptRequeue({ ...base, limit: 1 }).length, 1);
  assert.deepEqual(planPromptRequeue({ ...base, limit: 0 }), []);
});

test("fetchAllRows reads past an API row cap, stops at the limit, and reports errors", async () => {
  const all = Array.from({ length: 1_203 }, (_, i) => i);
  const capped = async (from: number, to: number) => ({
    data: all.slice(from, Math.min(to + 1, from + 100)),
    error: null,
  });
  assert.deepEqual(await fetchAllRows(capped), all);
  assert.deepEqual(await fetchAllRows(capped, 250), all.slice(0, 250));
  await assert.rejects(
    fetchAllRows(async () => ({ data: null, error: new Error("db down") })),
    /db down/,
  );
});

test("re-queues a stale posting that sits beyond the first 1,000 rows", async () => {
  const ids = Array.from({ length: 1_500 }, (_, i) => `p${String(i).padStart(4, "0")}`);
  const tables: Record<string, Record<string, unknown>[]> = {
    classification_queue: [],
    classifications: ids.map(id => ({ posting_id: id, prompt_version: "v1" })),
    // Every posting an unpaginated read would see is already settled by an admin.
    classification_overrides: ids.slice(0, 1_499).map(id => ({ posting_id: id })),
    postings: ids.map(id => ({ id, classification_hash: `h-${id}` })),
  };
  const added: unknown[] = [];
  const db = {
    from(table: string) {
      const query = {
        select: () => query,
        neq: () => query,
        order: () => query,
        range: async (from: number, to: number) => ({
          data: tables[table].slice(from, Math.min(to + 1, from + 1_000)),
          error: null,
        }),
        upsert: async (rows: unknown[]) => {
          added.push(...rows);
          return { error: null };
        },
      };
      return query;
    },
  } as unknown as SupabaseClient;
  assert.equal(await requeueStalePrompts(db, "v2", 5), 1);
  assert.deepEqual(added, [{ posting_id: "p1499", input_hash: "h-p1499" }]);
});
