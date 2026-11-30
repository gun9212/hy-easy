import { requireUser, sameOrigin, errorResponse, HttpError } from "@/lib/auth";
import { loadPersonal } from "@/lib/data";
import { eligibility, simulate, type Posting } from "@/lib/domain";
import { z } from "@/lib/zod";

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const { db, user } = await requireUser();
    const input = z
      .object({ postingId: z.uuid(), releaseAt: z.string().datetime({ offset: true }).optional() })
      .strict()
      .safeParse(await request.json().catch(() => null));
    if (!input.success) throw new HttpError(400, "공고와 가정 시각을 확인해 주세요.");
    const [posting, personal] = await Promise.all([
      db.from("posting_view").select("document").eq("id", input.data.postingId).maybeSingle(),
      loadPersonal(db, user.id),
    ]);
    if (posting.error) throw posting.error;
    if (!posting.data) throw new HttpError(404, "공고를 찾을 수 없습니다.");
    const p = posting.data.document as Posting;
    const { releaseAt } = input.data;
    return Response.json(releaseAt ? simulate(p, releaseAt) : eligibility(p, personal.applications), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
