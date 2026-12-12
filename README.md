# Caderno técnico

Blog público em português e inglês, com estúdio privado para escrever em Markdown, revisar ideias com fontes externas, traduzir e aprovar publicações.

- Site público: `/pt` e `/en`, com páginas de Blog, Projetos, Sobre e Currículo.
- Estúdio: `/studio`.
- Currículo: edite o rascunho em `/studio/resume`, confira a prévia nos dois idiomas e confirme a revisão do inglês antes de publicar. A publicação e a retirada afetam PT e EN juntos; descartar o rascunho preserva a versão pública.
- Métricas privadas: `/studio/metrics`, com custos, orçamento, tokens, buscas e atividade editorial.
- Portfólio: edite o perfil e os links profissionais em `/studio/settings`. Use a tag `projeto` em PT ou `project` em EN para destacar um artigo publicado na seção de projetos.
- Depois de publicar no blog, abra **Preparar LinkedIn e Substack** para gerar as versões dos canais.

Use Node.js 22 ou 24. Instale com `npm ci`, preencha `.env.local` a partir de `.env.example` e rode `npm run dev`. O app precisa das migrações e de um proprietário no Supabase. [Configuração e implantação](docs/operations/deployment.md)

`npm test` executa testes unitários. `npm run test:sql` verifica migrações e regras de publicação em PostgreSQL embutido, sem Docker. `npm run test:integration` exige Supabase local e credenciais de teste. `npm run test:e2e` usa Playwright. [Backup e recuperação](docs/operations/restore.md)
