# Editorial context orthography implementation plan

> Use test-driven development and run the same cases for both prompt variants.

**Approved design:** Generalize the mechanical pass to use grammatical context, preserve deliberate informal voice and verbatim content, and check for missed objective errors in the second look. Use one model call and the existing editor safety checks. Do not add words from the reported case to the prompt or implementation.

- [x] Require exact corrected drafts for isolated, mixed, and unmodified prose/code examples. Test omission, deletion, and tone changes as failures.
- [x] Add a contextual prompt variant while preserving the current prompt for A/B runs. Keep model, schema, and validation identical.
- [x] Run unit and offline cases; distinguish deterministic regression protection from a live quality comparison.
