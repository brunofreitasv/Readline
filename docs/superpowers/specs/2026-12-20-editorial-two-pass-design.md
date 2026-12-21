# Revisão editorial: uma chamada, dois olhares

Desenho aprovado em 20/12/2026. Base: PR #9.

Hoje o prompt do Gemini enumera cinco categorias, mas não diferencia varredura local de leitura do artigo inteiro. A meta é capturar problemas independentes na primeira rodada, sem obrigar o autor a clicar novamente nem gastar duas chamadas por padrão.

- Uma chamada ao Gemini. Primeiro, revisar gramática, clareza e repetição em todo o corpo; depois, estrutura do artigo, coerência entre seções e conclusões que ultrapassam o que o texto apresentou. Consolidar em um único conjunto de edições, preservando formato da resposta e limite atual de dez. Não impor cotas por categoria, inventar problemas ou emitir diagnóstico factual.
- Continuar aplicando ao rascunho privado, com diff reversível. Validar âncoras únicas, sobreposição e proteção de código/links. Uma edição insegura não derruba as demais; duas edições incompatíveis são descartadas, salvo quando a saída já trouxer uma única substituição válida que as combine. Não usar a regra local para prometer preservação semântica: medir voz, intenção e alterações indevidas em eval.
- A checagem factual e a distribuição não mudam. Usar dois pedidos a Gemini só como opção futura, se a versão de uma chamada não melhorar cobertura dentro do orçamento.
- Casos PT/EN rotulados, com quatro defeitos espalhados, artigo limpo e conteúdo protegido. Um caso rotulado tem PASS só com 4/4 e sem regressões objetivas. Reportar cobertura dos defeitos e alterações não esperadas, mais tokens/latência/custo. Julgamento de valor, tom e sentido é humano; variação textual válida não deve falhar por não reproduzir a redação do fixture.
- Comparar prompts no mesmo Gemini, com os mesmos casos e verificações, primeiro em tuning e depois em holdout. Replay testa o mecanismo; resultados reais dependem de chamada ao provedor e não serão inventados. Fixtures sintéticos ou trechos públicos autorizados, sem copiar rascunhos privados para o Git.
