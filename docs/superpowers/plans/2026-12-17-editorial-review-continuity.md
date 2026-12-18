# Editorial review continuity implementation

- [x] Reproduce lost acknowledgment after saving a new revision in embedded SQL.
- [x] Add owner and worker continuity, exact publish acknowledgment and explicit prior-result UI.
- [x] Add owner-selected public search hints, explicit recheck and bounded factual correction suggestions.
- [x] Add test coverage for changed, ambiguous and unchanged contexts, owner/worker permissions, fixed search endpoint and exact source matching.
- [x] Verify the integrated rollback/upgrade SQL, unit suite, fixture tests,
  typecheck, lint and production build. The isolated writer scenario used real
  application and worker entry points with simulated provider output. Playwright
  could not launch Chromium in the available environment.
- [ ] Update draft PR #8 without merging. Push pending. Apply hosted migrations
  only when separately requested.
