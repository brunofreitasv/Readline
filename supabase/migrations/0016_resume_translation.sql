-- The legacy PT counters and every released snapshot remain intact.
alter table public.resume_draft
  add column source_locale text not null default 'pt' check (source_locale in ('pt','en')),
  add column source_version integer not null default 0 check (source_version >= 0),
  add column translation_source_version integer,
  add column reviewed_source_version integer,
  add column active_request_id uuid references public.content_translation_requests(id) on delete set null;
alter table public.resume_release
  add column source_locale text not null default 'pt' check (source_locale in ('pt','en')),
  add column source_version integer;
update public.resume_draft set source_version=portuguese_revision;
update public.resume_release set source_version=portuguese_revision;

-- Keep displaced target text independently of jobs/releases. No client or
-- worker can mutate or read this table directly; the owner RPC returns it.
create table public.resume_translation_history (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.owners(user_id) on delete cascade,
  locale text not null check (locale in ('pt','en')),
  content jsonb not null,
  created_at timestamptz not null default now()
);
create index resume_translation_history_owner_order
  on public.resume_translation_history(owner_id,created_at desc,id desc);
alter table public.resume_translation_history enable row level security;
revoke all on public.resume_translation_history from public, anon, authenticated, service_role;

create function public.resume_pair_compatible(p_source jsonb, p_target jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
begin
  if not public.content_translation_source_valid('resume',p_source)
    or not public.content_translation_source_valid('resume',p_target)
    or not public.resume_valid(jsonb_build_object('pt',p_source,'en',p_target),true) then
    return false;
  end if;
  return public.content_translation_invariants('resume',p_source) is not distinct from
    public.content_translation_invariants('resume',p_target);
end;
$$;
revoke all on function public.resume_pair_compatible(jsonb,jsonb) from public, anon, authenticated, service_role;

update public.resume_draft set translation_source_version=source_version, reviewed_source_version=source_version
  where reviewed_revision=revision and reviewed_portuguese_revision=portuguese_revision
    and public.resume_pair_compatible(content->'pt',content->'en');

create function public.change_resume_v2(p_action text,p_revision integer,p_content jsonb default null,
  p_source_locale text default null,p_request_id uuid default null,p_replace_target boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.resume_draft;
  r public.resume_release;
  req public.content_translation_requests;
  v_owner uuid := auth.uid();
  v_target text;
  v_direction text;
  v_content jsonb;
  v_version integer;
  v_translation integer;
  v_reviewed boolean;
  v_ready boolean;
  v_status text;
  v_job_status text;
  v_error text;
  v_replacement boolean;
  v_active_id uuid;
  v_candidate jsonb;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if p_action is null or p_action not in ('status','save_source','promote','prepare','apply_candidate',
    'save_target','review','publish','discard','withdraw') then
    raise exception using errcode='22023', message='INVALID_ACTION';
  end if;
  if p_action='status' then
    select * into strict d from public.resume_draft where singleton;
  else
    select * into strict d from public.resume_draft where singleton for update;
  end if;
  select * into r from public.resume_release where singleton;
  v_target := case d.source_locale when 'pt' then 'en' else 'pt' end;
  v_ready := coalesce(d.translation_source_version=d.source_version,false)
    and public.resume_pair_compatible(d.content->d.source_locale,d.content->v_target);
  if p_action<>'status' and d.active_request_id is not null then
    select * into req from public.content_translation_requests
      where id=d.active_request_id and owner_id=v_owner and subject='resume' and invalidated_at is null
        and source_locale=d.source_locale and source_version=d.source_version and source=d.content->d.source_locale
      for update;
  end if;

  if p_action='status' then
    null;
  elsif p_action='withdraw' then
    if r.source_revision is null or r.source_revision is distinct from p_revision then
      raise exception using errcode='PT409', message='STALE';
    end if;
    if r.withdrawn_at is null then
      update public.resume_release set withdrawn_at=now() where singleton returning * into r;
    end if;
  elsif p_action='publish' and r.source_revision=p_revision then
    if r.withdrawn_at is not null then raise exception using errcode='22023', message='WITHDRAWN'; end if;
  elsif p_action='apply_candidate' and req.id=p_request_id and v_ready
    and d.revision=req.expected_draft_revision+1
    and (p_revision=req.expected_draft_revision or p_revision=d.revision)
    and req.result=d.content->v_target then
    -- Exact replay after apply, but not after any content or direction edit.
    null;
  else
    if d.revision is distinct from p_revision then raise exception using errcode='PT409', message='STALE'; end if;
    v_content := d.content;
    v_direction := d.source_locale;
    v_version := d.source_version;
    v_translation := d.translation_source_version;
    if p_action='save_source' then
      if p_source_locale is distinct from d.source_locale or not public.content_translation_source_valid('resume',p_content) then
        raise exception using errcode='22023', message='INVALID_RESUME';
      end if;
      v_content := jsonb_set(d.content,array[d.source_locale],p_content);
      if v_content is distinct from d.content then
        v_version := v_version+1;
        v_translation := null;
      end if;
    elsif p_action='promote' then
      if p_source_locale is distinct from v_target
        or not public.content_translation_source_valid('resume',d.content->v_target)
        or ((d.content->v_target = public.empty_resume()->v_target) and d.content->d.source_locale <> public.empty_resume()->d.source_locale) then
        raise exception using errcode='22023', message='INVALID_RESUME';
      end if;
      v_direction := v_target;
      v_version := v_version+1;
      v_translation := null;
    elsif p_action='discard' then
      v_content := public.empty_resume();
      v_version := v_version + case when d.content->d.source_locale is distinct from v_content->d.source_locale then 1 else 0 end;
      v_translation := null;
    elsif p_action='save_target' then
      if p_source_locale is distinct from v_target
        or not public.resume_pair_compatible(d.content->d.source_locale,p_content) then
        raise exception using errcode='22023', message='INVALID_RESUME';
      end if;
      v_content := jsonb_set(d.content,array[v_target],p_content);
      v_translation := d.source_version;
    elsif p_action='prepare' then
      if p_request_id is not null and p_request_id is distinct from req.id then
        raise exception using errcode='PT409', message='STALE';
      end if;
      if not v_ready then
        if not public.content_translation_source_valid('resume',d.content->d.source_locale)
          or not public.resume_valid(jsonb_build_object('pt',d.content->d.source_locale,'en',d.content->d.source_locale),true) then
          raise exception using errcode='22023', message='INVALID_RESUME';
        end if;
        v_replacement := d.content->v_target <> public.empty_resume()->v_target;
        if req.id is null and (not v_replacement or p_replace_target is true) then
          d.active_request_id := public.create_content_translation_request(v_owner,'resume',d.source_locale,
            d.source_version,d.revision,d.content->d.source_locale);
          perform public.enqueue_content_translation(d.active_request_id);
          update public.resume_draft set active_request_id=d.active_request_id where singleton;
        elsif req.id is not null and p_request_id=req.id then
          perform public.enqueue_content_translation(req.id);
        end if;
      end if;
    elsif p_action='apply_candidate' then
      if req.id is null or p_request_id is distinct from req.id or req.expected_draft_revision is distinct from d.revision
        or req.result is null then
        raise exception using errcode='PT409', message='STALE';
      end if;
      if not public.resume_pair_compatible(d.content->d.source_locale,req.result) then
        raise exception using errcode='22023', message='INVALID_RESUME';
      end if;
      v_content := jsonb_set(d.content,array[v_target],req.result);
      v_translation := d.source_version;
    elsif p_action in ('review','publish') then
      if not v_ready or (p_action='publish' and (d.reviewed_revision is distinct from d.revision
        or d.reviewed_source_version is distinct from d.source_version)) then
        raise exception using errcode='22023', message='REVIEW_REQUIRED';
      end if;
      if p_action='review' then
        update public.resume_draft set reviewed_revision=revision, reviewed_source_version=source_version,
          reviewed_portuguese_revision=portuguese_revision where singleton returning * into d;
      else
        insert into public.resume_release(singleton,content,source_revision,portuguese_revision,source_locale,source_version,published_at,withdrawn_at)
          values (true,d.content,d.revision,d.portuguese_revision,d.source_locale,d.source_version,now(),null)
        on conflict (singleton) do update set content=excluded.content,source_revision=excluded.source_revision,
          portuguese_revision=excluded.portuguese_revision,source_locale=excluded.source_locale,
          source_version=excluded.source_version,published_at=excluded.published_at,withdrawn_at=null
        returning * into r;
      end if;
    end if;
    if p_action in ('discard','promote','apply_candidate') or
      (p_action in ('save_source','save_target') and (v_content is distinct from d.content
        or v_translation is distinct from d.translation_source_version
        or (p_action='save_source' and r.source_revision=d.revision and r.withdrawn_at is not null))) then
      if p_action in ('apply_candidate','save_target')
        and d.content->v_target <> public.empty_resume()->v_target
        and d.content->v_target is distinct from v_content->v_target then
        insert into public.resume_translation_history(owner_id,locale,content) values (v_owner,v_target,d.content->v_target);
      end if;
      if p_action<>'apply_candidate' then
        perform public.invalidate_content_translation(v_owner,'resume');
        d.active_request_id := null;
      end if;
      update public.resume_draft set content=v_content,source_locale=v_direction,source_version=v_version,
        translation_source_version=v_translation,active_request_id=d.active_request_id,revision=revision+1,updated_at=now(),
        portuguese_revision=portuguese_revision+case when content->'pt' is distinct from v_content->'pt' then 1 else 0 end,
        reviewed_revision=null,reviewed_portuguese_revision=null,reviewed_source_version=null
        where singleton returning * into d;
    end if;
  end if;

  v_target := case d.source_locale when 'pt' then 'en' else 'pt' end;
  v_ready := coalesce(d.translation_source_version=d.source_version,false)
    and public.resume_pair_compatible(d.content->d.source_locale,d.content->v_target);
  v_reviewed := v_ready and coalesce(d.reviewed_revision=d.revision and d.reviewed_source_version=d.source_version,false);
  -- Read request result and job state together; the worker commits both
  -- atomically, so polling must not construct a mixed pre/post-finish state.
  select tr.id,tr.result,j.status,j.error_code into v_active_id,v_candidate,v_job_status,v_error
  from public.content_translation_requests tr
  left join lateral (
    select status,error_code from public.jobs
    where content_request_id=tr.id and owner_id=tr.owner_id
    order by (status in ('queued','running')) desc,created_at desc,id desc limit 1
  ) j on true
  where tr.id=d.active_request_id and tr.owner_id=v_owner and tr.subject='resume' and tr.invalidated_at is null
    and tr.source_locale=d.source_locale and tr.source_version=d.source_version and tr.source=d.content->d.source_locale
    and (tr.expected_draft_revision=d.revision or (v_ready and tr.expected_draft_revision+1=d.revision));
  if v_ready then
    v_status := 'ready';
    v_candidate := null;
  elsif v_active_id is not null then
    -- A finished worker result is still private until installation succeeds.
    v_status := case when v_candidate is not null then 'running'
      when v_job_status in ('queued','running') then v_job_status else 'failed' end;
  elsif d.content->v_target=public.empty_resume()->v_target then v_status := 'missing';
  else v_status := 'needs_confirmation';
  end if;
  return jsonb_build_object('content',d.content,'revision',d.revision,'sourceLocale',d.source_locale,
    'sourceVersion',d.source_version,'translationSourceVersion',d.translation_source_version,
    'activeRequestId',v_active_id,'preparationStatus',v_status,
    'preparedCandidate',v_candidate,
    'history',(select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'locale',h.locale,'content',h.content,
      'createdAt',h.created_at) order by h.created_at desc,h.id desc),'[]'::jsonb)
      from public.resume_translation_history h where h.owner_id=v_owner),
    'preparationError',case when v_error in ('AI_DISABLED','BUDGET_EXCEEDED','AI_TEMPORARY','AI_TRANSLATION_FAILED') then v_error else null end,
    'reviewed',v_reviewed,
    'release',case when r.source_revision is not null then
      jsonb_build_object('revision',r.source_revision,'publishedAt',r.published_at,'withdrawnAt',r.withdrawn_at) else null end);
end;
$$;

revoke all on function public.change_resume(text,integer,jsonb),
  public.change_resume_v2(text,integer,jsonb,text,uuid,boolean) from public, anon, authenticated, service_role;
grant execute on function public.change_resume_v2(text,integer,jsonb,text,uuid,boolean) to authenticated;
