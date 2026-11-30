"use client";

import { useEffect, useState } from "react";
import type { Posting } from "@/lib/domain";

// Full postings (with source texts) for the detail and comparison screens. The synced list leaves the texts out
// (see posting-body.ts), so they are fetched per posting on open and kept in memory only, never in IndexedDB.
// A full page load clears them, and so does clearBrowserPostings (logout, or access denied).

const loaded = new Map<string, Posting>();
const inflight = new Map<string, Promise<Posting>>();
/** Raised by every clear, so a reply that was already on its way is dropped instead of refilling the memory. */
let generation = 0;

export function clearLoadedPostingBodies(): void {
  generation += 1;
  loaded.clear();
  inflight.clear();
}

/** A posting's version: a changed source text gets a new changedAt, so an older full copy is not reused. */
const keyOf = (p: Posting) => `${p.id}|${p.changedAt ?? p.updatedAt}`;

/** Live fields come from the list, which the open tab keeps current without a new version key. */
function withLiveFields(full: Posting, p: Posting): Posting {
  if (full.applicants === p.applicants && full.lastCheckedAt === p.lastCheckedAt) return full;
  return { ...full, applicants: p.applicants, lastCheckedAt: p.lastCheckedAt };
}

/** The posting with its source texts if they are loaded, else the list copy as it is. */
export function resolvePostingBody(p: Posting): Posting {
  const full = p.bodyOmitted ? loaded.get(keyOf(p)) : undefined;
  return full ? withLiveFields(full, p) : p;
}

async function fetchFull(id: string): Promise<Posting> {
  const response = await fetch(`/api/postings/${encodeURIComponent(id)}`, { cache: "no-store" });
  if (response.status === 401 || response.status === 403) clearLoadedPostingBodies();
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok || !data || (data as Posting).id !== id) {
    throw new Error((data as { error?: string } | null)?.error ?? "공고 원문을 불러오지 못했습니다.");
  }
  return data as Posting;
}

/** Starts (or joins) loading one posting's full copy. List copies without bodyOmitted are already full. */
export function loadPostingBody(p: Posting): Promise<Posting> {
  if (!p.bodyOmitted) return Promise.resolve(p);
  const key = keyOf(p);
  if (loaded.has(key)) return Promise.resolve(resolvePostingBody(p));
  let pending = inflight.get(key);
  if (!pending) {
    const startedIn = generation;
    pending = fetchFull(p.id)
      .then(full => {
        if (startedIn !== generation) throw new Error("공고 원문을 불러오지 못했습니다.");
        const body = { ...full };
        delete body.bodyOmitted;
        loaded.set(key, body);
        return body;
      })
      .finally(() => {
        if (startedIn === generation) inflight.delete(key);
      });
    inflight.set(key, pending);
  }
  return pending.then(full => withLiveFields(full, p));
}

export type BodiesState = {
  /** The given postings, each replaced by its full copy once loaded. */
  postings: Posting[];
  status: "ready" | "loading" | "error";
  retry: () => void;
};

/** Full copies of the given postings, loading the missing ones. */
export function usePostingBodies(postings: Posting[]): BodiesState {
  const [, setVersion] = useState(0);
  const [failedTag, setFailedTag] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const keys = postings.map(keyOf).join(",");
  /** Which request a failure belongs to: a later posting set or a retry starts as loading again. */
  const tag = `${keys}#${attempt}`;
  const resolved = postings.map(resolvePostingBody);
  const missing = resolved.some(p => p.bodyOmitted);

  useEffect(() => {
    if (!missing) return;
    let active = true;
    Promise.all(postings.map(loadPostingBody))
      .then(() => {
        if (active) setVersion(v => v + 1);
      })
      .catch(() => {
        if (active) setFailedTag(tag);
      });
    return () => {
      active = false;
    };
    // postings is read through tag, which changes exactly when the posting versions (or the retry count) do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tag, missing]);

  return {
    postings: resolved,
    status: !missing ? "ready" : failedTag === tag ? "error" : "loading",
    retry: () => setAttempt(a => a + 1),
  };
}
