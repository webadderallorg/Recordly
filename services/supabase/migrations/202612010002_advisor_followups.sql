-- Remaining safe database advisor fixes. Every client sees the same rows as before.
-- Like 202612010001, each change is skipped (with a notice) where its object is
-- missing, so a fresh database built from these migrations still applies cleanly.
begin;

-- One SELECT policy instead of two permissive ones, so Postgres evaluates a single
-- expression per row. Permissive policies are OR'd, so the same rows match.
do $$
begin
  if exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'wallpapers'
      and policyname = 'Public can see approved wallpapers'
  ) and exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'wallpapers'
      and policyname = 'Users can see their own wallpapers'
  ) then
    create policy "Anyone can see approved wallpapers and their own" on public.wallpapers
      for select using (status = 'approved' or user_id = (select auth.uid()));
    drop policy "Public can see approved wallpapers" on public.wallpapers;
    drop policy "Users can see their own wallpapers" on public.wallpapers;
  else
    raise notice 'Skipping wallpapers SELECT policy merge: expected policies not found';
  end if;
end
$$;

-- Cover the user_id foreign keys so deleting a user doesn't scan these tables.
do $$
begin
  if to_regclass('public.feedback_reports') is not null then
    create index if not exists feedback_reports_user_id_idx on public.feedback_reports (user_id);
  else
    raise notice 'Skipping missing table public.feedback_reports';
  end if;
  if to_regclass('public.feedback_uploads') is not null then
    create index if not exists feedback_uploads_user_id_idx on public.feedback_uploads (user_id);
  else
    raise notice 'Skipping missing table public.feedback_uploads';
  end if;
end
$$;

commit;
