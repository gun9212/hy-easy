import { requireUser, sameOrigin, errorResponse, FOREIGN_KEY_VIOLATION, HttpError, PRIVATE_NO_STORE } from "@/lib/auth";
import { z } from "@/lib/zod";

async function mutate(request: Request, params: Promise<{ id: string }>, remove: boolean) {
  try {
    sameOrigin(request);
    const { db, user } = await requireUser();
    const parsed = z.uuid().safeParse((await params).id);
    if (!parsed.success) throw new HttpError(400, "올바른 공고를 선택해 주세요.");
    const result = remove
      ? await db.from("favorites").delete().eq("user_id", user.id).eq("posting_id", parsed.data)
      : await db.from("favorites").upsert({ user_id: user.id, posting_id: parsed.data }, { ignoreDuplicates: true });
    if (result.error?.code === FOREIGN_KEY_VIOLATION) throw new HttpError(404, "공고를 찾을 수 없습니다.");
    if (result.error) throw result.error;
    return Response.json({ ok: true }, { headers: PRIVATE_NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
export function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return mutate(request, params, false);
}
export function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return mutate(request, params, true);
}
