# Readline: Portuguese-first editorial workflow

## Product intent
Make Readline fast enough to use weekly as a Brazilian engineering writer. Portuguese is the default for articles, the blog and Brazilian distribution; English remains available for internationally useful articles and the professional CV. AI helps improve writing and optionally generate an English edition; the author never has to maintain two editions of a draft or approve two translations.

## Selected approach
- **Rejected:** compulsory bilingual draft, prepare, apply, pair review and pair publication. Reliable but unnecessarily expensive in attention and operations.
- **Rejected for now:** English-only or browser translation only. Browser translation remains a fallback, but a genuinely published English article can be useful for sharing and search.
- **Selected:** one canonical authoring language per article (PT-BR default; English allowed when the topic warrants it), one human approval of the original, and an optional generated published edition. Settings and CV have one editable language each; no machine translation workflow for either. Preserve the useful spacing, navigation and clear action hierarchy introduced by PR #6.

## Author-facing experience

### Articles
```
Artigos / Novo artigo
Título                 Idioma: Português (default, chosen on creation)
Markdown               Preview
Tags / URL             Salvo · rascunho

[Revisão com IA]    (optional, with findings and suggested edits)
                         [Publicar original]

Publicado · PT     [Ver artigo]
Versão em inglês: nenhuma       [Gerar versão em inglês]
Distribuição       [LinkedIn]   [Substack]
```
No Original/Tradução editing tabs, promotion control, mandatory preparation, apply-candidate, pair review or duplicate publish buttons. After Save, owner can approve/publish the exact saved revision with or without AI configured. Existing AI findings must still be addressed/acknowledged when present; no new finding is fabricated. History stays available under secondary disclosure. Existing original language is preserved; chosen at creation and fixed thereafter in the simplified workflow.

Selecting "Gerar versão em inglês" (or Portuguese for an EN-first post) is explicit consent to generate and directly publish a labeled machine-translated edition of the **current public original**. It is optional, separate from original publication, and disabled with an explanation when AI is not configured. No second human review. Reuse the queue, metering, lease and Markdown protections. Show a compact status, retry, cancel/withdraw as needed; while pending, failed, disabled or stale, original remains public. Never regenerate on typing, reading, reload, or an unpublished source edit. Retry same request idempotently. Source republish does not silently replace or incur charges for the translated edition; mark previous version outdated and offer one click to refresh. Previous published translation remains accessible with a clear stale label; never mark it as a current alternate. Do not overwrite a manually curated legacy edition without explicit replacement confirmation. The generated edition is labeled AI-translated; preserve code, links, tags, URL and original facts. No translation for social channels is automatically sent or posted.

### Currículo
One structured editor with Resume, Experience, Education and Skills sections, one Save draft and explicit Publish action; English default for new CV (international opportunities). Preserve the current source of an existing CV; if it is Portuguese, allow one deliberate change to English using the existing saved English content when valid or manual authoring, without forced translation. Old draft/release remain available privately until deliberately replaced; published snapshots remain unchanged until explicit publish. On single-language publication, serve the original at its existing language route and redirect the noncanonical CV route to it, preserving existing URLs. No translation queue, second editor or pair review. Withdrawal explicit.

### Configurações
Keep Perfil público, Identidade do site and Consumo de IA tabs. A single title/bio, a single slogan, GitHub/LinkedIn and title/browser title once; Portuguese default for new fields. Preserve recorded source language and existing draft content rather than silently selecting an empty locale. "Salvar e publicar" per section, explicit that it changes public content, with optimistic revision check and validation. No prepare, translation, pair review or histories in the normal view; old content remains retrievable via private archive. Keep AI usage read-only. Static PT/EN navigation labels can stay in code, not in editable data.

### Public site
Portuguese default homepage; keep all old paths, actual published EN articles, RSS and sitemap. Existing localized snapshots remain accessible (no deletion). For single-source profile/identity, publicly render canonical source text with correct HTML lang; EN shell may use English static UI, but duplicate original-language content must point to its actual canonical URL, not pretend to be a translated edition. Keep hreflang only for real, current corresponding translations; stale editions link to current original with transparent outdated notice, not advertised as current. Browser-native page translation is the fallback; don't inject a third-party translator into private Studio. No automatic external share.

## Safety and scope
- Forward-only, additive migration(s) from 0017. No rewrite of old migrations, destructive reverse migrations, deletion of historical translations, data reset, changes to real Google/LinkedIn credentials, or removal of existing authentication, CSRF/origin, RLS and exact revision protections.
- Original publish never requires Gemini, a worker job, a translation, or a review that the author didn't request. Optional live provider work must go through already-authorized budget and job boundaries. A generated edition is authorized by explicit owner request on the exact live original, not by pretending a human reviewed the translated text.
- Public output remains a frozen publication snapshot, not a draft, current editor buffer or provider response.
- Reconcile migration ledger (last observed history 0012 despite schema changes 0013–0017) before a new hosted migration. Verify staging, backup/restore, pause old workers, deploy matching app and schema together. Do not apply to hosted Supabase until separately authorized.
