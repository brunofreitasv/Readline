# Single-call Editorial Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Encontrar defeitos editoriais independentes na primeira rodada com uma chamada e medir se o resultado melhora frente ao prompt atual.

**Architecture:** Manter GeminiProvider e contrato JSON; variar apenas o texto da instrução na comparação. Usar o mesmo filtro determinístico e mecanismo de avaliação em produção e nos dois braços do comparativo.

**Tech Stack:** TypeScript, Gemini, Vitest, CLI editorial existente.

**Spec:** `docs/superpowers/specs/2026-12-20-editorial-two-pass-design.md`.

## Restrições

Um request Gemini por rodada editorial. Limite de dez achados e cap de tokens preservados. Sem alterar factual, schema de banco ou Buffer. Não subir frontend para rodar evals. Tratar dados do artigo como não confiáveis. Sem dados privados nos fixtures. Red–green–commit em cada tarefa.

## Review Focus

1. Artigo com problemas em seções distantes: quatro rótulos só contam com quatro achados independentes (T1).
2. Âncora curta diferente mas correta: comparação aceita trecho que sobrepõe a região e categoria esperadas; um achado genérico não pode marcar vários (T1).
3. Texto limpo, números e código entre sugestões inválidas: sem reescrita e sem alteração protegida (T1/T2).
4. Sobreposição e duplicata: não bloquear edições não relacionadas; nunca combinar texto em silêncio (T2).
5. Quatro defeitos válidos, mas uma mudança indevida: não passar apenas por cobertura máxima (T1/T3).

### T1. Contrato de eval e casos rotulados

Arquivos: `evals/schema.ts`, `evals/grade.ts`, `evals/report.ts`, `evals/cli.ts`, `tests/unit/editorial-evals*.test.ts`, `evals/cases/suggestion-two-looks-pt.json`, `evals/cases/suggestion-two-looks-en.json`; reutilizar o controle limpo existente e adicionar controle EN se necessário.

- [ ] Introduzir verificação `editorial-coverage` com regiões de texto únicas e categorias aceitas por alvo; emparelhar achados com alvos de forma um-a-um, permitindo âncoras menores adequadas e barrando uma âncora que cobre vários alvos. Manter tipos antigos e o PASS/FAIL atual.
- [ ] Testar 4/4 PASS, 1/4 FAIL, 4/4 com alteração fora das regiões FAIL, duplicata não aumenta cobertura e variante de redação útil é aceita. `preserve` protege texto explícito; rubrica humana para voz e significado, quando necessária. Expor métricas `expected`, `detected`, `unexpected` sem incluir texto nos relatórios.
- [ ] Rodar `npm run eval -- --smoke` e cada fixture novo no replay; confirmar falha do controle negativo com apenas um defeito detectado.

### T2. Proteção das edições

Arquivos: `src/features/ai/review.ts`, `src/features/ai/gemini.ts`, testes existentes de revisão e aplicação; inspecionar também o caminho de aplicação automática no Studio.

- [ ] Cobrir rejeição de código inline/blocos, destinos de links e edições sobrepostas; manter uma edição válida do mesmo lote. Detectar sintaxe Markdown e limites com parser existente quando possível; não usar regex ampla que quebre pontuação em texto normal. Manter a aplicação final estrita, incluindo verificação do rascunho esperado.
- [ ] Verificar que resultados são materializados no mesmo diff e continuam reversíveis; sem nova chamada para validar. Não tocar no caminho factual.
- [ ] Rodar a suíte de revisão/edições e o smoke local.

### T3. Prompt e comparação

Arquivos: `src/features/ai/gemini.ts`, `evals/stages.ts`, `evals/cli.ts`, `evals/README.md`, testes de transporte/eval. Adicionar `--editorial-prompt baseline|two-looks` no CLI; padrão candidato. O parâmetro experimental só seleciona a instrução editorial, não o modelo, parser ou ferramentas.

- [ ] Testar com transporte gravador que o candidato faz uma chamada, orienta as duas leituras e mantém schema, proteção de instruções no artigo, limite e idioma. Congelar o prompt atual como baseline de comparação.
- [ ] Validar fingerprint: prompt é registrado como variante, mas não impede comparar o mesmo conjunto, com mesmo grader e configuração equivalente. Mostrar delta de defeitos detectados e mudanças indevidas junto com tokens e latência já disponíveis. Separo casos incompletos/erro de qualidade.
- [ ] Rodar smoke, lint, typecheck e testes unitários. Com chave local autorizada e teto explícito, usar o mesmo modelo/tier e três repetições por variante; comparar melhoria de cobertura sem regressão no limpo/protegido, custos e latência. Sem chave autorizada, registrar “live não executado” e disponibilizar comandos.
