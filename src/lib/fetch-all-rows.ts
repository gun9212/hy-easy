/** Batch size per range query (below Supabase's default 1,000-row API cap). */
const PAGE_SIZE = 500;

type Page<T> = PromiseLike<{ data: T[] | null; error: unknown }>;

/**
 * Reads every row of a query, or the first `limit`, one range at a time. The query needs a unique order, or rows can
 * repeat or go missing between pages. Only an empty page ends the read: a short one may just be a lower API row cap.
 */
export async function fetchAllRows<T>(page: (from: number, to: number) => Page<T>, limit = Infinity): Promise<T[]> {
  const rows: T[] = [];
  while (rows.length < limit) {
    const { data, error } = await page(rows.length, Math.min(rows.length + PAGE_SIZE, limit) - 1);
    if (error) throw error;
    if (!data?.length) break;
    rows.push(...data);
  }
  return rows;
}
