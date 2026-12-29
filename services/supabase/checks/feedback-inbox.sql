-- Staff-only rollout and retention preview. No customer content or addresses.
select i.status,i.delivery,count(*) as reports,
  count(*) filter (where i.delivery='pending' and i.next_attempt_at<now()-interval '5 minutes') as overdue,
  count(*) filter (where r.logs is not null and r.created_at<now()-interval '30 days') as older_logs,
  count(*) filter (where r.reply_email is not null and i.status='resolved'
    and i.delivery in ('accepted','historical') and r.created_at<now()-interval '90 days') as older_resolved_addresses
from public.feedback_reports r join public.feedback_inbox i on r.id=i.report_id
group by i.status,i.delivery order by i.status,i.delivery;
