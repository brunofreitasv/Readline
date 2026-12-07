# Readline

Readline é um blog técnico bilíngue e um estúdio editorial privado. Escreva em Markdown, revise afirmações com IA e fontes externas, traduza e aprove revisões antes de publicar.

- **Blog público:** `/pt` e `/en`, com RSS e páginas de artigos. Só revisões publicadas aparecem no blog.
- **Estúdio:** `/studio`, com login via Google. Edite o perfil e os links em `/studio/settings`; use a tag `projeto` ou `project` em artigos publicados para destacá-los no portfólio.
- **Distribuição:** depois de publicar no blog, prepare versões para LinkedIn e Substack. Envio ao LinkedIn requer conexão e aprovação; no Substack, a publicação é manual após a exportação.
- **Métricas privadas:** `/studio/metrics` acompanha custos estimados, orçamento, tokens, buscas e atividade editorial.

## Começar localmente

Requisitos: Node.js **22.14+ na linha 22 ou 24.x**, npm **10 ou 11** e, para rodar a aplicação com banco local, Docker e Supabase CLI.

```sh
git clone https://github.com/brunofreitasv/Readline.git
cd Readline
npm ci
cp .env.example .env.local
```

No PowerShell, use `Copy-Item .env.example .env.local`. Antes de `npm run dev`, siga o [guia de configuração local](docs/operations/deployment.md#1-rodar-localmente) para iniciar o Supabase, aplicar as migrações e preencher as chaves. O blog abre em `http://localhost:3000/pt`; para acessar o estúdio, configure OAuth e provisione o proprietário.

## Testar e implantar

- **Verificação rápida, sem Docker ou chaves externas:** `npm run lint`, `npm run typecheck`, `npm test` e `npm run test:sql`.
- [Testes locais](docs/operations/testing.md): integração, Playwright e roteiro manual de publicação.
- [Configuração e implantação na Vercel](docs/operations/deployment.md): variáveis, OAuth, migrações, Preview/Production e worker.
- [LinkedIn](docs/operations/integrations.md) · [Backup e recuperação](docs/operations/restore.md).
