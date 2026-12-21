# Article Archiving and Permanent Deletion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Retirar um artigo do blog sem perder o histórico, ou excluí-lo de vez somente após resolver seus envios pendentes.

**Architecture:** Uma transação fecha publicação e envio, registra o estado do artigo e conserva os recibos de distribuição. O worker reconcilia os itens vinculados no Buffer fora da transação; uma segunda transação só finaliza o hard delete quando não há pendências nem envios sem desfecho conhecido.

**Tech Stack:** Next.js, TypeScript, Supabase/Postgres, Buffer GraphQL, testes SQL/unitários e Playwright.

**Spec:** `docs/superpowers/specs/2026-12-20-article-archive-delete-design.md`.

## Global Constraints

Owner-only. Migração aditiva. Nenhum envio real durante testes. Nunca chamar Buffer dentro de transação. Nunca considerar token inválido, timeout ou ID ausente como cancelamento confirmado. A cola entre worker e banco deve funcionar em mais de uma instância.

## Review Focus

1. Um envio começou antes de arquivar e retorna um ID depois (T2).
2. Timeout ao apagar, seguido de retry sem certeza do resultado (T2).
3. URL legada ou RSS ainda servidos por cache após retirar do ar (T1/T4).
4. Pedido duplicado, em duas abas, nunca reativa artigo ou duplica efeitos (T1/T4).
5. Canal reconectado com outra conta e resposta de item não encontrado: não inferir cancelamento (T2).

Em cada tarefa: escrever o teste que falha, confirmar a falha pela causa esperada, implementar, rodar de novo e fazer commit somente dos arquivos da tarefa.

## T1. Retirada local e estado persistente

**Arquivos:** nova migração `supabase/migrations/0052_article_lifecycle.sql` (renumerar se a base avançar), `src/features/articles/repository.ts`, `src/features/publishing/actions.ts`, `src/features/blog/queries.ts`; novo `tests/sql/article-lifecycle.mjs`, incorporado a `test:sql`.

- [ ] Testar: dono arquiva artigo publicado em uma transação; visitante não consegue escrever; duas solicitações para o mesmo artigo não duplicam limpeza; soft delete legado permanece oculto; restaurar não recria publicação.
- [ ] Implementar RPCs `request_article_removal(article_id uuid, intent text)` (`archive|delete`, retorna `archived|deletion_pending`) e `restore_archived_article(article_id uuid)` (retorna `draft`). Usar trava por artigo compatível com publicação e armar distribuição; reutilizar a lógica de retirada validada, sem exigir chamada manual prévia. Arquivar/solicitar exclusão e registrar trabalho de limpeza na mesma transação. Publicação, aprovação de prévia, armamento e jobs atrasados precisam respeitar o novo estado. Bloquear restauração enquanto a limpeza estiver aberta; nunca baixar `delete` para `archive` em retry concorrente.
- [ ] Garantir ausência em URL PT/EN, redirecionamento legado, home, listagem, feed e sitemap via leitura pública/retirada já existente. Invalidar caminhos afetados com o mesmo mecanismo de publicação, incluindo RSS e sitemap se cacheáveis. Testar artigo visível antes da ação para evitar falso positivo.
- [ ] Rodar `npm run test:sql` e os testes públicos afetados.

## T2. Limpeza externa com recibos verificáveis

**Arquivos:** `src/features/distribution/buffer-client.ts`, `src/features/distribution/repository.ts`, novo `src/features/distribution/removal-worker.ts`, `src/app/api/internal/worker/route.ts`; unit tests em `tests/unit/buffer-client.test.ts` e novo `tests/unit/buffer-removal-worker.test.ts`.

- [ ] Testar com cliente falso: rascunho, aguardando aprovação e agendado são cancelados; enviado não recebe delete e sinaliza ação manual; sending espera; recibo tardio é incluído; timeout/429/credencial inválida mantêm pendência; troca de conta não permite assumir ausência; não toca em post de outro artigo.
- [ ] Adicionar `BufferClient.deletePost(postId: string): Promise<void>` com a mutação oficial e validação da resposta. Usar `getPost` por ID e escopo da mesma conta. Considerar ausência só com leitura inequívoca e escopo verificado; nunca usar uma resposta de acesso negado como confirmação. Se um item sumir após delete incerto, sem prova do desfecho, mostrar pendência para verificação.
- [ ] Implementar `runArticleRemovalCleanup(): Promise<{ processed: boolean }>` com lote limitado, claim/lease por trabalho e retries com backoff. Conferir o escopo e o estado atual antes de cancelar; reconciliar todas as publicações. Bloquear novos envios, mas preservar gravação de recibos de envios já armados. Não limpar como cancelado um envio armado ou incerto sem desfecho; reconciliar até verificar o ID/status, ou sinalizar verificação manual. O turno do worker continua processando outras filas se esta falhar.
- [ ] Registrar resultados por canal: `pending|cancelled|manual_network_removal|needs_verification`; usar diagnósticos estruturados sem payload e sem segredos. Permitir retry sem repetir remoções já confirmadas.
- [ ] Rodar `npx vitest run tests/unit/buffer-client.test.ts tests/unit/buffer-removal-worker.test.ts`.

## T3. Exclusão final protegida

**Arquivos:** extensão da migração T1 antes do primeiro deploy (ou nova migração se T1 já estiver aplicada), `src/features/distribution/removal-worker.ts`, `tests/sql/article-lifecycle.mjs`.

- [ ] Testar: sem Buffer ou com cancelamentos confirmados, apaga artigo, rascunhos, versões e dados associados; com pendência segura, timeout ou envio incerto, nada é apagado; publicação antiga enviada é registrada como ação manual. Outro artigo não é afetado.
- [ ] Implementar `finalize_article_deletion(article_id uuid)` restrita ao worker, com trava por artigo e nova avaliação das pendências na mesma transação que executa o DELETE. Inventariar FKs, revisões, mídias exclusivas, jobs, aprovações, diagnósticos e snapshots antes de definir cascatas; não apagar mídia compartilhada nem reverter registros agregados de consumo. Estados de limpeza/entrega devem ser resolvidos antes de apagar seus recibos.
- [ ] Preservar apenas confirmação operacional mínima e temporária, sem texto, título, slug ou conteúdo editorial, para informar no Studio a exclusão e os canais que exigem ação manual. Não manter uma cópia restaurável sob o rótulo de exclusão definitiva.
- [ ] Rodar `npm run test:sql`.

## T4. Fluxo do Studio e teste ponta a ponta

**Arquivos:** `src/app/studio/page.tsx`, `src/app/studio/articles/[id]/page.tsx`, `src/features/articles/actions.ts`, `src/features/articles/editor.tsx`, `src/features/articles/editor-copy.ts`, `src/features/articles/list-status.ts`, `tests/e2e/bilingual-article.spec.ts`, `docs/operations/integrations.md`.

- [ ] Testar: **Arquivar artigo**, filtro **Arquivados**, **Restaurar como rascunho**, **Excluir definitivamente** com modal e foco inicial em Cancelar. Validar teclado, mobile, cancelamento sem efeito e clique duplicado; a UI diferencia artigo fora do ar, exclusão pendente e exclusão concluída.
- [ ] Implementar ações autenticadas e textos PT/EN no padrão visual do Studio. Mostrar estado por canal e botão de tentar novamente quando houver falha recuperável. O modal informa perda definitiva de texto/histórico e que publicações já feitas na rede não são apagadas pelo Buffer; mostrar ação manual sem inventar link.
- [ ] Validar ponta a ponta em base descartável com Buffer simulado: publicar → arquivar → URL direta/RSS/sitemap sem artigo → restaurar privado; publicar → agendar → excluir → observar cancelamento antes da exclusão. Simular envio em curso para garantir que o artigo sai do ar imediatamente, mas seus dados não somem cedo demais.
- [ ] Rodar `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:sql` e a suíte relevante de Playwright com as fixtures locais. Documentar diferenças entre arquivar, retirar do blog, excluir e limpar a rede manualmente. Não aplicar migração nem acionar canais de produção.
