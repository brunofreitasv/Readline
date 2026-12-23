# Readline: correções da auditoria Nielsen

**Status:** desenho para aprovação.
**Escopo:** os 14 achados da auditoria do Studio, com foco em Revisar e Publicar.

## Objetivo

Ao passar de Revisar para Publicar, o autor deve saber qual versão está vendo, o que ainda não terminou e qual é a próxima ação segura. Corrigir os atritos observados sem refazer o Studio, trocar seu padrão visual ou mudar o significado dos estados do blog e do Buffer.

## Abordagens

1. **Estado compartilhado + ajustes locais (escolhida):** Revisar e Publicar usam a mesma leitura do estado da versão, da rodada de revisão e dos bloqueios. Formulários, modais, métricas e ações específicas continuam nas suas respectivas telas.
2. **Correções isoladas por tela:** diff inicial menor, mas repete decisões de precedência e permite que duas telas relatem estados diferentes da mesma versão.

Compartilhar a leitura do estado não significa unir filas, mudar o esquema do banco ou adicionar um novo provedor. Partir das leituras e controles existentes. Manter o que é estado local de edição separado do que foi confirmado pelo servidor.

## Entrega 1 — Versão, revisão e publicação

| Achado | Comportamento esperado e aceite |
|---|---|
| 01 · Rodada atual x resultados anteriores | Mostrar revisão editorial e checagem factual da rodada atual separadamente, com a versão e o próximo passo. Se o factual exibido veio de rodada anterior, rotulá-lo como anterior, até quando for da mesma versão. Ao repetir só uma etapa, manter o resultado da outra e indicar sua origem. Uma resposta atrasada de outra versão ou rodada não volta a ocupar o lugar do resultado atual. |
| 02 · Publicação bloqueada durante revisão | Mostrar o motivo acima da prévia e oferecer “Acompanhar revisão”, com foco no status e acesso ao cancelamento já existente. Ao retornar, reavaliar o bloqueio. Não permitir publicar enquanto o servidor considera a revisão ativa. |
| 03 · Prévia exata antes de publicar | Distinguir “Carregando a prévia da versão N”, prévia pronta e falha com “Tentar novamente”. Na falha ou troca de versão, nunca mostrar conteúdo anterior como prévia da versão atual. A liberação só vale quando a prévia corresponder à versão selecionada e os bloqueios existentes permitirem. |

**Exemplo:** “Versão 12 · Revisão editorial na fila · Checagem factual a seguir” e, em outro bloco, “Resultado factual anterior · versão 11”. Em Publicar: “Publicação pausada: revisão da versão 12 em andamento” com “Acompanhar revisão”.

## Entrega 2 — Revisar e distribuir com menos passos

| Achado | Comportamento esperado e aceite |
|---|---|
| 04 · Rótulos de blog e Buffer | “Publicar no blog” e “Atualizar no blog” descrevem o efeito público; se houver canal, explicar que a publicação também prepara prévias editáveis. Nomear a prévia social por canal, sem usar o mesmo rótulo da prévia do artigo. |
| 06 · Seleção e diff editorial | Mostrar contagem e ação junto das sugestões selecionáveis. Na revisão automática, deixar diff, desfazer por trecho e desfazer tudo dentro da seção editorial. Não levar o autor até o fim dos resultados factuais. |
| 07 · Limite de abertura | Mostrar regra, contador de palavras e erro no campo, com associação acessível. Manter separado o contador do texto total por canal. O mesmo validador continua valendo ao salvar. |
| 08 · Cópia social não salva | Fechar sem alterações não pede confirmação. Com alterações, oferecer continuar editando ou descartar; guardar o texto localmente enquanto a prévia e sua versão forem compatíveis e nunca enviá-lo sem aprovação. Regeneração fica indisponível durante a edição manual; se outro cliente mudou a prévia, oferecer recuperação da cópia, sem sobrescrever. |
| 09 · Diagnósticos e recuperação | Colocar edição, nova tentativa ou consulta no cartão do canal afetado, conforme o estado. Ter uma atualização para a área de diagnósticos e nomes específicos para consultas ao Buffer. Em caso de resultado incerto, orientar conferência antes de repetir o envio. |
| 10 · Retirar do blog | Usar o padrão de modal do Studio, com Cancelar, Esc e retorno do foco. Explicar que retira o artigo do blog, mas não cancela pendências ou desfaz posts externos. Não mudar a operação para arquivamento por baixo da interface. |
| 12 · Fontes factuais | Mostrar exemplos de termo público e link válido, quantidade até três e erro por campo/linha quando identificável. Preservar o alerta de privacidade, com detalhes sobre provedores na ajuda contextual. |

## Entrega 3 — Celular e clareza visual

| Achado | Comportamento esperado e aceite |
|---|---|
| 05 · Cabeçalho no celular | Título completo no topo. Ao rolar, deixar visíveis só as etapas e o estado necessário. Navegação e foco não podem ficar sob o cabeçalho. |
| 11 · Comunicação do arquivamento | Dizer que o artigo sai do blog e que o Readline **tentará** cancelar envios pendentes. Distinguir cancelamento confirmado, pendência e necessidade de verificar o canal. Restaurar volta a rascunho. |
| 13 · Métricas em tela estreita | Mostrar os indicadores principais por etapa em 390 px, sem cortar rótulos nem depender de rolagem horizontal invisível. Preservar os detalhes no desktop e o acesso aos demais números no celular. |
| 14 · Retorno em Publicar | Retirar a ênfase primária de “Voltar a escrever”; usar a navegação das etapas para retorno ou um link secundário quando houver motivo explícito para voltar. |

## Escopo negativo e validação

- Sem novo layout geral, ajustes de prompt, mudanças no significado de checagem factual, alterações de banco ou na política de envio. Se surgir dependência de novo contrato do servidor, documentar e aprovar antes de ampliar o escopo.
- Preservar o controle transacional da versão, confirmação de retirada, aprovação por canal e distinção explícita entre artigo no blog, rascunho no Buffer, agendado e confirmado no canal.
- Usar componentes, tipografia, espaçamento, foco e textos PT/EN já adotados pelo Studio. Sem dados privados ou publicação real durante os testes.
- Validar cada entrega com testes unitários do estado/validador e cenários de navegador em 1440 e 390 px. Cobrir troca de versão durante carregamento, resultado anterior no mesmo artigo, repetição por etapa, retorno de foco e posição de rolagem, recuperação de prévia inválida, edição concorrente e confirmação/cancelamento por teclado. Reexecutar o fluxo local do blog até a aprovação social com Buffer simulado.
- Fechar com checklist dos 14 IDs e evidência por cenário. Tratar a falha intermitente de seleção por teclado como caso de regressão a reproduzir, não como corrigida por suposição.
