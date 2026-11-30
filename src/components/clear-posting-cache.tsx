"use client";

import { useEffect } from "react";
import { clearBrowserPostings } from "./workspace/clear-postings";

/** Drops any cached postings left in memory or IndexedDB when school eligibility has been denied. */
export function ClearPostingCache() {
  useEffect(() => {
    void clearBrowserPostings();
  }, []);
  return null;
}
