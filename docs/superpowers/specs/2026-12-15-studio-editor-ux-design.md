# Studio editor UX refresh

Bruno approved a workflow-focused redesign of Configurações and Currículo on Dec 14 (Brasília). Adding spacing alone would leave editing, translation, review, publishing, and destructive actions competing for attention. A mandatory wizard would add unnecessary friction.

- Settings: accessible tabs for Perfil público, Identidade do site and Consumo de IA; retain each section's local edits and in-flight polling. Put shared fields with the original; translated content and the manual editor in a review view. Preserve independent publication scopes and shared-only publishing.
- Curriculum: original edit and translation/review views, with Resumo, Experiência, Formação and Competências visually separated, and quieter per-entry removal controls. Preview the saved editions separately from a prepared candidate.
- Both: one prominent currently available action, following Salvar rascunho → Preparar publicação → Usar tradução preparada → Confirmar revisão → Publicar. Show status and errors, keep manual editing, retry, language promotion, history and destructive actions discoverable but secondary.
- Preserve buffers, access, field constraints, exact-revision safeguards, confirmation, keyboard access, responsive and light/dark styles. No schema, server mutations, dependencies or new provider calls.
