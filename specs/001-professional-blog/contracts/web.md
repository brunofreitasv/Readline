# Public and Studio Contracts

## Public routes

| Route | Behavior |
| --- | --- |
| `/` | Preserve redirect to `/pt`. |
| `/{pt,en}` | Show the localized author title and short summary when the selected locale bio is available, configured social links, a localized Latest section with up to four recent Blog entries, and up to four projects. When the bio is blank, omit the summary and keep the other home sections. When there are no recent articles, keep Latest with localized empty copy. |
| `/{pt,en}/blog` | List all active non-project articles via pages of 24, ordered by publication time descending then ID descending. `q` filters title and summary case-insensitively within the chosen locale. `tag` filters by topic. Combine both when present. Changing or clearing filters returns to page one. |
| `/{pt,en}/projects` | List active localized project entries with the published article as their destination. Use the same page size and order as Blog. |
| `/{pt,en}/about` | Show the full localized bio and configured social profiles. Use localized default copy when the bio is blank. |
| `/{pt,en}/resume` | Show the requested language of the active published release or a localized unavailable message. Include both résumé pages in the sitemap only while a release is active. |
| `/pt/artigos/{slug}`, `/en/articles/{slug}` | Preserve canonical paths, published-only reads and switch only to an existing published translation. Preserve locale-specific RSS URLs. |

An old `/{locale}?tag=...` URL redirects to localized Projects for a normalized project marker from the spec. Other nonblank tags redirect to localized Blog with the original tag preserved. Blank tags resolve to home. Pagination links retain `q` and `tag`. Invalid page inputs default to page one. Bound search terms to 100 characters and treat wildcard characters as literal text. Distinguish an empty unfiltered Blog (localized link to Projects), no filter results (localized Clear filters control), and a temporary content failure (localized Retry control preserving the current URL, including search and topic). Omit social links without configured URLs. Use visible focus following the visual reading order, named icon links, and programmatically exposed current-page and selected-language states. At 360 px and 1280 px, article URLs wrap and images fit the column. Wide code scrolls within its own container without page-level overflow.

## Studio résumé

- `/studio/resume` requires a provisioned owner for editing and preview.
- **Save draft** accepts PT and EN content and the expected draft revision. Returns the new revision or field errors or a stale-edit message.
- **Preview** shows the saved draft with a private status label and language selection. Expose the selected preview tab and content language to screen readers. Keep focus visible in the displayed field order, followed by draft actions and preview controls. 
 - **Discard draft** is an explicit owner-only action that accepts the expected draft revision. On success, it clears both draft languages and English review confirmation and returns the editor to an empty draft state. It preserves any active public release. A stale request cannot discard a newer draft.
- **Confirm English review** records the current draft revision and Portuguese source revision. Any content edit clears confirmation.
- **Publish both languages** accepts the previewed revision and requires current English review confirmation. On success, show when it went live. On validation, authorization or concurrency failure, keep the prior public release and show an actionable message to the owner.
- **Withdraw both languages** accepts the expected release revision. Success makes both public pages unavailable and removes both sitemap entries on the next read. A stale request cannot withdraw a newer release. A repeat for the same withdrawn release is harmless.
