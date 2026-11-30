-- Database advisor fixes. Behaviour is unchanged for every client that uses REST.
-- Most of these objects were created in the live project's dashboard, not by a
-- migration here, so each change is skipped (with a notice) where its object is
-- missing. A fresh database built from these migrations still applies cleanly.
begin;

-- Event-trigger helper: never meant to be callable through /rest/v1/rpc.
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  else
    raise notice 'Skipping missing function public.rls_auto_enable()';
  end if;
end
$$;

-- Evaluate auth.uid() once per statement instead of once per row (same rows match).
do $$
declare
  p record;
begin
  for p in
    select *
    from (values
      ('users', 'Users can see their own profile', 'id', true, false),
      ('users', 'Users can insert their own profile', 'id', false, true),
      ('users', 'Users can update their own profile', 'id', true, true),
      ('wallpapers', 'Users can see their own wallpapers', 'user_id', true, false),
      ('wallpapers', 'Users can insert their own wallpapers', 'user_id', false, true),
      ('wallpapers', 'Users can update their own wallpapers', 'user_id', true, true),
      ('user_limits', 'Users can see their own limits', 'user_id', true, false),
      ('user_limits', 'Users can insert their own limits', 'user_id', false, true),
      ('user_limits', 'Users can update their own limits', 'user_id', true, true),
      ('favorites', 'Users can see their own favorites', 'user_id', true, false),
      ('favorites', 'Users can insert their own favorites', 'user_id', false, true),
      ('favorites', 'Users can delete their own favorites', 'user_id', true, false),
      ('feedback_reports', 'Read own feedback', 'user_id', true, false)
    ) as policy (table_name, policy_name, owner_column, has_using, has_check)
  loop
    if exists (
      select 1
      from pg_policies
      where schemaname = 'public'
        and tablename = p.table_name
        and policyname = p.policy_name
    ) then
      execute format(
        'alter policy %I on public.%I %s %s',
        p.policy_name,
        p.table_name,
        case when p.has_using then format('using (%I = (select auth.uid()))', p.owner_column) else '' end,
        case when p.has_check then format('with check (%I = (select auth.uid()))', p.owner_column) else '' end
      );
    else
      raise notice 'Skipping missing policy "%" on public.%', p.policy_name, p.table_name;
    end if;
  end loop;
end
$$;

-- Nothing uses GraphQL; stop exposing the table list through it. Reversible with
-- `grant usage on schema graphql to anon, authenticated;`.
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'graphql') then
    revoke usage on schema graphql from anon, authenticated;
  else
    raise notice 'Skipping missing schema graphql';
  end if;
end
$$;

commit;
