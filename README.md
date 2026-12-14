# Readline

**Independent publishing for technical ideas.**

Readline gives engineers a home for the work worth writing about. Publish essays on software engineering and AI, share the projects behind them, and reach readers in English and Portuguese from one private editorial studio.

## The reading experience

- **A publication readers can follow.** Lead with a featured essay, help readers find the rest through a searchable archive, and offer an RSS feed in each language.
- **A home for your work.** Give projects a dedicated index and share your background through an About page and a bilingual résumé.
- **Built for long-form writing.** Give code samples, tables, and technical explanations room to breathe in light and dark themes.

## The editorial studio

- **Take a draft from idea to publication.** Write in Markdown in Portuguese or English, review claims against external sources, prepare the translation when ready, review both versions, and explicitly approve each revision you want readers to see. To change a translation’s URL deliberately, switch to that language in the editor and choose **Alterar endereço da tradução**. The change stays in the draft until you review the exact pair and publish that edition.
- **Take published work further.** Adapt an article for LinkedIn or export it for Substack. LinkedIn posting requires explicit approval. Substack publishing happens on Substack after export.
- **Manage your publication in one place.** Write your homepage tagline, profile, and résumé in either language. Prepare the translation on demand, review both versions, and publish them together. You can publish changes to the publication name or links separately when the bilingual copy is unchanged.

Choose an original language per item. **Preparar publicação** is when Gemini
can generate a private draft; saving, reloading, or preparing an unchanged
current pair does not trigger another translation. Review the exact two
versions before publishing. The résumé publishes both together; the profile
and site identity publish independently. If translation fails or the monthly
budget is exhausted, edit the other language manually or retry when available.
Gemini usage is metered; the app budget is not a provider billing cap.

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
- [Bilingual authoring release evidence](docs/security/bilingual-authoring-validation.md) separates passing local checks from outstanding release gates.
- [Editorial backup and restore](docs/operations/restore.md) covers backup scope and recovery.
