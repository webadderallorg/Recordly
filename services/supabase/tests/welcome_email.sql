-- Run in a disposable Supabase database with the welcome email migration applied.
begin;

do $$
declare
  google_id uuid := gen_random_uuid();
  otp_id uuid := gen_random_uuid();
  existing_id uuid := gen_random_uuid();
  anonymous_id uuid := gen_random_uuid();
  claimed record;
begin
  if has_table_privilege('anon', 'public.recordly_welcome_emails', 'SELECT')
     or has_table_privilege('authenticated', 'public.recordly_welcome_emails', 'UPDATE')
     or has_function_privilege('authenticated', 'public.claim_recordly_welcome_email()', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.claim_recordly_welcome_email()', 'EXECUTE') then
    raise exception 'Welcome email queue privileges are incorrect';
  end if;

  insert into auth.users (id, email, created_at, email_confirmed_at, last_sign_in_at, is_anonymous, raw_user_meta_data)
  values
    (google_id, 'welcome-google@example.com', now(), now(), now(), false, '{"given_name":"Élodie","other":"unused"}'),
    (otp_id, 'welcome-otp@example.com', now(), null, null, false, '{}'),
    (existing_id, 'welcome-existing@example.com', now() - interval '1 year', now(), null, false, '{}'),
    (anonymous_id, null, now(), null, now(), true, '{}');

  update auth.users set last_sign_in_at = now() where id = existing_id;
  update auth.users set email_confirmed_at = now() where id = otp_id;

  select * into claimed from public.claim_recordly_welcome_email();
  if claimed.user_id is distinct from google_id or claimed.email is distinct from 'welcome-google@example.com'
     or claimed.name_metadata->>'given_name' is distinct from 'Élodie' or claimed.name_metadata ? 'other' then
    raise exception 'Verified OAuth sign-up did not produce exactly the expected recipient';
  end if;
  if exists (select 1 from public.claim_recordly_welcome_email()) then
    raise exception 'An ineligible or already claimed account was returned';
  end if;

  update auth.users set last_sign_in_at = now() where id = otp_id;
  select * into claimed from public.claim_recordly_welcome_email();
  if claimed.user_id is distinct from otp_id or claimed.email is distinct from 'welcome-otp@example.com' then
    raise exception 'Email verification followed by sign-in did not queue the welcome';
  end if;

  update public.recordly_welcome_emails set status = 'sent' where user_id = google_id;
  update auth.users set last_sign_in_at = now() + interval '1 day' where id in (google_id, otp_id);
  if exists (select 1 from public.claim_recordly_welcome_email()) then
    raise exception 'A later sign-in queued another welcome';
  end if;

  update public.recordly_welcome_emails set status = 'pending', next_attempt_at = now() + interval '1 hour'
  where user_id = otp_id;
  if exists (select 1 from public.claim_recordly_welcome_email()) then
    raise exception 'A deferred retry was claimed before its due time';
  end if;
  delete from auth.users where id = otp_id;
  if exists (select 1 from public.recordly_welcome_emails where user_id = otp_id) then
    raise exception 'Deleting an account did not remove its welcome email entry';
  end if;
end;
$$;

rollback;
