do $restore$
declare
  expected_owner uuid := current_setting('readline.restore_owner')::uuid;
  archive_format text := current_setting('readline.restore_format');
  name text;
  populated boolean;
  distribution_tables text[] := array[]::text[];
  optional_tables text[] := array[
    'article_pair_reviews', 'content_translation_requests', 'resume_draft', 'resume_release',
    'resume_translation_history', 'settings_drafts', 'settings_translation_history'
  ];
begin
  if archive_format not in ('legacy','bilingual','published-editions') then
    raise exception 'Unknown restore format';
  end if;
  if to_regclass('public.publication_outbox') is not null then
    distribution_tables := array['publication_outbox'];
  end if;
  -- A content archive cannot be paired with live configuration, approvals
  -- or receipts from a different cutoff. Refuse rather than clear any rows.
  if to_regclass('public.buffer_settings') is not null then
    distribution_tables := distribution_tables || array['buffer_settings', 'buffer_channels', 'buffer_destinations'];
  end if;
  if archive_format = 'published-editions' or to_regclass('public.article_edition_archive') is not null then
    optional_tables := optional_tables || array['article_edition_archive'];
  end if;
  lock table public.owners in share mode;
  if (select count(*) from public.owners) <> 1
     or not exists (select 1 from public.owners where user_id=expected_owner) then
    raise exception 'Staging must have exactly the archive owner UUID provisioned';
  end if;
  foreach name in array array[
    'articles', 'article_revisions', 'article_heads', 'publication_approvals', 'publications',
    'site_settings', 'jobs', 'ai_usage_reservations', 'ai_usage_months', 'review_findings',
    'channel_versions', 'channel_version_heads', 'manual_channel_publications', 'linkedin_publications'
  ] || optional_tables || distribution_tables loop
    if to_regclass(format('public.%I', name)) is null then
      if archive_format='legacy' and name=any(optional_tables) then continue; end if;
      raise exception 'Missing target table public.%', name;
    end if;
    execute format('lock table public.%I in access exclusive mode', name);
    if name='resume_draft' then continue; end if;
    execute format('select exists (select 1 from public.%I)', name) into populated;
    if populated then raise exception 'Restore needs an empty target: public.%', name; end if;
  end loop;
  if to_regclass('public.resume_draft') is not null then
    if exists (select 1 from public.resume_draft d where
      to_jsonb(d) - 'updated_at' <> jsonb_build_object(
        'singleton',true,'content',public.empty_resume(),'revision',0,'portuguese_revision',0,
        'reviewed_revision',null,'reviewed_portuguese_revision',null
      ) || case when to_jsonb(d) ? 'source_locale' then jsonb_build_object(
        'source_locale',case when to_jsonb(d)->>'source_locale'='en' then 'en' else 'pt' end,'source_version',0,'translation_source_version',null,
        'reviewed_source_version',null,'active_request_id',null
      ) else '{}'::jsonb end || case when to_jsonb(d) ? 'canonical_content' then jsonb_build_object(
        'canonical_content',public.empty_resume()->'en'
      ) else '{}'::jsonb end) then
      raise exception 'Restore cannot overwrite a non-pristine résumé draft';
    end if;
    if archive_format<>'legacy' then delete from public.resume_draft; end if;
  end if;
end;
$restore$;
