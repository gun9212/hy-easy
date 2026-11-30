"use client";

import { clearStoredPostings } from "./posting-store";
import { clearLoadedPostingBodies } from "./use-posting-bodies";

/** Drops every posting this browser holds: the source texts in memory, then the list in IndexedDB. */
export function clearBrowserPostings(): Promise<void> {
  clearLoadedPostingBodies();
  return clearStoredPostings();
}
