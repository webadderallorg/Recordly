begin;

create table public.recordly_welcome_emails (
  user_id uuid primary key references auth.users(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed', 'uncertain')),
  next_attempt_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  gmail_message_id text
);

alter table public.recordly_welcome_emails enable row level security;
revoke all on public.recordly_welcome_emails from public, anon, authenticated, service_role;
grant select, update on public.recordly_welcome_emails to service_role;

create index recordly_welcome_emails_pending on public.recordly_welcome_emails (next_attempt_at)
  where status = 'pending';

create function public.enqueue_recordly_welcome_email()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.created_at < tg_argv[0]::timestamptz or new.is_anonymous
     or nullif(new.email, '') is null or new.email_confirmed_at is null
     or new.last_sign_in_at is null then
    return new;
  end if;

  if tg_op = 'UPDATE' and not old.is_anonymous and nullif(old.email, '') is not null
     and old.email_confirmed_at is not null and old.last_sign_in_at is not null then
    return new;
  end if;

  insert into public.recordly_welcome_emails (user_id) values (new.id)
  on conflict do nothing;
  return new;
end;
$$;

revoke all on function public.enqueue_recordly_welcome_email() from public, anon, authenticated;

-- Capture the rollout time once so later sign-ins never welcome preexisting accounts.
do $$
begin
  execute format(
    'create trigger recordly_welcome_email after insert or update of email, is_anonymous, email_confirmed_at, last_sign_in_at
       on auth.users for each row execute function public.enqueue_recordly_welcome_email(%L)', now()::text
  );
end;
$$;

create function public.claim_recordly_welcome_email()
returns table (user_id uuid, email text, name_metadata jsonb)
language sql security definer set search_path = '' as $$
  with queued as (
    select q.user_id, u.email::text, u.raw_user_meta_data
    from public.recordly_welcome_emails q join auth.users u on u.id = q.user_id
    where q.status = 'pending' and q.next_attempt_at <= now()
      and not u.is_anonymous and nullif(u.email, '') is not null and u.email_confirmed_at is not null
    order by q.next_attempt_at, q.user_id
    for update of q skip locked
    limit 1
  )
  update public.recordly_welcome_emails q set status = 'sending', updated_at = now()
  from queued where q.user_id = queued.user_id
  returning q.user_id, queued.email, jsonb_build_object(
    'given_name', queued.raw_user_meta_data->'given_name',
    'full_name', queued.raw_user_meta_data->'full_name',
    'name', queued.raw_user_meta_data->'name'
  );
$$;

revoke all on function public.claim_recordly_welcome_email() from public, anon, authenticated;
grant execute on function public.claim_recordly_welcome_email() to service_role;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net;

select cron.schedule('recordly-send-welcome-email', '*/5 * * * *', $job$
  select net.http_post(
    url := base.decrypted_secret || '/functions/v1/send-welcome-email',
    headers := jsonb_build_object('Authorization', 'Bearer ' || token.decrypted_secret),
    timeout_milliseconds := 45000
  )
  from vault.decrypted_secrets base cross join vault.decrypted_secrets token
  where base.name = 'welcome_email_base_url' and token.name = 'welcome_email_scheduler_secret'
    and exists (
      select 1 from public.recordly_welcome_emails q join auth.users u on u.id = q.user_id
      where q.status = 'pending' and q.next_attempt_at <= now()
        and not u.is_anonymous and nullif(u.email, '') is not null and u.email_confirmed_at is not null
    );
$job$);

commit;
