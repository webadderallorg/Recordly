begin;

-- Separate staff workflow from reports readable by their authors. Keep historical
-- reports out of the mail queue: their original delivery state is unknown.
create table public.feedback_inbox (
  report_id uuid primary key references public.feedback_reports(id) on delete cascade,
  status text not null default 'new' check (status in ('new','in_progress','replied','resolved')),
  delivery text not null default 'pending' check (delivery in ('historical','pending','accepted','review')),
  attempts integer not null default 0,
  first_attempt_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  accepted_at timestamptz
);
alter table public.feedback_inbox enable row level security;
revoke all on public.feedback_inbox from public, anon, authenticated, service_role;
grant select, update (status, delivery, accepted_at) on public.feedback_inbox to service_role;
create index feedback_inbox_due on public.feedback_inbox(next_attempt_at) where delivery='pending';

create function public.queue_feedback_report() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.feedback_inbox(report_id) values (new.id);
  return new;
end;
$$;
revoke all on function public.queue_feedback_report() from public, anon, authenticated;
create trigger queue_feedback_report after insert on public.feedback_reports
for each row execute function public.queue_feedback_report();
insert into public.feedback_inbox(report_id,delivery) select id,'historical' from public.feedback_reports;

-- Reserve a send before contacting Resend. A crash leaves a delayed retry.
-- Stop before the provider's 24-hour idempotency window expires.
create function public.claim_feedback_notification(requested_id uuid)
returns table(id uuid,title text,subject text,message text,reply_email text,attempt integer)
language plpgsql security definer set search_path = '' as $$
declare
  item public.feedback_inbox;
begin
  update public.feedback_inbox set delivery='review'
    where delivery='pending' and next_attempt_at <= now()
      and (attempts >= 6 or first_attempt_at <= now()-interval '23 hours');
  select * into item from public.feedback_inbox
    where delivery='pending' and next_attempt_at <= now()
      and (requested_id is null or report_id=requested_id)
    order by next_attempt_at,report_id limit 1 for update skip locked;
  if not found then return; end if;
  if not public.take_feedback_notification() then
    update public.feedback_inbox set next_attempt_at =
      (date_trunc('day',now() at time zone 'UTC') + interval '1 day') at time zone 'UTC'
      where report_id=item.report_id;
    return;
  end if;
  update public.feedback_inbox set attempts=attempts+1,
    first_attempt_at=coalesce(first_attempt_at,now()),
    next_attempt_at=now()+make_interval(mins => (array[5,15,30,60,180,5])[attempts+1])
    where report_id=item.report_id;
  return query select r.id,r.title,r.subject,r.message,r.reply_email,item.attempts+1
    from public.feedback_reports r where r.id=item.report_id;
end;
$$;
revoke all on function public.claim_feedback_notification(uuid) from public, anon, authenticated;
grant execute on function public.claim_feedback_notification(uuid) to service_role;

-- Only invoke the worker when there is work. Reuse the existing internal
-- maintenance credential, never a client key or the service role key.
select cron.schedule('recordly-feedback-retry', '* * * * *', $job$
  select net.http_post(
    url := base.decrypted_secret || '/functions/v1/submit-feedback?upload=retry',
    headers := jsonb_build_object('Authorization', 'Bearer ' || token.decrypted_secret),
    timeout_milliseconds := 15000
  )
  from vault.decrypted_secrets base cross join vault.decrypted_secrets token
  where base.name = 'feedback_cleanup_base_url' and token.name = 'feedback_cleanup_secret'
    and exists (select from public.feedback_inbox where delivery='pending' and next_attempt_at <= now());
$job$);
commit;
