# Readline

**Independent publishing for technical ideas.**

Readline gives engineers a home for the work worth writing about. Publish essays on software engineering and AI, share the projects behind them, and write in the language that fits each article from one private editorial studio. The site navigation is Portuguese.

## The reading experience

- **A publication readers can follow.** Lead with a featured essay, help readers find the rest through a searchable archive, and offer one RSS feed with both Portuguese and English originals.
- **A home for your work.** Give projects a dedicated index and share your background through an About page and a résumé in its published language.
- **Built for long-form writing.** Give code samples, tables, and technical explanations room to breathe in light and dark themes.

## The editorial studio

- **Take a draft from idea to publication.** Choose Portuguese (the default) or English when you create an article. Write in Markdown, optionally request an AI review, then select **Publicar original** to publish the exact saved revision. No AI configuration or translation is required. On that revision, acknowledge any existing review findings before publishing. Historical alternate editions remain available to read and copy in the private revision history.
- **Take published work further.** Adapt an article for LinkedIn or export it for Substack. LinkedIn posting requires explicit approval. Substack publishing happens on Substack after export.
- **One original per article.** Readers may use their browser to translate it. Older published translations retain their exact URLs as historical editions, but the Studio no longer generates or manages translations.
- **Edit your résumé and site settings once.** New résumés default to English; profile and site identity default to Portuguese. Publish the saved résumé or explicitly save and publish either settings section. A historical paired résumé is displayed in its recorded original language; its frozen release and earlier draft payloads are preserved. Older content is available privately for reference.

The public site and core Studio authoring work without Gemini or a worker. The worker handles optional AI review and channel adaptation. Gemini usage is metered; the app budget is not a provider billing cap.

## Run locally

Use Node.js **22.14 or later in the 22.x series, or 24.x**, and npm **10 or 11**. Install Docker and the Supabase CLI to run the local database.

```sh
git clone https://github.com/brunofreitasv/Readline.git
cd Readline
npm ci
cp .env.example .env.local
```

In PowerShell, use `Copy-Item .env.example .env.local` to copy the environment file. Follow the [local setup guide](docs/operations/deployment.md#1-run-locally) to start Supabase, apply migrations, and configure keys. Run `npm run dev`, then open the [homepage](http://localhost:3000/pt). Legacy English section URLs redirect to the same site; English originals retain their own article URLs. Set up Google sign-in and provision the owner account to access `/studio`.

## Documentation

- [Setup and deployment](docs/operations/deployment.md) covers OAuth, migrations, Vercel, and the worker.
- [Local testing](docs/operations/testing.md) covers unit, SQL, integration, and browser checks.
- [LinkedIn integration](docs/operations/integrations.md) covers account setup and publishing approval.
- [Single-language release evidence](docs/security/single-language-validation.md) separates passing checks from outstanding release gates.
- [Editorial backup and restore](docs/operations/restore.md) covers backup scope and recovery.
