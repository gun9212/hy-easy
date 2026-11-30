import { redirect } from "next/navigation";
import { AuthUnavailable, requireUser } from "@/lib/auth";
export const dynamic = "force-dynamic";
export default async function Home() {
  try {
    await requireUser();
  } catch (e) {
    if (e instanceof AuthUnavailable) throw e;
    redirect("/login");
  }
  redirect("/postings");
}
