-- Invoked after COPY and request cleanup in the same restore transaction.
-- A pre-0023 archive omits the canonical CV column. Only those archives
-- need to derive it from their frozen legacy draft, never the newer ones.
do $restore$
begin
  -- Six-table legacy archives must be restored at their original schema.
  -- A modern archive preserves all canonical values, including null for
  -- an untouched section; only old archives need promotion.
  if current_setting('readline.restore_format') = 'legacy' then
    if to_regprocedure('public.promote_legacy_settings_v4()') is not null then
      raise exception 'Restore legacy archives at their original schema version';
    end if;
    return;
  end if;
  if to_regprocedure('public.initialize_canonical_resume_draft()') is not null then
    if current_setting('readline.restore_canonical_resume', true) not in ('true','false')
       or current_setting('readline.restore_canonical_resume', true) is null then
      raise exception 'Canonical résumé archive marker missing';
    end if;
    if current_setting('readline.restore_canonical_resume') = 'false' then
      perform public.promote_legacy_settings_v4();
      perform public.initialize_canonical_resume_draft();
    end if;
  end if;
end;
$restore$;
