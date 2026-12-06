# Configuração e implantação

Readline usa Next.js na Vercel e Supabase para banco, autenticação e fila. Comece com o blog e o estúdio; configure Gemini, Tavily e LinkedIn só quando quiser testar essas funções.

## 1. Rodar localmente

1. Instale [Docker e a Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started). Use Node.js 22.14+ na linha 22 ou 24.x e npm 10 ou 11. Na raiz do repositório, rode `npm ci` e copie [`.env.example`](../../.env.example) para `.env.local`.
2. O [`supabase/config.toml`](../../supabase/config.toml) habilita Google no Auth local e lê `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` e `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET`. Para testar o estúdio, configure essas duas variáveis no ambiente da Supabase CLI **antes** de iniciar o Supabase (não só em `.env.local` do Next.js). Para testar apenas o blog público e as suítes sem OAuth, pode desabilitar `[auth.external.google]` com `enabled = false` numa alteração local desse arquivo. Não faça commit dessa alteração.
3. Com Docker rodando, execute:
   ```sh
   supabase start
   supabase migration up --local
   supabase status
   ```
   A API normalmente fica em `http://127.0.0.1:54321`; o Studio do Supabase, em `http://localhost:54323`. Use os valores do **seu** `supabase status` para URL e chaves. Identifique a chave pública (anon ou publishable) e a chave administrativa (service_role ou secret compatível com o cliente Supabase).
4. Em `.env.local`, preencha as duas variáveis públicas de Supabase e `SITE_URL=http://localhost:3000`. Para o worker e funções administrativas, preencha também `SUPABASE_SERVICE_ROLE_KEY`. Veja a tabela abaixo.
5. Rode `npm run dev` e abra `http://localhost:3000/pt`. Para usar `/studio`, complete a configuração de Auth abaixo. Se alterar chaves ou cadastro OAuth, reinicie o serviço que lê as variáveis.

Para recriar **apenas** o banco local descartável e reaplicar as migrações, rode `supabase db reset --local`. Isso apaga dados e usuários locais; reprovisione as contas de teste depois. Não use em um projeto remoto.

## 2. Configurar as variáveis

| Variáveis | Onde obter ou como preencher |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | URL do projeto e chave pública nessa mesma instância. Local: `supabase status`. Hospedado: configurações do projeto Supabase. São as únicas variáveis da tabela que devem ter prefixo `NEXT_PUBLIC_`. |
| `SUPABASE_SERVICE_ROLE_KEY` | Chave administrativa da mesma instância. Apenas no servidor. Necessária para o worker e acesso administrativo. Nunca coloque em código do navegador, issues ou logs. |
| `SITE_URL` | Origem do app, sem caminho: `http://localhost:3000` local; `https://<dominio>` hospedado. Usada em OAuth, URLs canônicas e links do conteúdo distribuído. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Chave do [Google AI Studio](https://ai.google.dev/gemini-api/docs/api-key) e um [modelo Gemini Flash](https://ai.google.dev/gemini-api/docs/models) habilitado na conta, em formato aceito pelo código, como `gemini-2.5-flash` **se disponível**. Não são as credenciais de login Google. |
| `TAVILY_API_KEY` | Chave do [Tavily](https://docs.tavily.com/documentation/api-reference/endpoint/search); exigida para a revisão com busca. Tradução e adaptação usam Gemini, não Tavily. |
| `AI_MONTHLY_BUDGET_MICROUSD`, `AI_INPUT_MICROUSD_PER_MILLION`, `AI_OUTPUT_MICROUSD_PER_MILLION`, `AI_SEARCH_MICROUSD_PER_REQUEST` | Inteiros em milionésimos de dólar; por exemplo, US$ 0,01 = `10000`. O orçamento mensal deve ser maior que zero. Use preços reais por milhão de tokens ou por busca, conforme indicado. Use zero para um custo unitário apenas quando ele for realmente coberto. É uma estimativa do app, não um limite de cobrança do provedor. |
| `WORKER_SECRET` | Segredo aleatório, privado, com pelo menos 32 caracteres. Em ambiente hospedado, grave o mesmo valor no Vault do Supabase. Use um valor diferente em cada ambiente. |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `LINKEDIN_TOKEN_KEY`, `LINKEDIN_API_VERSION` | Opcionais. Veja [configuração do LinkedIn](integrations.md), incluindo escopos, callback, geração de chave e versão ativa da API. |

Gere o segredo do worker localmente, por exemplo:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Guarde segredos em `.env.local`, nos ambientes correspondentes da Vercel ou no Vault, conforme o caso. Não envie os valores por chat e não faça commit de arquivos de ambiente.

## 3. Configurar login Google e proprietário

Há **dois callbacks diferentes**. O Google redireciona para o **Supabase**; o Supabase redireciona para o **Next.js**.

| Ambiente | URI autorizada no Google Cloud | URL autorizada em Supabase Auth |
| --- | --- | --- |
| Local | `http://127.0.0.1:54321/auth/v1/callback` (confirme a origem da API que o cliente usa) | `http://localhost:3000/auth/callback` |
| Hospedado | Copie o callback exibido pelo provedor Google no painel Supabase (normalmente `https://<project-ref>.supabase.co/auth/v1/callback`) | `https://<dominio>/auth/callback` |

1. No Google Cloud, crie um cliente OAuth do tipo **Web application**. Se a tela de consentimento estiver em modo de teste, adicione a conta Google do proprietário como testadora. Siga o [guia de OAuth do Supabase](https://supabase.com/docs/guides/auth/social-login/auth-google).
2. No Supabase hospedado, habilite Google em **Authentication → Providers**, cole as credenciais do cliente Google e configure **URL Configuration**: Site URL igual a `SITE_URL` e callback exato na lista de redirects. No Supabase local, use o [arquivo de configuração](../../supabase/config.toml) e as variáveis do passo 1.
3. Mantenha o cadastro aberto desativado. Provisione a conta do proprietário em **Authentication → Users** com o mesmo e-mail do Google e confirme a identidade. No SQL Editor da instância correta, insira **somente** o UUID de Auth dessa conta:
   ```sql
   insert into public.owners (user_id)
   values ('UUID_VERIFICADO')
   on conflict (user_id) do nothing;
   ```
4. Use `/login` com o mesmo host de `SITE_URL` (localmente, `localhost`, não `127.0.0.1`). Confirme que o proprietário chega a `/studio` e que um visitante anônimo não acessa o estúdio.

## 4. Importar na Vercel e fazer deploy

1. Crie um projeto Supabase de **staging** e outro para **Production**. Em cada um, aplique as migrações da pasta `supabase/migrations/` antes do primeiro uso. No terminal, confira a referência do projeto em cada execução:
   ```sh
   supabase login
   supabase link --project-ref <REFERENCIA_DO_PROJETO>
   supabase db push --linked --dry-run
   supabase db push --linked
   ```
   Rode primeiro contra staging. Em produção existente, revise o plano e faça [backup](restore.md) antes de aplicar mudanças.
2. Em [Vercel](https://vercel.com/docs/builds), use **Add New → Project** e importe o repositório GitHub. Selecione **Next.js**, mantenha a raiz do repositório como Root Directory e use uma versão Node.js compatível com `package.json` (por exemplo, 24.x se disponível em [Node.js Versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)). Não precisa criar `vercel.json` para este fluxo.
3. Configure as [variáveis por ambiente](https://vercel.com/docs/environment-variables) nas configurações do projeto. Aponte **Preview** para Supabase e credenciais de staging e **Production** para os seus recursos de produção. Use uma URL HTTPS estável para staging se for testar OAuth e o worker; URLs que mudam a cada commit exigiriam alinhar callbacks e `SITE_URL` novamente. Não copie segredos de produção para Preview. Mudanças nas variáveis exigem novo deploy.
4. Faça um push para um branch de teste e abra o Preview. A integração da Vercel normalmente dispara Preview para branches que não são o de produção; o branch de produção (por exemplo, `main`) dispara o deploy de Production. Valide staging antes de fazer merge, incluindo o [roteiro de teste](testing.md#roteiro-manual).
5. No domínio definitivo, confira que `SITE_URL`, callbacks OAuth e links públicos usam a mesma origem. Se adicionar um domínio depois, atualize as configurações e faça redeploy.

## 5. Configurar o worker hospedado

O Supabase dispara o worker por HTTP; não é necessário Vercel Cron. Configure no [Vault](https://supabase.com/docs/guides/database/vault) da **mesma** instância:

- `blog_worker_url`: URL HTTPS exata, como `https://<dominio>/api/internal/worker` (sem barra extra ou query).
- `blog_worker_secret`: o mesmo valor da variável `WORKER_SECRET` no deployment.

Execute [`scripts/configure-worker.sql`](../../scripts/configure-worker.sql) no SQL Editor. Ele ativa as extensões necessárias e agenda `blog-ia-worker` a cada minuto; só chama o app quando há trabalho elegível. Confira o agendamento no [Supabase Cron](https://supabase.com/docs/guides/cron) e garanta que a rota é alcançável **pelo Supabase**: uma tela de proteção da Vercel pode barrar o POST mesmo com o Bearer correto. Não desproteja um preview que contém dados privados; use um ambiente de teste apropriado.

A função declara `maxDuration = 60`; confira os [limites do plano Vercel](https://vercel.com/docs/functions/limitations). Se os trabalhos pararem na fila, compare o domínio, o projeto Supabase e os dois segredos, confira Cron e logs da função e verifique se o projeto Supabase está ativo. Para rodar o worker local sem Cron, consulte o [roteiro manual](testing.md#roteiro-manual).
