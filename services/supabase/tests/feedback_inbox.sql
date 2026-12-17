-- Run as migration owner in a disposable database.
begin;
do $$
declare
  account uuid := gen_random_uuid();
  first_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  today date := (now() at time zone 'UTC')::date;
  claimed record;
begin
  if has_function_privilege('authenticated','public.claim_feedback_notification(uuid)','execute')
    or has_function_privilege('anon','public.claim_feedback_notification(uuid)','execute')
    or has_table_privilege('authenticated','public.feedback_inbox','select')
    or not has_function_privilege('service_role','public.claim_feedback_notification(uuid)','execute')
    then raise exception 'Unexpected queue privileges'; end if;

  insert into auth.users(id) values(account);
  insert into public.feedback_reports(id,user_id,title,subject,message,reply_email) values
    (first_id, account,'One','bug','First','person@example.test'),
    (other_id, account,'Two','idea','Second',null);
  select * into strict claimed from public.claim_feedback_notification(first_id);
  if claimed.reply_email is distinct from 'person@example.test' or claimed.attempt <> 1
    or claimed.message <> 'First' then raise exception 'Wrong mail payload'; end if;
  if exists(select from public.claim_feedback_notification(first_id))
    then raise exception 'Duplicate claim'; end if;

  -- Simulate a lost response from the provider.
  update public.feedback_inbox set next_attempt_at=now() where report_id=first_id;
  select * into strict claimed from public.claim_feedback_notification(first_id);
  if claimed.attempt <> 2 then raise exception 'Retry failed'; end if;
  update public.feedback_inbox set delivery='accepted', accepted_at=now(), status='replied',
    next_attempt_at=now() where report_id=first_id;
  if exists(select from public.claim_feedback_notification(first_id))
    then raise exception 'Resent accepted notification'; end if;

  update public.feedback_global_usage set notifications=50 where day=today;
  if exists(select from public.claim_feedback_notification(other_id))
    then raise exception 'Claim should be blocked'; end if;
  if not exists(select from public.feedback_inbox where report_id=other_id
        and attempts=0 and next_attempt_at>now() and delivery='pending')
    then raise exception 'Lost or sent over-budget notification'; end if;
  update public.feedback_global_usage set notifications=0 where day=today;
  update public.feedback_inbox set next_attempt_at=now() where report_id=other_id;
  select * into strict claimed from public.claim_feedback_notification(null);
  if claimed.id<>other_id or claimed.reply_email is not null then raise exception 'Consent leaked'; end if;
  update public.feedback_inbox set next_attempt_at=now(), first_attempt_at=now()-interval '24 hours'
    where report_id=other_id;
  if exists(select from public.claim_feedback_notification(other_id))
    then raise exception 'Claim should be blocked'; end if;
  if not exists(select from public.feedback_inbox where report_id=other_id and delivery='review')
    then raise exception 'Ambiguous delivery retried outside safe window'; end if;
  -- The sixth attempt may still be acknowledged. A missing acknowledgement
  -- after that lease must result in review, never a seventh send.
  update public.feedback_inbox set attempts=5,first_attempt_at=now(),delivery='pending',
    next_attempt_at=now() where report_id=other_id;
  select * into strict claimed from public.claim_feedback_notification(other_id);
  if claimed.attempt<>6 then raise exception 'Last attempt blocked'; end if;
  update public.feedback_inbox set next_attempt_at=now() where report_id=other_id;
  perform public.claim_feedback_notification(other_id);
  if not exists(select from public.feedback_inbox where report_id=other_id
      and attempts=6 and delivery='review') then raise exception 'Retry limit failed'; end if;
  delete from public.feedback_reports where id in (first_id,other_id);
  if exists(select from public.feedback_inbox where report_id in (first_id,other_id))
    then raise exception 'Orphaned queue entry'; end if;
end;
$$;
rollback;
