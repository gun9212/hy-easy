import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/auth";
import { serverClient, isConfigured } from "@/lib/supabase/server";
import { checkSignIn, signInFailurePath } from "@/lib/auth-policy";
export async function GET(request: Request) {
  const url = new URL(request.url),
    baseOrigin = requestOrigin(request),
    code = url.searchParams.get("code");
  if (!code || !isConfigured()) return NextResponse.redirect(new URL("/login?error=oauth", baseOrigin));
  const db = await serverClient();
  const { data, error } = await db.auth.exchangeCodeForSession(code);
  if (error) return NextResponse.redirect(new URL(signInFailurePath(error), baseOrigin));
  const access = await checkSignIn(db.auth, data.user);
  if (access !== "school") {
    await db.auth.signOut();
    return NextResponse.redirect(new URL(`/login?error=${access === "denied" ? "school" : "oauth"}`, baseOrigin));
  }
  return NextResponse.redirect(new URL("/postings", baseOrigin));
}
