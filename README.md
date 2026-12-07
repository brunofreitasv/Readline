# Readline

Readline is a bilingual technical blog and a private editorial studio. Write in Markdown, review claims with AI and external sources, translate articles, and approve individual revisions before publishing.

- **Public blog:** `/pt` and `/en`, with RSS feeds and article pages. Only published revisions appear on the blog.
- **Studio:** `/studio`, with Google sign-in. Edit your public profile and links at `/studio/settings`. Tag a published article `projeto` or `project` to feature it in your portfolio.
- **Distribution:** After publishing on the blog, prepare versions for LinkedIn and Substack. Posting to LinkedIn requires a connected account and explicit approval. Publish to Substack manually after exporting.
- **Private metrics:** `/studio/metrics` tracks estimated costs, budget, tokens, searches, and editorial activity.

## Run locally

Use Node.js **22.14 or later in the 22.x series, or 24.x**, and npm **10 or 11**. To run the app against a local database, also install Docker and the Supabase CLI.

```sh
git clone https://github.com/brunofreitasv/Readline.git
cd Readline
npm ci
cp .env.example .env.local
```

In PowerShell, use `Copy-Item .env.example .env.local`. Before running `npm run dev`, follow the [local setup guide](docs/operations/deployment.md#1-run-locally) to start Supabase, apply migrations, and configure keys. Open `http://localhost:3000/pt` for the blog. To access the studio, set up OAuth and provision the owner account.

## Test and deploy

- **Quick checks without Docker or external keys:** `npm run lint`, `npm run typecheck`, `npm test`, and `npm run test:sql`.
- [Local testing](docs/operations/testing.md): integration tests, Playwright, and a manual publishing checklist.
- [Setup and Vercel deployment](docs/operations/deployment.md): environment variables, OAuth, migrations, Preview and Production, and the worker.
- [LinkedIn integration](docs/operations/integrations.md) · [Backup and restore](docs/operations/restore.md).
