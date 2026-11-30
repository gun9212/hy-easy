// Re-queues postings classified under an older prompt so a prompt change reaches every posting on its own.
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "../src/lib/fetch-all-rows";

export type StaleClassification = { postingId: string; promptVersion: string };
export type QueueRow = { posting_id: string; input_hash: string };

/**
 * Picks postings to re-classify after a prompt change. New and changed postings come first, so this only plans work
 * when the queue holds nothing runnable. A posting already in the queue (including one that failed three times) is
 * never re-added, which keeps a posting that cannot be classified from looping forever.
 */
export function planPromptRequeue(input: {
  stale: StaleClassification[];
  currentVersion: string;
  runnableQueued: number;
  queuedIds: ReadonlySet<string>;
  overriddenIds: ReadonlySet<string>;
  hashes: ReadonlyMap<string, string>;
  limit: number;
}): QueueRow[] {
  if (input.runnableQueued > 0 || input.limit <= 0) return [];
  return input.stale
    .filter(s => s.promptVersion !== input.currentVersion)
    .filter(s => !input.queuedIds.has(s.postingId) && !input.overriddenIds.has(s.postingId))
    .flatMap(s => {
      const hash = input.hashes.get(s.postingId);
      return hash ? [{ posting_id: s.postingId, input_hash: hash }] : [];
    })
    .slice(0, input.limit);
}

/** Loads what planPromptRequeue needs and inserts its rows. Returns how many postings were re-queued. */
export async function requeueStalePrompts(db: SupabaseClient, currentVersion: string, limit: number): Promise<number> {
  const queued = await fetchAllRows<{ posting_id: string; attempts: number }>((from, to) =>
    db.from("classification_queue").select("posting_id,attempts").order("posting_id").range(from, to),
  );
  const runnableQueued = queued.filter(q => q.attempts < 3).length;
  if (runnableQueued > 0) return 0;
  const stale = await fetchAllRows<{ posting_id: string; prompt_version: string }>((from, to) =>
    db
      .from("classifications")
      .select("posting_id,prompt_version")
      .neq("prompt_version", currentVersion)
      .order("posting_id")
      .range(from, to),
  );
  if (!stale.length) return 0;
  // Small rows, so both tables are read whole instead of filtering by a long id list.
  const [overrides, postings] = await Promise.all([
    fetchAllRows<{ posting_id: string }>((from, to) =>
      db.from("classification_overrides").select("posting_id").order("posting_id").range(from, to),
    ),
    fetchAllRows<{ id: string; classification_hash: string | null }>((from, to) =>
      db.from("postings").select("id,classification_hash").order("id").range(from, to),
    ),
  ]);
  const plan = planPromptRequeue({
    stale: stale.map(s => ({ postingId: s.posting_id, promptVersion: s.prompt_version })),
    currentVersion,
    runnableQueued,
    queuedIds: new Set(queued.map(q => q.posting_id)),
    overriddenIds: new Set(overrides.map(o => o.posting_id)),
    hashes: new Map(postings.flatMap(p => (p.classification_hash ? [[p.id, p.classification_hash] as const] : []))),
    limit,
  });
  if (!plan.length) return 0;
  const inserted = await db
    .from("classification_queue")
    .upsert(plan, { onConflict: "posting_id", ignoreDuplicates: true });
  if (inserted.error) throw inserted.error;
  return plan.length;
}
