begin;

-- Evidence references are verified against returned snippets before insertion.
-- Keep this storage constraint as defense in depth; factual text is never
-- eligible for the editorial apply RPC.
alter table public.review_findings
  drop constraint review_finding_phase_contract,
  add constraint review_finding_phase_contract check ((
    (phase is null and editorial_category is null and outcome is null)
    or (phase = 'editorial' and category = 'opinion' and status = 'inconclusive'
      and editorial_category in ('clarity','structure','grammar','repetition','argument')
      and outcome = 'suggestion' and suggestion is not null and evidence = '[]'::jsonb)
    or (phase = 'factual' and editorial_category is null and category = 'fact'
      and ((outcome = 'supported' and status = 'supported')
        or (outcome = 'challenged' and status = 'contradicted')
        or (outcome in ('mixed','insufficient') and status = 'inconclusive'))
      and (suggestion is null or (
        outcome in ('challenged','mixed') and length(btrim(suggestion)) between 1 and 800
        and suggestion !~ '[[:cntrl:]]' and suggestion <> quote
        and jsonb_typeof(evidence) = 'array'
        and jsonb_path_exists(evidence, '$[*] ? ((@.relation == "challenges" || @.relation == "qualifies") && @.provenance == "tavily_snippet" && @.excerpt like_regex "^.{20,255}.{0,65}$" flag "s" && @.url like_regex "^https?://.+" && @.supportId.type() == "string")')
      )))
  ) is true);

commit;
