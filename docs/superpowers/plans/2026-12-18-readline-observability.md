# Plano de implementação: observabilidade do Readline

> **Para execução com agentes:** usar superpowers:subagent-driven-development ou superpowers:executing-plans, tarefa por tarefa. Fazer RED → GREEN antes de cada commit. Não publicar nem migrar produção.

**Objetivo:** correlacionar cada execução do worker com o estágio, resultado e motivo apresentados no Studio.

**Arquitetura:** eventos tipados e sanitizados compartilhados entre logs JSON no servidor e diagnósticos restritos ao dono no Supabase. Manter o resultado de negócio separado da telemetria. Studio lê eventos paginados e métricas agregadas no banco, sem expor detalhe operacional em rotas públicas.

**Stack:** Next.js/Node, TypeScript, Supabase/Postgres, Vitest, PGlite e Playwright. Sem nova dependência ou SaaS.
**Desenho:** `docs/superpowers/specs/2026-12-18-readline-observability-design.md`.

## Restrições

- Partir do draft PR #8 (`codex/editorial-n8n`), preservando migrations já publicadas. Próxima migration após 0035 se ainda livre.
- Diagnóstico de 30 dias; UTC nos eventos, locale do Studio para exibição. IDs opacos em logs; não registrar prompts, dados do artigo, headers, credenciais, URLs ou erros brutos. Não alterar a resposta HTTP do worker.
- Preservar fila, lease, políticas de aprovação, travas contra envio duplicado e regras de envio. Um evento de sucesso só existe depois da confirmação da respectiva etapa.
- Em erros de telemetria, o negócio segue e o log emite apenas um código sanitizado. Nenhum teste posta de verdade, usa credenciais reais ou executa migration no Supabase hosted.

## 1. Contrato e logs estruturados

**Arquivos:** criar `src/features/observability/events.ts`, `logger.ts` e `tests/unit/observability.test.ts`; integrar `src/app/api/internal/worker/route.ts`.

- [ ] RED: um mesmo ciclo produz um ID local de execução gerado no servidor; a resposta antiga continua idêntica. Ao receber erro com segredo-sentinela e corpos arbitrários, o JSON não contém nenhum deles. Um ciclo ocioso não gera log em nível info por padrão.
- [ ] Implementar `emitEvent(event: DiagnosticEvent): void`. Contrato mínimo: `runId`, `diagnosticId`, `workflow` (review/publication/distribution/worker), `stage`, `outcome` (ok/failed/retry/blocked), `code`, `durationMs` opcional, tentativa, horário do próximo retry e status HTTP numérico opcional. Gerar os IDs localmente; enums de etapa/motivo; incluir IDs internos de job/revisão/evento só quando necessários e validados. Usar serialização por allowlist em runtime; nunca espalhar objetos de erro.
- [ ] Rodar `npm test -- tests/unit/observability.test.ts tests/unit/worker-fairness.test.ts` antes/depois e comitar a base.

## 2. Persistência e decisão antes do Buffer

**Arquivos:** nova migration `supabase/migrations/0036_operational_observability.sql` (se disponível); `src/features/distribution/{repository,worker,outbox}.ts`; testes de Buffer e harness `tests/sql/workflow.mjs`.

- [ ] RED: forçar estado de saúde anterior ao lease, lease vencido, prévia alterada, aprovação ausente e canal inválido. Cada recusa tem código estável; nenhuma chama createPost. Depois de expirar o lease, `ATTEMPTS_EXHAUSTED` não apaga o último motivo específico. Uma segunda execução concorrente nunca duplica envio.
- [ ] Criar eventos imutáveis com timestamp do banco, owner derivado da entidade e índices por dono/data e por entidade/data. Escrita restrita ao worker; leitura por função autenticada que deriva o dono da sessão, com limite máximo por página. Testar usuário diferente, anônimo e inserção direta. Expirar em lotes pequenos com limpeza no worker e leitura limitada aos últimos 30 dias. Não aceitar texto livre.
- [ ] Fazer a RPC de armação retornar resultado tipado (permitido com destino, ou recusado com código), calculado sob o mesmo lock/transação e usando os mesmos predicados. Manter concessões atuais e compatibilidade durante rollout com RPC nova versionada. Preservar ordem e segurança dos gates; não tentar envio em recusa. Correlacionar com evento durável por tentativa; registrar falha de escrita de diagnóstico separadamente, sem reverter a decisão original. Não deduzir causa por comparação de relógio posterior.
- [ ] Rodar `npm run test:sql` e `npm test -- tests/unit/buffer-worker.test.ts tests/unit/buffer-worker-sql.test.ts tests/unit/buffer-outbox.test.ts` antes/depois; comitar.

## 3. Revisão, publicação e distribuição de ponta a ponta

**Arquivos:** `src/features/jobs/runner.ts`, `src/features/distribution/{preview,worker,outbox,health,buffer-client}.ts`, ação de publicação chamada pelo editor, módulo de integração Gemini/Tavily usado pelo runner; testes `ai-review-worker.test.ts`, `ai-review-providers.test.ts`, `buffer-preview.test.ts`, `buffer-worker.test.ts` e `article-review-actions.test.ts`.

- [ ] RED: forçar revisão indisponível, quota/429, resposta inválida, falha na busca, falha ao carregar revisão, à consultar fatos anteriores e a persistir resultado. Separar rejeição, timeout com resultado desconhecido e aceitação confirmada pelo Buffer. Testar que falha de telemetria não altera resultado, consumo de tentativa ou política de retry.
- [ ] Instrumentar fronteiras: revisão (carregar revisão, reservar/conciliar orçamento, Gemini, Tavily, fatos anteriores, persistir), publicação (validar/release/enfileirar), distribuição (prévia, health, decisão pré-envio, chamada Buffer, reconciliação). Registrar duração monotônica, etapa, resultado e código allowlisted; para integrações, só HTTP/categoria seguros, nunca mensagem retornada. Capturar código factual no ponto em que falha; manter código legado para comportamento/UI antigos. Não contar aceitação de rascunho como publicação.
- [ ] Rodar os testes focalizados via `npm test -- <arquivos>` antes/depois; comitar.

## 4. Studio e métricas

**Arquivos:** `src/app/studio/articles/[id]/page.tsx`, `src/features/distribution/article-panel.tsx`, `src/app/studio/metrics/page.tsx`; novos componentes e consulta em `src/features/observability/`; traduções no padrão atual; testes unitários e E2E.

- [ ] RED: status atual e histórico dobrável mostram evento contíguo à revisão/canal corretos, código legível, tentativas e horário real ou ausência de retry. Testar PT/EN, vazio, erro de carregamento, dois donos e paginação. Sem “US$ 0,00” quando o custo não foi medido.
- [ ] Entregar histórico paginado (20 por página), exibindo no artigo e no painel de distribuição os eventos pertinentes. ID copiável, código interno discreto e texto localizado. Eventos novos apenas; falhas antigas continuam com mensagem anterior.
- [ ] Agregar no servidor: backlog e idade atual mais antiga por fila; eventos de falha e retry por etapa, taxa de falhas terminais = falhas terminais ÷ (sucessos + falhas terminais) por etapa, sem contar retry como terminal; p50/p95 de latência com tamanho da amostra; uso/custo estimado pelo medidor já existente. Separar contagem de prévia, rascunho, agendamento e publicação confirmada. Janelas 24h/7d/30d, sem duplicar tentativas ou usar a tabela de contas como histórico.
- [ ] Rodar testes unitários focalizados e E2E com provedores simulados; comitar.

## 5. Regressão e entrega

- [ ] Rodar `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:sql`, `npm run test:integration`, `npm run test:e2e` e `npm run build` no ambiente isolado; registrar quais rodaram e resultados. Cobrir migration limpa e upgrade a partir de 0035 em base de teste.
- [ ] Executar com artigo dummy e Buffer de teste sem publicação: produzir um erro editorial e outro pré-envio. Confirmar no Studio e nos logs os mesmos IDs e motivos; confirmar que o mock recebeu zero chamadas de criação quando bloqueado. Testar também o caminho aceito como rascunho.
- [ ] Documentar como filtrar um ID no terminal/Vercel e como interpretar atraso da fila, ausência de dados e estado de rascunho. Entregar evidência sem segredos e informar o que não foi validado com APIs reais. Nada de merge, deploy ou apply em produção.

**Revisão final:** conferir ausência de vazamento, isolamento entre donos, dois workers concorrentes, indisponibilidade da telemetria e mudança de dia/fuso em métricas. Garantir que a migração melhora o diagnóstico futuro sem reabrir os jobs que já esgotaram tentativas.
