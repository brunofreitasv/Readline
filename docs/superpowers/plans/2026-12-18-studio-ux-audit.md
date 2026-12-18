# Studio por etapas — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Corrigir os 13 itens da auditoria para o autor saber qual texto está em edição, o que foi checado e o efeito de cada ação.

**Architecture:** O editor mantém um rascunho compartilhado entre três etapas. O servidor consolida revisão e publicação por versão, e o PostgreSQL valida a decisão sob bloqueio. A distribuição permanece assíncrona por evento e canal.

**Tech Stack:** Next.js App Router, React, TypeScript, Supabase/PostgreSQL, Zod, Vitest, PGlite e Playwright.

**Spec:** [Desenho aprovado em 927e3d2](../specs/2026-12-18-studio-ux-audit-design.md)

## Global Constraints

- Trabalhar na branch local codex/studio-ux-audit. Ler AGENTS.md, README.md e o guia aplicável em node_modules/next/dist/docs antes de alterar código.
- Node >=22.14 <23 ou >=24 <25, npm >=10 <12. Reutilizar dependências existentes.
- Português e inglês conforme instalação. Preservar idioma do conteúdo, rotas públicas, histórico e publicação do original. Validar 1440×900 e 390×844.
- Confirmar só riscos factuais. Nunca iniciar IA ou publicação por navegação. Nunca reenviar por simples leitura.
- Preservar primeira distribuição automática configurada. Atualização e republicação exigem aprovação da cópia exata por canal. America/Sao_Paulo em cartões e detalhes.
- Migrações aditivas após 0038. Preservar autorização do proprietário, privilégios do worker e idempotência. Sem credenciais, publicação real ou agendamento no X.

## Review Focus

1. Duas abas e resposta tardia não restauram permissão de publicar (T1, T4).
2. Repetição parcial conserva evidência e decisões da outra fase (T2).
3. Trecho repetido e edição fora da afirmação impedem validação indevida (T3).
4. Mudança de modo, aprovação antiga e recibo incerto nunca provocam envio surpresa (T5–T8).
5. Autosave lento, histórico do navegador e troca de etapa preservam texto e seleção (T1, T10).

---

## Mapa e ordem

| Entrega | Tarefas | Auditoria | Responsabilidade |
| --- | --- | --- | --- |
| 1 | T1–T5 | 3, 6–10 | articles mantém etapa, ai e jobs controlam tentativas, publishing decide e confirma |
| 2 | T6–T9 | 11–13 | distribution reconcilia recibos e valida cópias, observability filtra eventos |
| 3 | T10–T12 | 1–5 | articles controla salvamento e prévia, Studio agrega a lista |

Executar em ordem. T1 cria a navegação necessária às outras entregas. T4 fecha o contrato iniciado em T2–T3. T8 depende do validador de T7. Entregar cada bloco só depois de validar o conjunto. Os trechos de teste abaixo são asserções a incorporar nas fixtures indicadas, com imports e preparação locais. Em cada commit usar apenas os caminhos da tarefa. Para cada passo 5, em uma árvore limpa no começo da tarefa, conferir `git status --short`, adicionar cada arquivo listado com `git --literal-pathspecs add -- 'caminho'` e revisar `git diff --cached --check`. Excluir alterações alheias do commit.

**Testes de banco.** Em T2 criar tests/sql/studio-ux.mjs seguindo o bootstrap de tests/sql/leased-review-revision.mjs com todas as migrações, IDs aleatórios e encerramento no finally. Acrescentar `&& node tests/sql/studio-ux.mjs` ao test:sql em package.json. Manter os cenários históricos fixados em tests/sql/workflow.mjs. Expandir o novo arquivo nas tarefas seguintes.

**Teste de navegador.** Seguir tests/security/README.md para o build isolado antes de cada rodada. No PowerShell de teste definir `$env:READLINE_SECURITY_TEST='1'` e `$env:READLINE_EDITORIAL_ARTICLE='1'`. Usar o banco local da fixture e provedores simulados. Ausência de serviço ou erro de build não conta como falha de comportamento.

## Entrega 1 — Revisão e publicação

### Task 1: Etapas e uma única orientação · 3, 6

**Files:**
- Criar `src/features/articles/studio-steps.tsx`, `src/features/publishing/publish-gate.ts`
- Modificar `src/features/articles/editor.tsx`, `src/features/articles/editor-copy.ts`, `src/features/ai/review-panel.tsx`, `src/features/publishing/approval-panel.tsx`, `src/features/publishing/approval-copy.ts`, `src/app/studio-ui.css`
- Testar `tests/unit/article-editor-view.test.ts`, `tests/unit/article-publication-preview.test.ts`, `tests/security/editorial-studio.spec.ts`

**Interfaces:** EditorStep = 'write'|'review'|'publish'; publishGate(s: {conflict:boolean, dirty:boolean, active:boolean, pending:boolean, live:boolean}): 'conflict'|'save'|'wait'|'confirm'|'live'|'ready'

- [ ] **1. Escrever o teste “Etapas e uma única orientação”** com estas asserções nas respectivas suítes.

```ts
expect(publishGate({...ready,active:true,pending:true})).toBe('wait')
await expect(page.getByText('Aguarde ou cancele a revisão para publicar')).toHaveCount(1)
await expect(page.getByText('Você pode publicar mesmo assim')).toHaveCount(0)
await page.goBack()
await expect(body).toHaveValue(longDraft)
```

- [ ] **2. Confirmar a falha** — revisão ativa ainda permite mensagem permissiva ou falta navegação.

```powershell
npx vitest run tests/unit/article-editor-view.test.ts tests/unit/article-publication-preview.test.ts
npm run test:e2e -- editorial-studio.spec.ts
```

- [ ] **3. Implementar o contrato acima.** Ler ?step=write|review|publish com padrão write. Preservar query na criação do ID, usar pushState e popstate, aria-current, foco no título, rolagem e seleção por etapa. Cabeçalho fixo com título, versão em edição, versão pública e uma ação. Manter estado e acompanhamento fora da seção oculta. Conferir foco, botão desabilitado e ordem dos impedimentos conforme retorno acima. Em conflito preservar texto e oferecer comparação com a versão atual. Só ready libera publicação após leitura coerente. Permitir cancelar e aguardar recibo.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "separate studio steps and unify publication guidance"
```

### Task 2: Repetir uma fase · 7

**Files:**
- Criar `src/features/ai/review-attempts.ts`, `supabase/migrations/0039_review_attempts.sql`, `tests/sql/studio-ux.mjs`
- Modificar `src/features/ai/review.ts`, `src/features/ai/review-actions.ts`, `src/features/ai/review-panel.tsx`, `src/features/ai/review-copy.ts`, `src/features/ai/editorial-snapshot.ts`, `src/features/jobs/queue.ts`, `src/features/jobs/runner.ts`, `src/features/jobs/types.ts`, `src/features/publishing/service.ts`, `package.json`
- Testar `tests/unit/ai-review-worker.test.ts`, `tests/unit/editorial-snapshot.test.ts`, `tests/unit/article-review-actions.test.ts`, `tests/sql/studio-ux.mjs`

**Interfaces:** ReviewScope = 'full'|'editorial'|'factual'; retryPhaseAction(revisionId:string, phase:'editorial'|'factual', expectedGeneration:number):Promise<string> devolve jobId. PhaseRef = {jobId:string,status:ReviewPhaseStatus,generation:number}

- [ ] **1. Escrever o teste “Repetir uma fase”** com estas asserções nas respectivas suítes.

```ts
expect(after.editorial).toEqual(before.editorial)
expect(editorialProvider).not.toHaveBeenCalled()
assert.equal(staleCompletionAccepted,false)
assert.equal(queuedJobs.length,1)
```

- [ ] **2. Confirmar a falha** — a nova geração perde os achados editoriais.

```powershell
npx vitest run tests/unit/ai-review-worker.test.ts tests/unit/editorial-snapshot.test.ts tests/unit/article-review-actions.test.ts
node tests/sql/studio-ux.mjs
```

- [ ] **3. Implementar o contrato acima.** Criar a suíte SQL descrita no mapa e registrar o comando. Guardar escopo e origem de cada fase por revisão. Interpretar jobs antigos como full. Sob lock conferir geração, proprietário, head e ausência de job ativo. Worker executa só a fase pedida com lease, orçamento e cancelamento atuais. Persistir resultado e referência juntos. Carregar ambas as referências em loadReviewAction e getPublicationPreview e comparar ambas em coherentReviewSnapshot e editorialSnapshotKey. Manter alertas até substituição válida. Exibir duas linhas com fila, execução, conclusão, indisponibilidade, falha ou cancelamento e retry específico. Só indicar busca observada. Simular falha factual, retry duplo e conclusão atrasada.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "retain review results across phase retries"
```

### Task 3: Correções e continuidade · 8, 9

**Files:**
- Criar `src/features/ai/review-coverage.ts`, `supabase/migrations/0040_review_coverage.sql`
- Modificar `src/features/ai/review.ts`, `src/features/ai/review-actions.ts`, `src/features/ai/review-continuity.ts`, `src/features/ai/review-panel.tsx`, `src/features/ai/review-copy.ts`, `src/features/ai/editorial-snapshot.ts`, `src/features/ai/review-attempts.ts`, `src/features/jobs/runner.ts`, `src/features/jobs/queue.ts`, `src/features/articles/editor.tsx`, `src/features/articles/repository.ts`, `src/lib/markdown.ts`
- Testar `tests/unit/review.test.ts`, `tests/unit/article-review-actions.test.ts`, `tests/unit/ai-review-worker.test.ts`, `tests/sql/studio-ux.mjs`

**Interfaces:** visibleText(title:string, body:string):Promise<string>; recheckClaimAction(revisionId:string, findingId:string):Promise<string>. Ampliar ReviewScope de T2 com 'claim' e ligar a tentativa ao achado de origem.

- [ ] **1. Escrever o teste “Correções e continuidade”** com estas asserções nas respectivas suítes.

```ts
expect(next.body).toContain('O Git foi criado em 2005')
expect(previous.body).toContain('2015')
expect(ambiguous.canApply).toBe(false)
assert.equal(styleOnly.gap,true)
assert.equal(metadataOnly.gap,false)
assert.equal(singleClaimAfterCheck.gap,false)
assert.equal(otherEditAfterCheck.gap,true)
```

- [ ] **2. Confirmar a falha** — aplicar uma correção factual não cria versão ou apaga os alertas.

```powershell
npx vitest run tests/unit/review.test.ts tests/unit/article-review-actions.test.ts tests/unit/ai-review-worker.test.ts
node tests/sql/studio-ux.mjs
```

- [ ] **3. Implementar o contrato acima.** Reutilizar seleção e diff de applyReviewSuggestionsAction. Revalidar hash, origem, unicidade e não sobreposição no servidor. Oferecer copiar e edição manual se ambíguo. Persistir vínculo entre versões e substituição, abrir Revisar com “Revisão feita na v4”, antes/depois, fontes e histórico. Extrair texto visível pelo pipeline Markdown, preservar separação de blocos e incluir título. Comparar com última checagem no servidor, sem confiar no cliente. Ignorar slug, tags e formatação equivalente. Mudança visível após checagem abre lacuna, inclusive “bem bem” → “bem”. Rechecar só a afirmação vinculada. Fechar lacuna de edição apenas com resultado completo, contexto restante igual e sem falha geral. Manter alertas independentes e informar alcance limitado.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "preserve review provenance and recheck corrected claims"
```

### Task 4: Confirmações factuais · 6, 9

**Files:**
- Criar `src/features/publishing/requirements.ts`, `supabase/migrations/0041_publication_requirements.sql`
- Modificar `src/features/publishing/service.ts`, `src/features/publishing/actions.ts`, `src/features/publishing/approval-panel.tsx`, `src/features/publishing/approval-copy.ts`, `src/features/ai/editorial-snapshot.ts`, `src/features/ai/review-panel.tsx`
- Testar `tests/unit/article-publication-preview.test.ts`, `tests/unit/editorial-snapshot.test.ts`, `tests/sql/studio-ux.mjs`, `tests/security/editorial-studio.spec.ts`

**Interfaces:** PublicationRequirements = {ids:string[],gap:boolean,token:string}; acknowledgedGap:boolean e requirementsToken:string na ação de publicação, além dos IDs existentes. Alimentar pending de T1.

- [ ] **1. Escrever o teste “Confirmações factuais”** com estas asserções nas respectivas suítes.

```ts
expect(req.ids).toEqual([challengedId,mixedId,insufficientId].sort())
assert.deepEqual(noReview.ids,[])
assert.equal(noReview.gap,false)
assert.equal(failedWithoutFindings.gap,true)
assert.equal(staleApprovalAccepted,false)
```

- [ ] **2. Confirmar a falha** — estilo bloqueia ou falha sem achado passa sem ciência.

```powershell
npx vitest run tests/unit/article-publication-preview.test.ts tests/unit/editorial-snapshot.test.ts
node tests/sql/studio-ux.mjs
npm run test:e2e -- editorial-studio.spec.ts
```

- [ ] **3. Implementar o contrato acima.** Centralizar requisitos em função SQL usada na leitura e na publicação sob lock. Deduplicar riscos vigentes e herdados. Excluir editorial, supported e falha só editorial. Lacuna de T3 ou factual solicitada e falha, cancelada ou indisponível exige caixa separada mesmo sem IDs. Gravar ciência da lacuna sem marcar verificação. Conferir conjunto exato, fase, geração, versão, hash e lifecycleToken. Impedir bypass por assinatura antiga e preservar retry idempotente. Substituir every sobre todos os achados, limpar seleção ao mudar token. Testar duas abas, IDs duplicados e alertas herdados.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "enforce factual acknowledgements in UI and database"
```

### Task 5: Consequências antes de publicar · 10

**Files:**
- Criar `src/features/publishing/publication-effects.ts`, `supabase/migrations/0042_publication_effects.sql`
- Modificar `src/features/publishing/service.ts`, `src/features/publishing/actions.ts`, `src/features/publishing/approval-panel.tsx`, `src/features/publishing/approval-copy.ts`, `src/features/distribution/repository.ts`, `src/features/distribution/article-panel.tsx`, `tests/security/editorial-db.mjs`, `README.md`
- Testar `tests/unit/article-publication-preview.test.ts`, `tests/unit/buffer-studio-view.test.ts`, `tests/sql/studio-ux.mjs`, `tests/security/editorial-studio.spec.ts`

**Interfaces:** PublicationEffects = {token:string,channels:{channelId:string,name:string,effect:'draft'|'queue'|'approve'}[]}; incluir effects em PublicationPreview e enviar effects.token na confirmação.

- [ ] **1. Escrever o teste “Consequências antes de publicar”** com estas asserções nas respectivas suítes.

```ts
expect(first.channels[0].effect).toBe('draft')
expect(republished.channels[0].effect).toBe('approve')
assert.equal(eventsAfterDoubleClick.length,1)
assert.equal(changedModeAccepted,false)
await expect(page.getByText('Criar rascunho no Buffer, sem postar')).toBeVisible()
```

- [ ] **2. Confirmar a falha** — mudança de modo após prévia permite publicar com efeito divergente.

```powershell
npx vitest run tests/unit/article-publication-preview.test.ts tests/unit/buffer-studio-view.test.ts
node tests/sql/studio-ux.mjs
npm run test:e2e -- editorial-studio.spec.ts
```

- [ ] **3. Implementar o contrato acima.** Calcular efeitos a partir da seleção efetiva do outbox, conta, geração, modo de execução e histórico de retirada. Mostrar Blog e Distribuição antes do botão, “Somente blog” sem canais, fila explícita em live e aprovação por canal para toda atualização ou republicação. Revalidar modo no servidor e destinos na mesma transação do evento. Se divergirem, recarregar confirmação sem publicar. Após sucesso exibir link público e andamento independente. Simular falha de envio mantendo blog acessível. Adaptar fixture local e documentar nova jornada.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "confirm blog and per-channel effects before publishing"
```

## Entrega 2 — Distribuição e recuperação

### Task 6: Recibos e consulta por canal · 11

**Files:**
- Criar `src/features/distribution/receipt-view.ts`, `src/lib/studio-time.ts`, `supabase/migrations/0043_buffer_receipt_times.sql`
- Modificar `src/features/distribution/worker.ts`, `src/features/distribution/repository.ts`, `src/features/distribution/types.ts`, `src/features/distribution/actions.ts`, `src/features/distribution/article-panel.tsx`, `src/features/distribution/studio-copy.ts`
- Testar `tests/unit/buffer-worker.test.ts`, `tests/unit/buffer-repository.test.ts`, `tests/unit/buffer-actions.test.ts`, `tests/unit/buffer-studio-view.test.ts`, `tests/sql/studio-ux.mjs`

**Interfaces:** consultBufferAction(eventId:string,channelId:string):Promise<'updated'|'unavailable'|'limited'|'failed'>; formatStudioTime(iso:string,locale:'pt'|'en'):string. Acrescentar dueAt e sentAt como string|null em BufferDestinationReceipt e DistributionDestination.

- [ ] **1. Escrever o teste “Recibos e consulta por canal”** com estas asserções nas respectivas suítes.

```ts
expect(receipt.dueAt).toBe(post.dueAt)
expect(formatStudioTime('2026-12-19T01:05:00Z','pt')).toContain('22h05')
expect(afterFailure.checkedAt).toBe(before.checkedAt)
expect(createPost).not.toHaveBeenCalled()
assert.equal(otherChannelClaimed,false)
```

- [ ] **2. Confirmar a falha** — receiptFields perde horários e recarregar não consulta o provedor.

```powershell
npx vitest run tests/unit/buffer-worker.test.ts tests/unit/buffer-repository.test.ts tests/unit/buffer-actions.test.ts tests/unit/buffer-studio-view.test.ts
node tests/sql/studio-ux.mjs
```

- [ ] **3. Implementar o contrato acima.** Propagar dueAt e sentAt desde receiptFields por receiptArgs, RPCs de envio, reconciliação e leitura, esquemas e cartão. Exibir data e fuso de Brasília, previsto vs confirmado, sem inferir horários ausentes. Distinguir “Recarregar dados do Readline” de “Consultar Buffer”. A segunda ação exige mesma origem, proprietário, ID confirmado, conexão ativa e reserva atômica específica do destino, respeitando backoff e lease. Reutilizar getPost e validação do worker. Preservar último sucesso em erro. Sem ID orientar conferência manual. Para rascunho ou aprovação externa abrir item ou fila confiável, senão bufferDashboard e nome do canal. Em envio aguardar, em enviado oferecer safePostLink. Testar também disabled, retired, agendado e incerto.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "persist Buffer receipt times and reconcile one channel"
```

### Task 7: Validação compartilhada · 12

**Files:**
- Criar `src/features/distribution/copy-validation.ts`
- Modificar `src/features/distribution/preview.ts`, `src/features/distribution/studio-copy.ts`, `src/features/observability/events.ts`
- Testar `tests/unit/buffer-preview.test.ts`

**Interfaces:** CopyFields = {hook:string,summary:string,takeaway?:string}; validateCopy(fields:CopyFields, service:ChannelService, canonicalUrl:string, locale:'pt'|'en'):{text:string,units:number,limit:number,reason:PreviewValidationReason|null,local:boolean}

- [ ] **1. Escrever o teste “Validação compartilhada”** com estas asserções nas respectivas suítes.

```ts
expect(validate('Node.js e ASP.NET').reason).toBeNull()
expect(validate('https://example.org').reason).toBe('prohibited_copy')
expect(validate('Node.js.example.org').reason).not.toBeNull()
expect(atLimit.units).toBe(280)
expect(overLimit.reason).toBe('copy_too_long')
expect(loopback.local).toBe(true)
```

- [ ] **2. Confirmar a falha** — nomes técnicos são rejeitados como URLs.

```powershell
npx vitest run tests/unit/buffer-preview.test.ts
```

- [ ] **3. Implementar o contrato acima.** Extrair regras puras de preview.ts sem crypto ou módulos de servidor no cliente. Usar locale para rótulos do texto final. Normalizar NFKC e pontos para validação, excetuar apenas nomes técnicos isolados sem caminho ou protocolo. Preservar proibição de links extras e Markdown. Cobrir abertura de 10 e 11 palavras, emoji, separadores, URL de X com reserva de 23, localhost, 280/281, LinkedIn e Substack 1000/1001 e teto total de 1500 pontos. Manter hash no servidor. Exibir motivo por campo e alerta local. Nunca omitir fechamento manual para fazer caber.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "share channel copy validation and weighted counts"
```

### Task 8: Recuperação de prévia · 12

**Files:**
- Criar `src/features/distribution/preview-editor.tsx`, `supabase/migrations/0044_edit_buffer_preview.sql`
- Modificar `src/features/distribution/actions.ts`, `src/features/distribution/repository.ts`, `src/features/distribution/types.ts`, `src/features/distribution/article-panel.tsx`, `src/features/distribution/studio-copy.ts`, `src/features/distribution/preview.ts`, `src/features/distribution/worker.ts`, `docs/operations/integrations.md`
- Testar `tests/unit/buffer-actions.test.ts`, `tests/unit/buffer-worker.test.ts`, `tests/unit/buffer-studio-view.test.ts`, `tests/sql/studio-ux.mjs`

**Interfaces:** saveBufferPreviewAction(input:{eventId:string,channelId:string,expectedVersion:number,fields:CopyFields}):Promise<{previewHash:string,version:number}> usa validateCopy de T7. Ampliar approveBufferPreviewAction com version:number.

- [ ] **1. Escrever o teste “Recuperação de prévia”** com estas asserções nas respectivas suítes.

```ts
assert.equal(edited.approvedAt,null)
assert.equal(edited.requiresApproval,true)
assert.equal(oldApprovalAccepted,false)
assert.equal(armedEditAccepted,false)
expect(otherChannel).toEqual(originalOtherChannel)
expect(uncertain.canRetry).toBe(false)
```

- [ ] **2. Confirmar a falha** — salvar reutiliza aprovação anterior ou concorre com envio.

```powershell
npx vitest run tests/unit/buffer-actions.test.ts tests/unit/buffer-worker.test.ts tests/unit/buffer-studio-view.test.ts
node tests/sql/studio-ux.mjs
```

- [ ] **3. Implementar o contrato acima.** Persistir campos editáveis e motivo sanitizado por destino. Permitir edição apenas em espera de aprovação ou erro local pré-envio, inclusive formulário vazio e regeneração após saída inválida. Distinguir rejeição externa e orientar verificação sem reenviar. Mostrar contador, link bloqueado e texto final. Recalcular pela URL canônica do evento. Exigir mesma origem, bloquear linha, validar proprietário, versão, geração, modo, evento atual, ausência de lease ativo e armedAt. Incrementar versão mesmo se o texto voltar ao original. Recalcular hash, limpar aprovação e exigir nova aprovação vinculada à versão, inclusive na primeira recuperação manual. Invalidar conclusão atrasada de geração. Não tocar nos demais canais. Cobrir ação concorrente do worker, retirada e primeira cópia automática válida.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "allow safe edits before Buffer approval"
```

### Task 9: Diagnósticos contextualizados · 13

**Files:**
- Modificar `src/features/observability/diagnostic-timeline.tsx`, `src/features/observability/studio-copy.ts`, `src/features/distribution/article-panel.tsx`, `src/features/distribution/studio-copy.ts`, `src/features/articles/editor.tsx`, `src/app/studio/articles/[id]/page.tsx`, `src/features/publishing/approval-panel.tsx`
- Testar `tests/unit/studio-diagnostics.test.ts`, `tests/unit/studio-diagnostics-read.test.ts`, `tests/unit/buffer-studio-view.test.ts`, `tests/security/observability-studio.spec.ts`

**Interfaces:** ArticleDiagnostics({articleId,events}:{articleId:string,events:DistributionEvent[]}) recebe eventos de readArticleDistributionAction. Usar formatStudioTime de T6 e DiagnosticsInput.eventId existente.

- [ ] **1. Escrever o teste “Diagnósticos contextualizados”** com estas asserções nas respectivas suítes.

```ts
expect(firstQuery.eventId).toBe(current.eventId)
expect(afterSwitch.before).toBeUndefined()
expect(recovered.activeError).toBeNull()
await expect(diagnostics).toHaveCount(1)
await expect(diagnostics).not.toHaveAttribute('open','')
```

- [ ] **2. Confirmar a falha** — histórico de outra publicação aparece na consulta inicial.

```powershell
npx vitest run tests/unit/studio-diagnostics.test.ts tests/unit/studio-diagnostics-read.test.ts tests/unit/buffer-studio-view.test.ts
npm run test:e2e -- observability-studio.spec.ts
```

- [ ] **3. Implementar o contrato acima.** Compartilhar leitura de distribuição com o painel único recolhido. Selecionar event.current por padrão, sem consulta global quando ausente. Manter escopo editorial separado. Oferecer versões anteriores sob demanda. Ao trocar evento, limpar cursor e ignorar respostas atrasadas. Cartão apresenta falha ativa mais recente e ação, detalhes mostram ID, tentativa e data em Brasília. Após sucesso preservar falha apenas no histórico. Testar dois eventos, troca rápida e ausência de evento.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "scope distribution diagnostics to current publication"
```

## Entrega 3 — Escrita e navegação

### Task 10: Rascunho e versão · 1, 2

**Files:**
- Criar `supabase/migrations/0045_draft_saved_at.sql`
- Modificar `src/features/articles/editor.tsx`, `src/features/articles/editor-copy.ts`, `src/features/articles/actions.ts`, `src/features/articles/repository.ts`, `src/features/ai/review-panel.tsx`, `src/features/ai/review-copy.ts`, `src/app/studio/articles/[id]/page.tsx`
- Testar `tests/unit/article-editor-view.test.ts`, `tests/unit/article-original-save.test.ts`, `tests/security/working-article-draft.spec.ts`, `tests/sql/studio-ux.mjs`

**Interfaces:** saveWorkingArticleAction mantém parâmetros e devolve também savedAt:string|null do recibo persistido. Usar publishGate de T1 para mudanças locais ou draftToken pendente.

- [ ] **1. Escrever o teste “Rascunho e versão”** com estas asserções nas respectivas suítes.

```ts
await expect(status).toHaveText('Nenhuma alteração')
await expect(status).toHaveText('Salvando rascunho…')
await expect(status).toHaveText('Rascunho salvo às 18h44')
expect(versionsAfterAutosave).toBe(versionsBefore)
expect(reviewRequestsAfterSave).toBe(0)
```

- [ ] **2. Confirmar a falha** — editor vazio indica salvo ou botão promete revisão automática.

```powershell
npx vitest run tests/unit/article-editor-view.test.ts tests/unit/article-original-save.test.ts
node tests/sql/studio-ux.mjs
npm run test:e2e -- working-article-draft.spec.ts
```

- [ ] **3. Implementar o contrato acima.** Adicionar saved_at nullable em article_working_drafts e retornar savedAt na mesma transação de save_working_article. Ler saved_at na reabertura. Rascunhos legados sem hora mostram “Rascunho salvo”. Usar relógio controlado e atrasar resposta do primeiro salvamento. Separar estado inicial, sem título, alteração local, salvando, recibo atual, erro com retry e conflito. Ignorar recibo antigo para o indicador de texto mais recente, preservando token de concorrência. Restaurar timestamp na reabertura. Exibir versão pública separada. “Salvar versão” cria um marco uma vez. Em Revisar ou Publicar com mudanças pedir “Salvar versão e continuar”, permanecer na etapa sem disparar a próxima ação. Iniciar IA só com “Revisar com IA”. Testar perda de conexão, clique duplo e recarga.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "distinguish autosave from revision and review"
```

### Task 11: Escrita responsiva e prévia única · 3, 4

**Files:**
- Criar `src/features/articles/article-preview.tsx`
- Modificar `src/features/articles/editor.tsx`, `src/features/articles/editor-copy.ts`, `src/features/publishing/approval-panel.tsx`, `src/features/publishing/approval-copy.ts`, `src/app/studio-ui.css`
- Testar `tests/unit/article-editor-view.test.ts`, `tests/unit/article-publication-preview.test.ts`, `tests/security/editorial-studio.spec.ts`

**Interfaces:** ArticlePreview({body,source}:{body:string,source:string}) usa renderMarkdownAction(markdown:string) para o texto identificado em cada etapa.

- [ ] **1. Escrever o teste “Escrita responsiva e prévia única”** com estas asserções nas respectivas suítes.

```ts
await expect(preview.locator('strong')).toHaveText('Git')
await expect(primary).toBeInViewport()
await expect(page.getByRole('link',{name:'Revisar'})).toBeInViewport()
expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
expect(selectionAfter).toEqual(selectionBefore)
```

- [ ] **2. Confirmar a falha** — prévia final mostra Markdown ou o foco sai da área visível.

```powershell
npx vitest run tests/unit/article-editor-view.test.ts tests/unit/article-publication-preview.test.ts
npm run test:e2e -- editorial-studio.spec.ts
```

- [ ] **3. Implementar o contrato acima.** Em Escrever usar grade de duas colunas com prévia ocultável quando couber. Em 390×844 alternar Texto e Prévia, restaurar seleção e scroll. Em Publicar mostrar somente a versão confirmável pelo mesmo renderizador, nunca corpo bruto ou HTML antigo em erro. Slug e tags em Detalhes. Remoção em menu com confirmação e restrições preservadas. Verificar títulos longos, bloco de código largo, foco e teclado virtual, cabeçalho compacto, acesso direto e voltar em 1440×900 e 390×844, PT e EN, com teclado e toque.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "render one responsive preview and simplify writing controls"
```

### Task 12: Lista e validação final · 5

**Files:**
- Criar `src/features/articles/list-status.ts`, `supabase/migrations/0046_studio_article_states.sql`
- Modificar `src/app/studio/page.tsx`, `src/features/articles/studio-copy.ts`, `src/app/studio-ui.css`, `docs/operations/testing.md`
- Testar `tests/unit/studio-article-index-language.test.ts`, `tests/sql/studio-ux.mjs`, `tests/security/editorial-studio.spec.ts`

**Interfaces:** listStatus(s:{working:boolean,headId:string|null,liveId:string|null,activeReviewId:string|null}):{base:'draft'|'published'|'changed',reviewing:boolean}. activeReviewId identifica a revisão do conteúdo em análise.

- [ ] **1. Escrever o teste “Lista e validação final”** com estas asserções nas respectivas suítes.

```ts
expect(listStatus({working:true,headId:'v4',liveId:'v4',activeReviewId:'v4'})).toEqual({base:'changed',reviewing:false})
expect(listStatus({working:false,headId:'v5',liveId:'v4',activeReviewId:'v5'})).toEqual({base:'changed',reviewing:true})
assert.equal(otherOwnerRows.length,0)
```

- [ ] **2. Confirmar a falha** — rascunho e publicado continuam indistinguíveis.

```powershell
npx vitest run tests/unit/studio-article-index-language.test.ts
node tests/sql/studio-ux.mjs
npm run test:e2e -- editorial-studio.spec.ts
```

- [ ] **3. Implementar o contrato acima.** Obter em uma consulta do proprietário título preferencial do rascunho, data, existência de trabalho divergente, head do idioma original, publicação ativa e versão em fila ou execução. Preservar ordenação e excluir removidos. Sem publicação ativa usar Rascunho, inclusive após retirada. Com correspondência usar Publicado, senão Alterações não publicadas. Em revisão só se head não nulo e atual, mantendo base secundária. Não depender de cor. Registrar jornada completa PT/EN e resultados dos testes em ambiente isolado.

- [ ] **4. Repetir os comandos do passo 2** e executar `npm run typecheck`. Esperado: saída 0 em todos, sem casos novos ignorados.

- [ ] **5. Registrar a tarefa.**

```powershell
git commit -m "show actionable Studio article states"
```

## Aceite por entrega

- [ ] Após T5, T9 e T12 executar `npm test`, `npm run test:sql`, `npm run lint`, `npm run typecheck` e `npm run build` em sequência fora do ambiente da fixture. Exigir saída 0 e registrar qualquer bloqueio separadamente.
- [ ] No ambiente isolado executar `npm run test:e2e -- editorial-studio.spec.ts working-article-draft.spec.ts observability-studio.spec.ts` sem outro build simultâneo. Usar as quatro combinações de idioma e viewport, repetir com toque e teclado. Confirmar que “bem bem” vira “bem”, 2015 vira 2005, a revisão parcial preserva a outra fase e há só um evento de primeira publicação.
- [ ] Após T9 confirmar que a edição invalida aprovação e que falhas, consulta manual, retirada e republicação não duplicam envios. Após T12 confirmar que a lista acompanha cada transição e que recarregar não perde rascunho nem troca a versão pública.
- [ ] Com Supabase local e credenciais de teste configuradas, executar `npm run test:integration`. Registrar indisponibilidade como pendência. Validar Gemini/Tavily reais e recebimento de um único rascunho no Buffer somente em instância autorizada, seguindo docs/operations/testing.md. Sem agendamento no X. Resultados simulados não comprovam entrega real.
