export type SchoolUser = {
  email?: string;
  email_confirmed_at?: string;
  identities?: { provider: string; identity_data?: Record<string, unknown> }[];
};
export function isSchoolUser(user: SchoolUser | null): boolean {
  if (!user?.email_confirmed_at || !user.email || !/^[^@\s]+@hanyang\.ac\.kr$/i.test(user.email)) return false;
  return Boolean(
    user.identities?.some(
      identity =>
        identity.provider === "google" &&
        identity.identity_data?.email_verified === true &&
        String(identity.identity_data.email).toLowerCase() === user.email?.toLowerCase(),
    ),
  );
}

/**
 * Where a failed Supabase sign-in sends the student. The Before User Created hook
 * (supabase/migrations/202612180001_school_only_signup.sql) refuses a new non-school account with 403, so that one
 * gets the "use your school account" message instead of the generic error.
 */
export function signInFailurePath(error: { status?: number } | null): string {
  return error?.status === 403 ? "/login?error=school" : "/login?error=oauth";
}

type UserLookup = { getUser(): Promise<{ data: { user: SchoolUser | null }; error: unknown }> };
/**
 * Sign-in check on the user the token exchange returned. That reply can miss a Google identity linked during this very
 * sign-in (Supabase Auth saves it without adding it to the reply), so a user who does not pass is looked up once more.
 * A failed lookup is "unavailable", never "denied": an outage must not turn a student away as a non-school account.
 */
export async function checkSignIn(
  auth: UserLookup,
  user: SchoolUser | null,
): Promise<"school" | "denied" | "unavailable"> {
  if (isSchoolUser(user)) return "school";
  const { data, error } = await auth.getUser();
  if (error) return "unavailable";
  return isSchoolUser(data.user) ? "school" : "denied";
}

/** The signed access-token claims requireUser reads (verified locally against the project's ES256 key). */
export type SchoolClaims = {
  sub?: string;
  email?: string;
  is_anonymous?: boolean;
  app_metadata?: { provider?: string; providers?: string[] };
};
/**
 * Per-request check from token claims. Sign-in (auth/google, auth/google/callback) already ran the full isSchoolUser
 * check against the auth server, and the database enforces is_school_user() on every row; this keeps a token for
 * any other account (another domain, anonymous, a non-Google provider) out of the app. Only server-controlled
 * claims are used: email and app_metadata cannot be changed by the user.
 */
export function isSchoolClaims(claims: SchoolClaims | null): boolean {
  if (!claims?.sub || claims.is_anonymous || !claims.email || !/^[^@\s]+@hanyang\.ac\.kr$/i.test(claims.email))
    return false;
  const providers = claims.app_metadata?.providers ?? [claims.app_metadata?.provider];
  return providers.includes("google");
}
