-- Speeds up reads of a student's own rows under row-level security, as 202611180002 did for the shared read policies.
-- These policies called auth.uid() and the security-definer is_school_user() once per row (Supabase lint
-- auth_rls_initplan). Wrapped in scalar subqueries both run once per query (an InitPlan); who may read or write
-- what is unchanged.
alter policy admin_own on public.admins
  using (user_id = (select auth.uid()) and (select public.is_school_user()));
alter policy own_favorites on public.favorites
  using (user_id = (select auth.uid()) and (select public.is_school_user()))
  with check (user_id = (select auth.uid()) and (select public.is_school_user()));
alter policy own_applications_read on public.applications
  using (user_id = (select auth.uid()) and (select public.is_school_user()));
alter policy own_events_read on public.application_events
  using (user_id = (select auth.uid()) and (select public.is_school_user()));
