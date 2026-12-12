# Feature Specification: Professional Blog Presentation

**Feature Branch**: `[001-professional-blog]`

**Created**: 2026-12-11

**Status**: Draft

**Input**: User description: "The app layout and usability is too poor right now and does not seem like a professional blog page. Refactor the entire layout and visuals using https://www.taniarascia.com/ as a reference. Add a presentation page with social icons and an about summary, a Blog menu with all articles, a Projects menu with projects, About me, and Resume. Skip Shelves. The Resume should be editable in the studio."

## Clarifications

### Session 2026-12-12 
 
 - Q: O que o proprietário deve poder remover no editor do currículo? → A: Somente o rascunho bilíngue inteiro.

- Q: Cada projeto deve continuar sendo um artigo marcado como projeto ou ganhar cadastro próprio com descrição, ano e links de demonstração/código? → A: Continuar usando artigos publicados com tag de projeto, sem cadastros independentes nem campos de demonstração/código.
- Q: Quando o proprietário salva uma alteração no currículo, ela deve ficar pública imediatamente ou aguardar uma ação explícita de publicação? → A: Salvar como rascunho e publicar explicitamente depois; alterações salvas não substituem a versão pública até a publicação.
- Q: As versões em português e inglês do currículo podem ser publicadas separadamente, ou precisam ser publicadas juntas? → A: Publicar as duas línguas juntas; nenhuma versão nova fica pública até que ambas estejam prontas.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Discover the author and site (Priority: P1)

A visitor opens the public site and quickly understands who writes it, what the site covers, and where to find its articles, projects, biography, and résumé. The same experience is available in Portuguese and English, with social profiles represented by recognizable icons.

**Why this priority**: The presentation page and navigation establish a professional first impression and provide the entry point to every other public section.

**Independent Test**: For the P1 preview, open the home page in both languages and check the configured social links and available P1 destinations. After US3, verify all four public destinations from home on desktop and mobile.

**Acceptance Scenarios**:

1. **Given** a visitor opens `/pt` or `/en`, **When** the page loads, **Then** the localized author name, Latest section, and any available summary and social links appear with links to Blog, Projects, About, and Resume.
2. **Given** GitHub or LinkedIn is configured, **When** the visitor views the presentation page, **Then** each configured profile is represented by an icon link with an accessible name.
3. **Given** the visitor uses a narrow screen or keyboard, **When** they navigate the site, **Then** every menu item and social link remains visible or reachable and operable.

---

### User Story 2 - Browse articles and projects (Priority: P1)

A visitor browses all published articles in the selected language, narrows the list by text or topic, and opens an article. They can also browse the projects without confusing project posts with ordinary articles.

**Why this priority**: Finding and reading published work is the primary purpose of the blog and the clearest way to demonstrate professional work.

**Independent Test**: With published articles in both locales, compare the unfiltered article list to the active published set, use text and topic filters, and open a project and a regular article.

**Acceptance Scenarios**:

1. **Given** published articles exist in the selected language, **When** a visitor opens Blog without filters, **Then** every active published non-project article in that language appears in reverse publication order.
2. **Given** the visitor enters a search term or selects a topic, **When** the list updates, **Then** only matching articles appear and the visitor can clear the filter to restore the full list.
3. **Given** published project-tagged articles exist, **When** the visitor opens Projects, **Then** each appears as a project entry with a link to its published article and none appears in the regular Blog list.
4. **Given** no items match the search or a locale has no published items, **When** the visitor opens the relevant list, **Then** a localized empty state explains the result and offers a way back to the full list.

---

### User Story 3 - Read the biography and résumé (Priority: P2)

A visitor reads the author's longer biography and a structured résumé in their chosen language. The site owner maintains résumé information through the private editorial studio.

**Why this priority**: A clear biography and résumé let readers and potential collaborators understand the author's background and experience.

**Independent Test**: As the owner, add and edit résumé entries in both languages in the studio; as a public visitor, confirm the localized sections and ordering on the résumé page.

**Acceptance Scenarios**:

1. **Given** the owner has published résumé content, **When** a visitor opens Resume in Portuguese or English, **Then** the page shows the matching localized profile, experience, education, and skills content.
2. **Given** the owner edits only one language or has not published, **When** a public visitor opens either Resume page, **Then** both pages continue to show the previous bilingual release, or both show the localized empty state if no release exists.
3. **Given** the owner has complete Portuguese and English résumé drafts, **When** they preview and publish the bilingual release, **Then** both public pages switch to the new content together and the studio controls remain private.
4. **Given** the owner withdraws the active release, **When** a visitor opens either résumé page, **Then** both pages show the localized unavailable state and neither is listed in the sitemap.
5. **Given** a résumé section has no published entries, **When** a visitor opens the résumé page, **Then** the empty section is omitted and the remaining sections keep a readable layout. 
 6. **Given** the owner has a saved bilingual draft, **When** they confirm Discard draft, **Then** saved PT and EN draft content and its review confirmation are cleared, and the public pages keep their prior state.

### Edge Cases

- A missing biography omits the home summary and preserves the Latest section and configured social links. About uses localized fallback copy when the biography is blank. Unconfigured social links are omitted on both pages.
- One locale has no matching published articles or projects while the other locale has content; each locale shows only its own availability and a localized empty state.
- An article is tagged as a project in Portuguese or English; the corresponding translated publication is consistently classified in both locales when available.
- A search has no matches or is cleared; the list explains the result and can return to all articles.
- One résumé language is incomplete or publication fails; neither public language changes, and private draft content remains visible only in the studio.
- A visitor changes languages on an article whose translation is unavailable; the site does not link to a missing article.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The public site MUST present a consistent visual identity and primary navigation across the home page, article list, project list, About page, résumé page, and article reading pages.
- **FR-002**: The home page MUST present the selected language's author title, a short personal summary when a biography is available, a localized Latest section for recent published articles, recognizable links for configured social profiles, and direct navigation to Blog, Projects, About, and Resume.
- **FR-003**: Public navigation and page content MUST be available in Portuguese and English, with localized page labels and equivalent routes.
- **FR-004**: The Blog page MUST list all active published non-project articles for the selected language in reverse publication order and provide text search and topic filtering.
- **FR-005**: The Projects page MUST list active published articles identified as projects by the existing project tags, with each project linking to its article; these posts MUST be excluded from the regular Blog list.
- **FR-006**: The About page MUST present the selected language's biography and configured social profile links.
- **FR-007**: The public résumé MUST support a localized profile summary, professional experience, education, and skills in one bilingual release.
- **FR-008**: The owner MUST be able to create, edit, preview, and discard the entire private bilingual résumé draft through the studio without editing application code. Discard clears both draft languages and their review confirmation while preserving any active public release. The removal action applies to the whole draft.
- **FR-009**: Public résumé pages MUST show only the active explicitly published bilingual release. Before first publication and after withdrawal, both pages MUST show a localized unavailable state. Drafts and previews MUST remain private to the provisioned owner.
- **FR-010**: Social profile icons MUST have accessible names, and all navigation, search, filter, and résumé controls MUST be usable by keyboard and screen reader. Focus MUST be visible and follow the visual reading order. In Studio, keyboard focus MUST move through résumé fields in displayed order, then draft actions and preview controls. The current page, selected language, and active résumé preview tab MUST be programmatically exposed.
- **FR-011**: Every public page MUST adapt to mobile and desktop viewports without page-level horizontal overflow or loss of core content and navigation. On article pages, long URLs MUST wrap, images MUST fit the reading column, and wide code blocks may scroll within their own container.
- **FR-012**: Empty, unavailable, and no-search-results states MUST be presented in the selected language without exposing drafts or withdrawn publications.
- **FR-013**: The site MUST NOT add a Shelves section or navigation item.
- **FR-014**: The owner MUST explicitly publish a résumé draft before it replaces the public résumé; the studio MUST make the public effect of the publish action clear.
- **FR-015**: Résumé publication MUST validate that both Portuguese and English content are ready and replace both public versions together; if either language is incomplete or publication fails, neither public version MUST change.

- **FR-016**: The owner MUST be able to withdraw the active bilingual résumé in one action. Both public pages MUST show the localized unavailable state and both sitemap entries MUST disappear. Private drafts remain available.
- **FR-017**: Before publishing, the owner MUST confirm that English was reviewed against the current Portuguese source revision. Editing either language invalidates confirmation.

- **FR-018**: Blog MUST link to Projects when its unfiltered archive is empty, offer Clear filters when there are no matches, and offer Retry when content is temporarily unavailable. Retry MUST preserve the current search and topic filter. Recovery controls MUST be localized.

### Key Entities *(include if data involved)*

- **Public Profile**: The author's localized title and biography and configured social profile URLs.
- **Published Article**: A locale-specific public article with publication date, topic tags, and active or withdrawn status.
- **Project Article**: A published article marked by the existing project tags and listed separately from ordinary articles.
- **Résumé Draft and Published Résumé**: A paired Portuguese and English professional summary and ordered sections, with private editable drafts and a jointly published public release.
- **Résumé Entry**: A localized experience, education, or skill item maintained by the owner and displayed on the public résumé.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In both supported languages, a visitor can reach Blog, Projects, About, and Resume from the home page in one navigation action after US3. The P1 preview covers the home, Blog, Projects and article reading flows. Full US1 acceptance follows US3.
- **SC-002**: With no search or topic filter applied, 100% of active published non-project articles for the selected language appear on Blog, and 100% of active published project articles appear on Projects.
- **SC-003**: A visitor can find a known article by its title or topic and open it within 3 interactions from the Blog page.
- **SC-004**: The home page, navigation, article list, article reading pages, projects list, About, and Resume remain usable at 360 px mobile width and at a 1280 px desktop width without page-level horizontal scrolling, including articles with long URLs, wide code blocks, and large images.
- **SC-005**: The owner can create and preview both localized résumé drafts without modifying code; publishing replaces both public versions together, and an incomplete draft in either language leaves the current public release unchanged.
- **SC-006**: All public routes and navigation controls have localized labels, and all social icons and interactive controls expose accessible names and keyboard operation.

- **SC-007**: Post-change routes meet the applicable absolute and baseline limits in the [performance protocol](quickstart.md#performance-protocol).
- **SC-008**: Editing either résumé language after English review blocks publication until renewed confirmation. A withdrawn release stays unavailable in both languages when its original publish request is replayed.

## Assumptions

- The visual direction will use the reference as inspiration for a personal editorial website, not reproduce its exact branding, copy, assets, or layout details.
- “Shelves” is explicitly out of scope.
- Existing profile fields remain the source for the localized author title, biography, GitHub URL, and LinkedIn URL; social icons are shown only when their URLs are configured.
- Existing published articles tagged `projeto`, `projetos`, `project`, `projects`, or `portfolio` remain the source of project entries. Project cards link to the published article; separate project records and demo/source URLs are out of scope.
- The Résumé is an on-site page with structured, owner-editable content in both locales, as selected by the user. Portuguese and English drafts are published together as one release. The owner supplies the personal résumé information; no content is inferred.
- Old home links with a recognized project-marker tag go to the localized Projects index. Other nonblank tags retain their filter in the localized Blog.
- Existing article routes and locale-aware publication availability remain valid; the new public sections link to them without exposing drafts or withdrawn content.
- No new social networks are added until their profile URLs can be managed by the owner.
