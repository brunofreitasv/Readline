# Testes locais

Use dados fictícios e um banco de teste separado. Não use chaves, artigos ou contas sociais de produção.

## Verificação rápida

Na raiz do repositório, após `npm ci`:

| Comando | O que valida | Serviços necessários |
| --- | --- | --- |
| `npm run lint` / `npm run typecheck` | ESLint e tipos TypeScript | Nenhum |
| `npm test` | Unidades: Markdown, IA, tradução, exportação e lógica do LinkedIn | Nenhum; não chama provedores reais |
| `npm run test:sql` | Migrações, autorização, publicação PT/EN, fila e distribuição em PostgreSQL embutido (PGlite) | Nenhum; sem Docker |
| `npm run build` | Compilação de produção do Next.js | Não substitui um smoke test com Supabase |
| `npm run test:integration` | Fluxos e permissões contra Supabase local | Docker, Supabase CLI e duas contas locais |
| `npm run test:e2e` | Smoke test do blog público no Chromium | Playwright e Supabase local configurado para o Next.js |

Se `npm ci` falhar com erro de acesso ao cache, tente `npm ci --cache .npm-cache`. Não altere o lockfile para contornar um erro de cache.

## Integração com Supabase local

1. Inicie um stack **descartável** e aplique as migrações conforme a [configuração local](deployment.md#1-rodar-localmente). Se não for usar OAuth, desabilite Google na configuração local, sem commit. Mantenha o worker parado e use um banco sem jobs pendentes ou em execução.
2. Em **Authentication → Users** do Studio local, crie dois usuários de teste com e-mail e senha, ambos confirmados. Use o SQL de [provisionamento](deployment.md#3-configurar-login-google-e-proprietário) para gravar **só o UUID do primeiro** em `public.owners`. O segundo deve ficar sem permissão de proprietário.
3. A suíte lê essas variáveis **do processo**, não de `.env.local`: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `TEST_OWNER_USER_ID`, `TEST_OWNER_ACCESS_TOKEN` e `TEST_OTHER_ACCESS_TOKEN`. Os tokens são os `access_token` das sessões dos dois usuários, não as chaves do projeto. Exporte as seis variáveis e rode `npm run test:integration`, ou use a alternativa abaixo para obter os tokens sem copiá-los.

### Executar sem copiar tokens manualmente

Crie um arquivo local `.env.integration` (ignorado pelo Git):

```dotenv
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=<chave-publica-local>
SUPABASE_SERVICE_ROLE_KEY=<chave-administrativa-local>
TEST_OWNER_EMAIL=owner@example.test
TEST_OWNER_PASSWORD=<senha-local>
TEST_OTHER_EMAIL=other@example.test
TEST_OTHER_PASSWORD=<senha-local>
```

Salve o trecho abaixo em `.env.integration-runner.mjs` (também ignorado pelo Git). Ele recusa URLs que não sejam a API do stack local, faz login com as duas contas e repassa os tokens só para o processo do Vitest:

```js
import { spawnSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
if (!['http://127.0.0.1:54321', 'http://localhost:54321'].includes(url.origin)
    || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
  throw new Error('Use a URL da API do stack local descartável.');
}

async function session(email, password) {
  const client = createClient(url.origin, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }) },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) throw new Error('Confira as credenciais e a confirmação da conta local.');
  return data.session;
}

const owner = await session(process.env.TEST_OWNER_EMAIL, process.env.TEST_OWNER_PASSWORD);
const other = await session(process.env.TEST_OTHER_EMAIL, process.env.TEST_OTHER_PASSWORD);
if (owner.user.id === other.user.id) throw new Error('Use duas contas de teste distintas.');
const env = { ...process.env };
delete env.TEST_OWNER_PASSWORD;
delete env.TEST_OTHER_PASSWORD;
const result = spawnSync(process.execPath, [
  'node_modules/vitest/vitest.mjs', 'run', 'tests/integration', '--no-file-parallelism',
], { stdio: 'inherit', env: {
  ...env,
  TEST_OWNER_USER_ID: owner.user.id,
  TEST_OWNER_ACCESS_TOKEN: owner.access_token,
  TEST_OTHER_ACCESS_TOKEN: other.access_token,
} });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
```

Rode `node --env-file=.env.integration .env.integration-runner.mjs`. Se precisar repetir a suíte depois de uma interrupção e a fila não estiver limpa, recrie **apenas o stack descartável**, reaplique as migrações e reprovisione as contas. Não rode com um worker consumindo a fila.

## Smoke test no navegador

Com Supabase local iniciado e `.env.local` configurado, pare qualquer servidor Next.js anterior que esteja apontando para outro ambiente e rode:

```sh
npx playwright install chromium
npm run test:e2e
```

Em Linux, se faltarem bibliotecas do sistema, consulte os [passos de instalação do Playwright](https://playwright.dev/docs/browsers#install-system-dependencies). A configuração inicia ou reutiliza um servidor local na porta 3000. O teste abre `/pt`, verifica a navegação e confere a ausência do slug de verificação na rota, no RSS e no sitemap. Ele **não** cria um rascunho real nem testa o estúdio autenticado; faça o roteiro seguinte para validar o fluxo completo.

## Roteiro manual

1. Em janela anônima, abra `/pt`, `/en`, `/pt/rss.xml` e `/sitemap.xml`; confirme que `/studio` não fica acessível sem login.
2. Entre com a conta proprietária e salve um rascunho com slug único. Em uma janela anônima, confirme que a URL retorna 404 e que o texto não aparece na listagem, no RSS ou no sitemap. Se tiver uma segunda conta Google provisionada sem registro em `owners`, confirme também que ela não entra no estúdio.
3. Com Gemini e Tavily de teste configurados, solicite uma revisão; processe a fila e confira as referências quando a análise fizer buscas. Gere tradução, reabra a página e confira que o progresso ou resultado ficou salvo. Gere a adaptação para cada canal depois de publicar a versão de origem.
4. Aprove e publique o artigo de teste. Confirme anonimamente o título e conteúdo publicados, a navegação de idiomas depois de publicar as duas versões e a presença nos feeds correspondentes. Salve uma nova revisão sem aprová-la e confira que a versão pública anterior permanece. Retire a publicação e confira novamente a URL e a ausência nas listagens.
5. Baixe a versão de Substack e confirme o arquivo, sem publicar. Se testar OAuth do LinkedIn em staging, conecte uma conta autorizada e confira o estado no estúdio. Não confirme um envio real como parte desse smoke test.

### Acionar o worker localmente

O Cron do repositório exige uma URL HTTPS; no localhost faça um POST manual após enfileirar um trabalho no estúdio. Carregue o mesmo `WORKER_SECRET` do servidor no seu shell, sem gravar o valor no histórico. Exemplo POSIX:

```sh
curl --fail-with-body -sS -X POST http://localhost:3000/api/internal/worker \
  -H "Authorization: Bearer ${WORKER_SECRET}"
```

No PowerShell, use `Invoke-RestMethod -Method Post -Uri http://localhost:3000/api/internal/worker -Headers @{Authorization = "Bearer $env:WORKER_SECRET"}`. Sem o cabeçalho válido, a rota deve retornar 401. Cada POST autenticado executa no máximo uma etapa elegível: `processed: true` indica trabalho executado, não necessariamente sucesso final. A revisão pode precisar de vários POSTs; confira o estado apresentado no estúdio. Não execute durante a suíte de integração.
