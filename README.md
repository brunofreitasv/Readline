# Readline

**Independent publishing for technical ideas.**

Readline gives engineers a home for the work worth writing about. Publish essays on software engineering and AI, share the projects behind them, and write in the language that fits each article from one private editorial studio. The site navigation is Portuguese.

## The reading experience

- **A publication readers can follow.** Lead with a featured essay, help readers find the rest through a searchable archive, and offer one RSS feed with both Portuguese and English originals.
- **A home for your work.** Give projects a dedicated index and share your background through an About page and a résumé in its published language.
- **Built for long-form writing.** Give code samples, tables, and technical explanations room to breathe in light and dark themes.

## The editorial studio

- **Review and publish the original.** Choose Portuguese (the default) or English, then write in Markdown. Optional editorial review suggests precise edits you can preview and apply together to a new revision. Factual checking shows evidence separately or says when search was unavailable. Acknowledge the exact revision’s findings, then select **Publicar** or **Publicar atualização**. Neither AI nor translation is required.
- **Distribute after publication.** Each new publication or update queues an immutable event. Optional n8n workflows generate a summary, hook, and link from the published article. X previews are dry-run by default; updates require approval of the exact preview in n8n. Blog publication does not wait for distribution.
- **One original per article.** Readers may use their browser to translate it. Older published translations retain their exact URLs as historical editions, but the Studio no longer generates or manages translations.
- **Edit your résumé and site settings once.** New résumés default to English; profile and site identity default to Portuguese. Publish the saved résumé or explicitly save and publish either settings section. A historical paired résumé is displayed in its recorded original language; its frozen release and earlier draft payloads are preserved. Earlier résumé and settings content stays in private database history, not in the editors.

Gemini powers optional Studio review; Tavily is optional for source-backed factual checking. The worker services review and event delivery independently. “Accepted” means n8n stored an event, not that a social post was sent. The Studio budget is not a provider billing cap and does not meter n8n’s separate Gemini usage.

## Run locally

Use Node.js **22.14 or later in the 22.x series, or 24.x**, and npm **10 or 11**. Install Docker and the Supabase CLI to run the local database.

```sh
git clone https://github.com/brunofreitasv/Readline.git
cd Readline
npm ci
cp .env.example .env.local
```

In PowerShell, use `Copy-Item .env.example .env.local` to copy the environment file. Follow the [local setup guide](docs/operations/deployment.md#1-run-locally) to start Supabase, apply migrations, and configure keys. Run `npm run dev`, then open the [homepage](http://localhost:3000/pt). Legacy English section URLs redirect to the same site; English originals retain their own article URLs. Set up Google sign-in and provision the owner account to access `/studio`.

For an interactive local n8n dry-run without a public domain or API keys, see [local n8n rehearsal](automation/n8n/local/README.md).

## Documentation

- [Setup and deployment](docs/operations/deployment.md) covers OAuth, migrations, Vercel, and the worker.
- [Local testing](docs/operations/testing.md) covers unit, SQL, integration, and browser checks.
- [n8n distribution](docs/operations/integrations.md) covers delivery, dry-run previews, approval and reconciliation.
- [Editorial and distribution validation](docs/security/editorial-n8n-validation.md) separates passing checks from outstanding release gates.
- [Editorial backup and restore](docs/operations/restore.md) covers backup scope and recovery.
