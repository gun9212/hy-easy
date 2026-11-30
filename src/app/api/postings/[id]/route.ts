import { requireUser, errorResponse, HttpError } from "@/lib/auth";
import { z } from "@/lib/zod";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { db } = await requireUser();
    const parsed = z.uuid().safeParse((await params).id);
    if (!parsed.success) throw new HttpError(400, "올바른 공고를 선택해 주세요.");
    const { data, error } = await db.from("posting_view").select("document").eq("id", parsed.data).maybeSingle();
    if (error) throw error;
    if (!data) throw new HttpError(404, "공고를 찾을 수 없습니다.");
    return Response.json(data.document, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
