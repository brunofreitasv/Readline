-- Normalize only the original untouched PT seed in a restored pre-0020
-- archive. Do this before deleting requests or clearing any active pointer.
do $restore$
begin
  if exists (select 1 from pg_attribute where attrelid='public.resume_release'::regclass
    and attname='canonical_only' and not attisdropped) then
    update public.resume_draft d set source_locale='en'
      where to_jsonb(d) - 'updated_at' - 'canonical_content' = jsonb_build_object(
        'singleton',true,'content',public.empty_resume(),'revision',0,'portuguese_revision',0,
        'reviewed_revision',null,'reviewed_portuguese_revision',null,'source_locale','pt',
        'source_version',0,'translation_source_version',null,'reviewed_source_version',null,'active_request_id',null
      )
      and (not (to_jsonb(d) ? 'canonical_content')
        or (current_setting('readline.restore_canonical_resume',true)='false'
          and to_jsonb(d)->'canonical_content'=public.empty_resume()->'en'))
      and not exists (select 1 from public.resume_release)
      and not exists (select 1 from public.resume_translation_history)
      and not exists (select 1 from public.content_translation_requests where subject='resume');
  end if;
end;
$restore$;

-- Drop requests with no recoverable output. Draft FKs clear their pointers;
-- historical reviews and installed translations are independent of requests.
delete from public.content_translation_requests where result is null;

do $restore$
begin
  -- Keep old generated résumé text in the archive, but do not reactivate
  -- its former translation workflow when restoring a pre-0020 backup.
  if exists (select 1 from pg_attribute where attrelid='public.resume_release'::regclass
    and attname='canonical_only' and not attisdropped) then
    update public.content_translation_requests
      set invalidated_at=now() where subject='resume' and invalidated_at is null;
    update public.resume_draft set active_request_id=null where active_request_id is not null;
  end if;
  if exists (select 1 from pg_attribute where attrelid='public.site_settings'::regclass
    and attname='profile_source_locale' and not attisdropped) then
    update public.content_translation_requests set invalidated_at=now()
      where subject in ('profile','identity') and invalidated_at is null;
  end if;
  if to_regclass('public.publication_outbox') is not null then
    if exists (select 1 from public.publication_outbox) then
      raise exception 'Restore must not enqueue publication events';
    end if;
  end if;
  if to_regclass('public.buffer_settings') is not null then
    if exists (select 1 from public.buffer_settings)
      or exists (select 1 from public.buffer_channels)
      or exists (select 1 from public.buffer_destinations) then
      raise exception 'Restore must not import Buffer distribution state';
    end if;
  end if;
  if exists (select 1 from public.jobs) then
    raise exception 'Restore must not enqueue jobs';
  end if;
end;
$restore$;
