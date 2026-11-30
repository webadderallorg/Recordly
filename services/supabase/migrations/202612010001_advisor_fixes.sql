-- Database advisor fixes. Behaviour is unchanged for every client that uses REST.
begin;

-- Event-trigger helper: never meant to be callable through /rest/v1/rpc.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;

-- Evaluate auth.uid() once per statement instead of once per row (same rows match).
alter policy "Users can see their own profile" on public.users
  using (id = (select auth.uid()));
alter policy "Users can insert their own profile" on public.users
  with check (id = (select auth.uid()));
alter policy "Users can update their own profile" on public.users
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

alter policy "Users can see their own wallpapers" on public.wallpapers
  using (user_id = (select auth.uid()));
alter policy "Users can insert their own wallpapers" on public.wallpapers
  with check (user_id = (select auth.uid()));
alter policy "Users can update their own wallpapers" on public.wallpapers
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter policy "Users can see their own limits" on public.user_limits
  using (user_id = (select auth.uid()));
alter policy "Users can insert their own limits" on public.user_limits
  with check (user_id = (select auth.uid()));
alter policy "Users can update their own limits" on public.user_limits
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter policy "Users can see their own favorites" on public.favorites
  using (user_id = (select auth.uid()));
alter policy "Users can insert their own favorites" on public.favorites
  with check (user_id = (select auth.uid()));
alter policy "Users can delete their own favorites" on public.favorites
  using (user_id = (select auth.uid()));

alter policy "Read own feedback" on public.feedback_reports
  using (user_id = (select auth.uid()));

-- Nothing uses GraphQL; stop exposing the table list through it. Reversible with
-- `grant usage on schema graphql to anon, authenticated;`.
revoke usage on schema graphql from anon, authenticated;

commit;
