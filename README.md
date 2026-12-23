# Readline

**Independent publishing for technical ideas.**

Readline gives engineers a home for the work worth writing about. Publish essays on software engineering and AI, share the projects behind them, and write in the language that fits each article from one private editorial studio. The site navigation is Portuguese.

## The reading experience

- **A publication readers can follow.** Lead with a featured essay, help readers find the rest through a searchable archive, and offer one RSS feed with both Portuguese and English originals.
- **A home for your work.** Give projects a dedicated index and share your background through an About page and a résumé in its published language.
- **Built for long-form writing.** Give code samples, tables, and technical explanations room to breathe in light and dark themes.

## The editorial studio

- **Write and save the original.** The Studio autosaves a private working draft. Use **Salvar versão** in the header to save a revision. If another tab saves first, compare your local draft with the saved text and choose which to keep. Revision history includes recorded findings and sources.
- **Review and publish the original.** Choose Portuguese (the default) or English, then write in Markdown. Optional editorial review applies compatible edits to the private working draft. Inspect the diff, restore individual passages or undo the whole review before saving a version. Fact-check the saved text separately; evidence gaps are warnings and unresolved contradictions need explicit acknowledgement on that version. Select **Publicar** or **Publicar atualização**. Neither AI nor translation is required.
- **Confirm publication effects in Studio.** The saved preview shows the blog and the effect for every Buffer channel. Every release generates an editable preview for each selected channel. Approve each preview before Readline sends it as a Buffer draft or adds it to the Buffer queue, depending on the configured mode. If the destinations or mode change, review the refreshed confirmation before publishing. The public link is available once the blog is published, and each channel shows its delivery status separately.
- **One original per article.** Readers may use their browser to translate it. Older published translations retain their exact URLs as historical editions, but the Studio no longer generates or manages translations.
- **Edit your résumé and site settings once.** New résumés default to English; profile and site identity default to Portuguese. Publish the saved résumé or explicitly save and publish either settings section. A historical paired résumé is displayed in its recorded original language; its frozen release and earlier draft payloads are preserved. Earlier résumé and settings content stays in private database history, not in the editors.

Gemini powers optional Studio review; Tavily is optional for source-backed factual checking. The worker handles review and distribution. A Buffer draft or scheduled item is not a sent post. Review and distribution previews use the same Gemini budget, which is not a provider billing cap.

## Run locally

Use Node.js **22.14 or later in the 22.x series, or 24.x**, and npm **10 or 11**. Install Docker and the Supabase CLI to run the local database.

```sh
git clone https://github.com/brunofreitasv/Readline.git
cd Readline
npm ci
cp .env.example .env.local
```

In PowerShell, use `Copy-Item .env.example .env.local` to copy the environment file. Follow the [local setup guide](docs/operations/deployment.md#1-run-locally) to start Supabase, apply migrations, and configure keys. Run `npm run dev`, then open the [homepage](http://localhost:3000/pt). Legacy English section URLs redirect to the same site; English originals retain their own article URLs. Set up Google sign-in and provision the owner account to access `/studio`.

To try distribution with an isolated local database and a Buffer test account, see [local draft testing](docs/operations/testing.md#test-buffer-drafts-locally). No proxy or public domain is required.

## Documentation

- [Setup and deployment](docs/operations/deployment.md) covers OAuth, migrations, Vercel, and the worker.
- [Local testing](docs/operations/testing.md) covers unit, SQL, integration, and browser checks.
- [Headless editorial evals](evals/README.md) covers replay, live Gemini, and adding pass/fail regressions.
- [Buffer distribution](docs/operations/integrations.md) covers connection setup, draft mode, approval and reconciliation.
- [Editorial and distribution validation](docs/security/editorial-buffer-validation.md) separates passing checks from outstanding release gates.
- [Editorial backup and restore](docs/operations/restore.md) covers backup scope and recovery.
