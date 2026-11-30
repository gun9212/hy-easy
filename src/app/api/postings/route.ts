import { requireUser, errorResponse } from "@/lib/auth";
import { loadPersonal } from "@/lib/data";
import { isMajor } from "@/lib/majors";
import { cachedPostings } from "@/lib/posting-cache";
import { filtersFromSearchParams, queryPostings } from "@/lib/posting-query";

export async function GET(request: Request) {
  try {
    const { db, user } = await requireUser(),
      params = new URL(request.url).searchParams;
    const [postings, personal] = await Promise.all([cachedPostings(db), loadPersonal(db, user.id)]);
    const filters = filtersFromSearchParams(params);
    const major = isMajor(user.user_metadata?.major) ? user.user_metadata.major : null;
    const items = queryPostings(postings, filters, { favoriteIds: personal.favoriteIds, major, now: new Date() });
    const page = Math.max(1, Math.min(10000, Number(params.get("page")) || 1)),
      size = 20;
    return Response.json(
      { items: items.slice((page - 1) * size, page * size), total: items.length, page, pageSize: size },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}
