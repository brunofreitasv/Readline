# Readline Nielsen Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Corrigir os 14 achados da auditoria com uma leitura consistente entre Revisar e Publicar, sem refazer o Studio.

**Architecture:** Manter o painel já compartilhado como dono do estado de leitura e extrair uma projeção pura de versão, rodada e prévia. Manter as mutações, validações do servidor e as filas atuais; alterações de formulário, confirmação e layout ficam nos componentes donos da interação. Métricas é uma entrega isolada.

**Tech Stack:** Next.js, React, TypeScript, CSS do Studio, Vitest, Playwright e fixture local com PGlite.

**Spec:** `docs/superpowers/specs/2026-12-20-nielsen-studio-remediation-design.md`.

## Restrições globais

- Sem novo layout geral, ajustes de prompt, mudanças no significado de checagem factual, alterações de banco ou na política de envio.
- O servidor mantém a palavra final sobre revisão ativa, versão, contradições e aprovação por canal. Nunca equiparar aceite no Buffer a publicação externa.
- Não misturar os commits de arquivamento ou dos dois olhares com commits de correção de UX. Usar uma base local que contenha ambos; confirmar a situação do remoto antes de propor integração. Nenhum push, migração, deploy ou uso real de Buffer, Gemini ou Tavily nesta fase.
- PT/EN, teclado, foco, status acessíveis e padrões visuais do Studio. Assegurar 1440 × 900 e 390 × 844. Escopo dos testes usa dados sintéticos.
- Testar antes de alterar: escrever a asserção, observar a falha esperada, implementar, rodar novamente e commitar por entrega verificável. Falha preexistente não vira sucesso por aumentar timeout ou trocar teclado por clique.

## Mapa de arquivos e tarefas

| Tarefa | Achados | Donos principais | Dependência |
|---|---|---|---|
| 1. Projeção de versão e rodada | 01 | `src/features/ai/editorial-journey.ts` (novo), `review-panel.tsx`, `review-copy.ts` | nenhuma |
| 2. Bloqueio e prévia | 02, 03 | `review-panel.tsx`, `src/features/publishing/approval-panel.tsx`, `approval-copy.ts`, `src/features/articles/article-preview.tsx`, `studio-steps.tsx` | 1 |
| 3. Revisar: ações e fontes | 06, 12 | `review-panel.tsx`, `review-copy.ts`, `review-source-hints.ts`, `src/app/studio-ui.css` | 1; integrar após 2 |
| 4. Publicar: efeitos e retirada | 04, 10 | `approval-panel.tsx`, `approval-copy.ts`, padrão de diálogo de `src/features/articles/editor.tsx` | 2 |
| 5. Distribuir: cópia e recuperação | 07, 08, 09 | `src/features/distribution/{preview-editor,article-panel}.tsx`, `studio-copy.ts`, `src/features/observability/diagnostic-timeline.tsx` | nenhuma; integra com 4 |
| 6. Cabeçalho, foco e arquivamento | 05, 11, 14 | `src/features/articles/{editor,removal-panel}.tsx`, `editor-copy.ts`, `src/app/studio-ui.css` | 2; integra com 4 |
| 7. Métricas no celular | 13 | `src/features/observability/operational-metrics.tsx`, `src/app/studio/metrics/metrics.css` | independente |
| 8. Validação integrada | 01–14 | `tests/security/editorial-studio.spec.ts`, `tests/security/studio-remove-article.spec.ts` | 1–7 |

Arquivos não prefixados da coluna de donos ficam no mesmo diretório do caminho explícito que os precede naquela linha. Arquivos de produção novos limitam-se ao que as tarefas indicam.

## Review Focus

- Uma etapa completa da mesma versão não pertence necessariamente à mesma rodada; identificar por `jobId` e intenção da rodada, não só por revisão. T1.
- A prévia antiga pode chegar depois da troca de versão; não exibir nem habilitar publicar. T2.
- Um usuário pode ficar fora do viewport, ou perder uma ação focada quando o cabeçalho compacta; manter o foco visível sem rolar ao topo. T3/T6.
- A cópia social pode mudar em outra aba durante a edição; não sobrescrever nem perder o texto temporário do autor. T5.
- Retirar, arquivar e excluir têm consequências distintas quando o Buffer está incerto; o diálogo não pode prometer cancelamento confirmado. T4/T6.

### T1 — Projetar o estado em um lugar

**Interface:** `deriveEditorialJourney(input: JourneyInput): EditorialJourney` em `src/features/ai/editorial-journey.ts`. A entrada contém a chave da revisão `{id, hash}`, a leitura de revisão identificada pela mesma chave, tentativa ativa ou intenção local ainda não confirmada e origens por fase. As origens usam `{revisionId, jobId}`; usar `PhaseRef` de `review-attempts.ts` para estado e geração. A saída expõe `reviewActive` e ambas as fases com estado, origem e classificação `current | previous | none`; a intenção local pode indicar “a seguir” enquanto não há job factual. Não clonar o estado de jobs em cada tela. Não criar RPC.

- [ ] Em `tests/unit/editorial-journey.test.ts`, escrever `separates_current_attempt_and_previous_same_revision`, `shows_factual_next_only_when_requested`, `keeps_editorial_result_when_only_facts_repeat` e `ignores_snapshot_for_another_revision_key`. Conferir origem do resultado mesmo se tiver zero achados; quando revisão e rodada não forem identificáveis, não chamar de atual.
- [ ] Rodar `npx vitest run tests/unit/editorial-journey.test.ts`; observar vermelho antes da projeção.
- [ ] Implementar a função e consumir em `review-panel.tsx`. Usar a última intenção confirmada, os jobs/recibos disponíveis e as referências de fase; reiniciar a intenção local após cancelamento, falha, troca de revisão ou chegada do job correspondente. Reaproveitar a seção de resultados anteriores. Atualizar PT/EN em `review-copy.ts`.
- [ ] Reexecutar o teste e cobrir no navegador a segunda rodada com resultado factual anterior. Commit: `Explain current and previous editorial review status`.

### T2 — Tornar o bloqueio acionável e a prévia vinculada à versão

**Interfaces:** consumir `EditorialJourney.reviewActive`. Em `article-preview.tsx`, adicionar props opcionais `mode?: 'writing' | 'publication'`, `previewKey?: string` e `onRenderState?: (state: {key: string; status: 'loading' | 'ready' | 'error'}) => void`; o modo padrão de Escrever conserva a resposta atual enquanto digita. Em Publicar usar `id + hash` como chave de conteúdo e recusar resultado de chave antiga, inclusive se chegar após mudança de aba ou revisão.

- [ ] Em `tests/security/editorial-studio.spec.ts`, adicionar casos de revisão ativa, prévia atrasada e falha: bloquear publicar, focar status de Revisar ao acionar “Acompanhar revisão”, mostrar “Carregando a prévia da versão N”, nunca exibir corpo antigo como atual; nova tentativa bem-sucedida habilita somente quando os demais bloqueios permitem. Controlar atraso pelo fixture/worker de teste, não com sleeps.
- [ ] Executar os cenários filtrados e observar a ausência do atalho ou a prévia ausente incorreta.
- [ ] Em `review-panel.tsx`, mover o aviso para antes da prévia; usar a navegação de etapa existente e foco sem rolar ao topo sem necessidade. Não esperar uma leitura demorada de publicação para atualizar o status de revisão. Só formar snapshot publicável com `coherentReviewSnapshot` e chave de revisão correspondente. Não reaproveitar a leitura confirmada de outra chave no botão de publicação.
- [ ] Em `article-preview.tsx` e `approval-panel.tsx`, reportar estado renderizado para a chave publicada — inclusive Markdown vazio legítimo —, esconder conteúdo velho só no modo Publicar, oferecer retry sem nova chamada de revisão e manter `publishGate` e verificações de servidor. Se a sincronização posterior à publicação falhar, preservar a confirmação pública já recebida com seu link e avisar sobre a sincronização separadamente.
- [ ] Verificar também teclado, Escrever e o read-guard no teste `tests/unit/article-publication-preview.test.ts`. Commit: `Gate publication on matching preview and expose review recovery`.

### T3 — Aproximar as ações editoriais e explicar as fontes

- [ ] Em `tests/security/editorial-studio.spec.ts`, marcar sugestão via teclado após a tela estar habilitada e comprovar que botão e contagem estão na região editorial; repetir com diff automático e desfazer. Verificar em PT/EN exemplos e contador 0–3, ajuda acessível e erro associado à linha/campo; os campos existentes não podem perder valores ao alternar opções.
- [ ] Rodar os testes filtrados e registrar o resultado da seleção por teclado antes de alterar. Se a falha intermitente não reproduzir, preservar o teste e registrar a limitação.
- [ ] Mover seleção, preview e diff para a seção editorial em `review-panel.tsx`. Reusar `review-source-hints.ts` para validar e contar entradas coerentemente com a ação do servidor; exemplos de termo público e URL HTTPS sem parâmetros; aviso de dados privados acessível antes do envio. Se a validação não consegue localizar a linha, acusar no campo em vez de inventar qual linha falhou.
- [ ] Reexecutar com viewport desktop/celular e `npx vitest run tests/unit/review-source-hints.test.ts`. Commit: `Keep editorial diff and source guidance next to their controls`.

### T4 — Nomear os efeitos e usar confirmação consistente

- [ ] Em `tests/security/editorial-studio.spec.ts`, verificar os rótulos diferentes para primeira publicação e atualização, com e sem canal; “Retirar do blog” abre diálogo do Studio, Esc cancela e devolve foco, só confirmar dispara a retirada. Confirmar que o recibo social permanece e que nada vai para o Buffer só por publicar no blog.
- [ ] Rodar e ver falhar; alterar `approval-copy.ts` e `approval-panel.tsx` para rotular “Publicar no blog” / “Atualizar no blog” e explicar a preparação de prévia ao lado dos canais. Trocar `window.confirm` pelo padrão `<dialog>` do arquivamento, declarar o efeito em todas as edições públicas do artigo e que o Buffer não é afetado. Não trocar a ação de servidor.
- [ ] Reexecutar os cenários, substituindo a antiga espera de diálogo nativo pelo diálogo real do Studio. Commit: `Separate blog and social consequences in publishing controls`.

### T5 — Validar a cópia, preservar edição e unificar recuperação

**Interfaces:** `BufferPreviewEditor` notifica o cartão com prop opcional `onEditingChange?: (editing: boolean) => void`; no cartão, inibir nova geração se qualquer editor do evento estiver aberto. Identificar a cópia temporária por `eventId + channelId + previewVersion`. Manter em memória durante edição e refetch; ao mudar a versão, oferecer copiar/descartar o texto local e exigir reabrir antes de salvar uma cópia atualizada. Sem persistir cópia no servidor antes de Salvar ou enviar sem Aprovar; sem armazenamento persistente no navegador.

- [ ] Em `tests/unit/buffer-preview.test.ts`, verificar regra adotada pelo validador compartilhado de palavras, sem divergência com caracteres por canal. No E2E, testar erro ao lado de Abertura com 11 palavras mesmo com contador total abaixo do limite, Cancelar em edição limpa x suja, atualização concorrente sem sobrescrever, nova geração desabilitada durante a edição, save e aprovação como ações distintas.
- [ ] Rodar cenários; ver as falhas de localização da regra, descarte ou regeneração durante a edição antes de alterar.
- [ ] Em `preview-editor.tsx`, renderizar contador e descrição/erro ligado ao campo; manter texto acessível se a versão ficar obsoleta. Em `article-panel.tsx`, oferecer uma ação de recuperação pertinente ao estado; em resultado incerto, orientar conferência no Buffer antes de repetir. Em `diagnostic-timeline.tsx`, publicar uma atualização para o painel de publicação/distribuição, sem duplicar o botão de recuperação do canal nem apagar eventos válidos se uma leitura falhar.
- [ ] Reexecutar os testes e cobrir o caminho erro → correção manual → “Aguardando sua aprovação” → “Pronto para enviar ao Buffer”, sem post externo. Commit: `Make social preview edits recoverable and diagnostics actionable`.

### T6 — Compactar o cabeçalho e explicar o arquivamento

- [ ] No E2E, em 390 px, verificar título completo antes de rolar, etapa visível após rolar, controle focado não encoberto e sem volteio ao topo durante interação. Verificar que Publicar não promove Voltar a escrever a ação primária. Em `tests/security/studio-remove-article.spec.ts`, cobrir o aviso de tentativa no Buffer e mostrar confirmado/pendente conforme a resposta existente.
- [ ] Rodar os testes e verificar as diferenças esperadas. Em `editor.tsx` e `src/app/studio-ui.css`, separar título/ações da faixa fixada, reaproveitar as etapas e a medida de altura usada na proteção de foco. Manter Voltar como ação secundária ou navegação de etapa. Em `editor-copy.ts` e `removal-panel.tsx`, ajustar textos do efeito imediato no blog, da tentativa no Buffer e do retorno a rascunho, sem alterar a operação.
- [ ] Reexecutar os cenários e comparar 390/1440 px. Commit: `Reduce mobile editor chrome and clarify archive outcomes`.

### T7 — Tornar Métricas legível em largura estreita

- [ ] Criar `tests/security/studio-operational-metrics.spec.ts`: em 390 px, linha de etapa, falhas e tempo visíveis sem rolagem horizontal para informações primárias; dados adicionais disponíveis por teclado. Em 1440 px, tabela e filtros preservados. Rodar e ver a degradação em 390 px.
- [ ] Em `operational-metrics.tsx` e `metrics.css`, renderizar cartões a partir dos mesmos dados já usados pela tabela, com detalhes expansíveis se necessário; mostrar só uma estrutura semântica por breakpoint. Preservar snapshot, período e leitura dos estados vazios. Não mexer nos agregados.
- [ ] Reexecutar o novo teste e `npx vitest run tests/unit/studio-metrics-interface-language.test.ts`. Commit: `Keep operational metrics readable on narrow screens`.

### T8 — Validar fluxo integrado e fechar o checklist

- [ ] Rodar `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run test:sql` e `npm run eval -- --smoke`; resultado esperado: zero falhas, mantendo explícito que smoke não mede qualidade do Gemini.
- [ ] Rodar Playwright com fixture isolado: `READLINE_SECURITY_TEST=1 READLINE_EDITORIAL_ARTICLE=1 READLINE_TEST_SOURCE_FORM=1 npm run test:e2e -- tests/security/editorial-studio.spec.ts tests/security/studio-remove-article.spec.ts tests/security/studio-operational-metrics.spec.ts`. Usar `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` apenas se o Chromium do host exigir. Verificar teclado, Esc, foco, ausência de scroll horizontal global e fluxo do blog até a aprovação com Buffer simulado.
- [ ] Registrar os 14 IDs com passa/falha/não executado, evidência e eventuais regressões. Informar explicitamente se o problema de teclado anterior reproduziu, em que estado e se foi corrigido. Não chamar de concluído se houver falha impeditiva; nenhum envio real, migração ou deploy.

## Evidência de verificação integrada

Ambiente local com dados e provedores simulados. Os testes de navegador constroem a aplicação em modo de produção. A verificação SQL usa Postgres embutido; não executa migrações hospedadas. O smoke dos evals reproduz respostas salvas, não compara qualidade ou custo real do Gemini.

| Achado | Evidência |
| --- | --- |
| 01 | `editorial-journey.test.ts`: rodada anterior na mesma versão, nova checagem sem apagar editorial e rejeição de snapshot obsoleto; `editorial-draft.spec.ts`: resultado após recarga. |
| 02 | `editorial-studio.spec.ts` (fluxo integrado): Publicar bloqueado, atalho leva foco ao andamento, cancelamento esperado. |
| 03 | `editorial-studio.spec.ts`: renderizador em espera, erro e nova tentativa; aprovação só com a prévia da versão exata. |
| 04 | Fluxo integrado: publicar e atualizar no blog, prévia por canal e aprovação social separada. |
| 05 | Teste responsivo de Escrita: cabeçalho compacto, seleção e foco visível; teste de clique parcialmente visível sem salto para o topo. |
| 06 | `editorial-draft.spec.ts`: diff e desfazer granular; fluxo integrado: seleção por Espaço, prévia e aplicação do lote sem salto de página. |
| 07 | Fluxo integrado: excesso de palavras sinalizado no campo de abertura, separado do limite do canal. |
| 08 | Fluxo integrado: cancelar edição limpa/suja, concorrência em outra aba e recuperação sem sobrescrever. |
| 09 | `editorial-studio.spec.ts` e `observability-studio.spec.ts`: diagnóstico por área, histórico expansível e ações de recuperação próximas do canal. |
| 10 | Fluxo integrado: retirada confirmada em modal, Esc e devolução de foco, sem prometer retirada externa. |
| 11 | `studio-remove-article.spec.ts`: aviso sobre Buffer, arquivar, filtrar, restaurar e confirmar exclusão; `article-lifecycle.mjs`: estados e pré-condições de cancelamento/exclusão. |
| 12 | Formulário factual em 390 e 1440 px: rótulo, exemplos, privacidade e validação por linha. |
| 13 | `studio-operational-metrics.spec.ts`: cartões e detalhes acessíveis em 390 px, tabela e filtros no desktop. |
| 14 | Teste da prévia exata: retorno disponível pelas etapas, sem competir com a ação primária. |

A regressão de teclado foi reproduzida quando a leitura em segundo plano desabilitava o seletor após o foco. A seleção local agora permanece disponível durante leitura passiva, sem liberar ações de gravação enquanto houver bloqueio.
