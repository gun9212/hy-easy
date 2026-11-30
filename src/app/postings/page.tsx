import { redirect } from "next/navigation";
import { Workspace } from "@/components/workspace";
import { assertDbSchoolUser, AuthUnavailable, requireUser, HttpError } from "@/lib/auth";
import { loadPersonal } from "@/lib/data";
import { normalizeFilters } from "@/lib/domain";
import { isMajor } from "@/lib/majors";
import { isPhoneRequest } from "@/lib/device";
export const dynamic = "force-dynamic";
export default async function Postings({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const toLogin = (e: unknown): never => {
    if (e instanceof HttpError && !(e instanceof AuthUnavailable))
      redirect(`/login${e.status === 403 ? "?error=school" : ""}`);
    throw e;
  };
  const ctx = await requireUser().catch(toLogin);
  // Postings are loaded by the browser (stored copy + changes only); the page carries just the student's own data.
  // touch_activity marks today as a visit day for the admin page's daily count; a failure there never blocks the page.
  // Nothing renders until the DB-level school check passes: Workspace reads the browser's IndexedDB copy. The other
  // reads can start alongside it because RLS applies the same rule to each of them.
  const [, data, admin, , params, initialNarrow] = await Promise.all([
    assertDbSchoolUser(ctx.db).catch(toLogin),
    loadPersonal(ctx.db, ctx.user.id),
    ctx.db.from("admins").select("user_id").eq("user_id", ctx.user.id).maybeSingle(),
    Promise.resolve(ctx.db.rpc("touch_activity")).catch(() => null),
    searchParams,
    isPhoneRequest(),
  ]);
  // Only the admin link depends on this, so a failed lookup hides the link instead of failing the page.
  if (admin.error) console.error("admin lookup failed", { code: admin.error.code });
  return (
    <Workspace
      mode="live"
      postings={null}
      initialFavorites={data.favoriteIds}
      initialApplications={data.applications}
      initialFilters={normalizeFilters(params)}
      initialNow={new Date().toISOString()}
      initialMajor={isMajor(ctx.user.user_metadata?.major) ? ctx.user.user_metadata.major : null}
      userLabel={ctx.user.email?.split("@")[0] ?? "한양인"}
      isAdmin={Boolean(admin.data)}
      initialNarrow={initialNarrow}
    />
  );
}
