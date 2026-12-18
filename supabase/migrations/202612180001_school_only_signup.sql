-- Before User Created auth hook: only @hanyang.ac.kr accounts may be created. Without it, any Google account that
-- tries to sign in (through the app or straight at the Supabase Auth API) leaves a row with its email and name in
-- auth.users; the app signs it out and RLS keeps it away from data, but the row stays.
-- The hook is enabled in the Supabase dashboard (Authentication > Hooks > Before User Created, Postgres function
-- public.hook_before_user_created). Until then this function is never called.
-- Only the email domain is checked: Google is the only provider enabled, and sign-in still runs the full
-- is_school_user() check (verified Google email) afterwards.
create or replace function public.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
begin
  if lower(coalesce(event->'user'->>'email', '')) ~ '^[^@[:space:]]+@hanyang\.ac\.kr$' then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object(
    'error', jsonb_build_object(
      'http_code', 403,
      'message', '한양대 Google 계정(@hanyang.ac.kr)으로만 가입할 수 있습니다.'
    )
  );
end;
$$;

revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated, service_role;
-- Supabase Auth calls the hook as supabase_auth_admin, which needs the schema as well as the function.
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;
