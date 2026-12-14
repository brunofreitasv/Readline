-- Only intact, already-generated candidates can be reviewed without a job.
-- Both draft FKs clear active_request_id on deletion; persisted pair review
-- and installed translations are independent of these transient references.
delete from public.content_translation_requests where result is null;

do $restore$
begin
  if exists (select 1 from public.jobs) then
    raise exception 'Restore must not enqueue jobs';
  end if;
end;
$restore$;
