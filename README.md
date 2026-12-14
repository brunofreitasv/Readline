# Readline

**Independent publishing for technical ideas.**

Readline gives engineers a home for the work worth writing about. Publish essays on software engineering and AI, share the projects behind them, and reach readers in English and Portuguese from one private editorial studio.

## The reading experience

- **A publication readers can follow.** Lead with a featured essay, help readers find the rest through a searchable archive, and offer an RSS feed in each language.
- **A home for your work.** Give projects a dedicated index and share your background through an About page and a bilingual résumé.
- **Built for long-form writing.** Give code samples, tables, and technical explanations room to breathe in light and dark themes.

## The editorial studio

- **Take a draft from idea to publication.** Write in Markdown, review claims against external sources, prepare a translation, and approve the revision you want readers to see.
- **Take published work further.** Adapt an article for LinkedIn or export it for Substack. LinkedIn posting requires explicit approval. Substack publishing happens on Substack after export.
- **Manage your publication in one place.** Set your publication name and bilingual homepage tagline, update your profile and links, publish both résumé languages together, and track editorial costs privately.

## Run locally

Use Node.js **22.14 or later in the 22.x series, or 24.x**, and npm **10 or 11**. Install Docker and the Supabase CLI to run the local database.

```sh
git clone https://github.com/brunofreitasv/Readline.git
cd Readline
npm ci
cp .env.example .env.local
```

In PowerShell, use `Copy-Item .env.example .env.local` to copy the environment file. Follow the [local setup guide](docs/operations/deployment.md#1-run-locally) to start Supabase, apply migrations, and configure keys. Run `npm run dev`, then open the [English edition](http://localhost:3000/en) or the [Portuguese edition](http://localhost:3000/pt). Set up Google sign-in and provision the owner account to access `/studio`.

## Documentation

- [Setup and deployment](docs/operations/deployment.md) covers OAuth, migrations, Vercel, and the worker.
- [Local testing](docs/operations/testing.md) covers unit, SQL, integration, and browser checks.
- [LinkedIn integration](docs/operations/integrations.md) covers account setup and publishing approval.
- [Editorial backup and restore](docs/operations/restore.md) covers backup scope and recovery.
