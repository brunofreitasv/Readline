# Studio por etapas | Auditoria de UX

Proposta para revisão · 18/12/2026 · base local e4eb719

O autor precisa identificar o texto em edição, a versão avaliada, o que está público e o efeito do próximo clique. O sucesso é conseguir escrever, corrigir, publicar e recuperar uma falha de distribuição sem perder contexto ou depender dos diagnósticos. Os números abaixo correspondem à auditoria.

## Decisões e alternativas

O autor escolheu três etapas persistentes, com distribuição dentro de Publicar e independente do blog. Um painel lateral manteria o texto à vista, mas exigiria outra interação no celular. Âncoras custariam menos, mantendo a longa sequência de painéis. As etapas permitem concentrar a ação principal em uma tarefa por vez.

O autor escolheu estilo opcional e confirmação obrigatória para contradições e checagem incompleta. Bloquear toda contradição tiraria do autor a decisão editorial. Exigir ciência de todo ajuste de estilo diluiria os alertas relevantes. As demais decisões abaixo são propostas.

## Estrutura comum

    Título do artigo                     Rascunho salvo às 18h44
    Escrever       Revisar       Publicar         [Salvar versão]
    Em edição sobre v4 · No blog v3

Manter título compacto, estado, navegação e ação da etapa visíveis. No celular, dividir em duas linhas e manter a ação acessível sem cobrir o texto ou o foco. Usar links locais com etapa na URL, histórico do navegador, etapa atual anunciada e foco no título da seção. Preservar seleção, rolagem por etapa e texto ao trocar de seção. Abrir em Escrever por padrão. Navegar nunca solicita IA, publica ou descarta texto. Reaproveitar a hierarquia dos ajustes do Buffer, idioma da instalação, acessibilidade e idioma original do conteúdo.

## Entrega 1 | Decidir com segurança

**6. Uma orientação.** Usar a mesma decisão para mensagem e botão em Revisar e Publicar. Prioridade de impedimentos: conflito ou versão desatualizada, texto por versionar, revisão na fila ou ativa, confirmações pendentes. Cada impedimento oferece a ação correspondente. Durante a revisão, mostrar apenas “Aguarde ou cancele a revisão para publicar”. Habilitar somente após confirmação do servidor. Em conflito, preservar texto local e oferecer reconciliação. Não publicar de novo uma versão já pública.

**7. Etapas independentes.** Exibir uma linha por fase com estado e ação, por exemplo “Editorial concluída” e “Checagem falhou · Repetir checagem”. Distinguir não solicitada, fila, execução, conclusão, indisponibilidade, cancelamento e falha. Só dizer “Buscando fontes” quando observado. Permitir repetir apenas a fase afetada na mesma versão. Manter a outra fase, inclusive evidências e decisões. Persistir a origem de cada resultado e a tentativa vigente por fase. Descartar respostas atrasadas, impedir duplicatas e respeitar orçamento e cancelamento. Uma tentativa parcial nunca apaga alertas anteriores sem resolução.

**8. Continuidade.** Após aplicar uma sugestão em v4, abrir v5 em Revisar com “Revisão feita na v4”, resumo do que mudou e ação para conferir novamente. Distinguir alertas herdados, contexto alterado e resultados atuais. Conservar acesso ao histórico e às fontes. Nunca apresentar v5 como integralmente verificada.

**9. Decisão factual.** Oferecer antes/depois, evidência, copiar e aplicar para correções com trecho único e sugestão válida. Validar novamente a origem no servidor. Para trecho ausente, ambíguo ou sobreposto, orientar edição manual. Aplicar cria uma versão, preserva a anterior e oferece “Checar afirmação corrigida”. Vincular essa tentativa à afirmação e ao contexto da versão nova. Atualizar apenas esse resultado, sem declarar cobertura do artigo inteiro.

| Situação da versão | Condição para publicar |
| --- | --- |
| IA nunca solicitada e nenhum alerta herdado | Livre, indicando que não houve checagem |
| Estilo, fato sustentado ou falha apenas editorial | Sem confirmação adicional |
| Contradição, resultado misto ou evidência insuficiente | Ciência individual por alerta vigente ou herdado ainda relevante |
| Checagem solicitada falhou, foi cancelada, ficou indisponível ou perdeu validade com edição | Ciência explícita da lacuna, mesmo sem apontamentos |
| Checagem apenas de um trecho | Informar o escopo e manter outras lacunas abertas |

**Validade proposta.** Slug, tags e formatação sem mudança no texto visível preservam a cobertura. Após uma checagem, mudanças no título ou no texto visível, inclusive de estilo, abrem uma lacuna de cobertura na nova versão. Comparar no servidor com a última versão checada, identificando os trechos modificados. Se apenas uma afirmação mudou e o contexto restante é idêntico, uma rechecagem concluída dessa afirmação fecha a lacuna de edição. O novo resultado ainda pode exigir ciência individual. Se houver outras mudanças, associação ambígua ou uma falha geral anterior, manter a lacuna até nova checagem da versão ou confirmação para publicar. Confirmar permite publicar sem marcar conteúdo como verificado. Uma edição em artigo nunca submetido à IA não cria essa obrigação.

Uma checagem concluída continua limitada às afirmações examinadas. Evitar duplicar a mesma pendência. Um novo resultado substitui apenas o alerta correspondente. Limpar confirmações quando versão, resultados ou publicação mudarem. Registrar ciência de lacuna separadamente dos IDs. Em nova migração, alinhar validação transacional de publicação, serviço e interface. Hoje a função em 0031 exige todos os IDs da última tarefa e o painel usa every. Preservar verificações de autoria, versão, hash, ciclo de publicação e tentativas vigentes, inclusive em duas abas.

**10. Blog e distribuição.** Em Publicar, mostrar a prévia renderizada da versão identificada, seguida dos blocos Blog e Distribuição. Exibir efeitos reais antes do botão final, sem diálogo redundante.

    Blog          Publicar v4 agora
    X             Criar rascunho no Buffer, sem postar
                  [Publicar no blog e criar rascunho]

Na primeira publicação, listar cada canal e seu modo efetivo, incluindo fila automática quando habilitada. Sem canais, indicar “Somente blog”. Para atualização ou republicação, explicar “Gerar novas prévias. Enviar só após sua aprovação por canal”. Revalidar destinos e modo na confirmação, exigindo nova leitura se mudarem. Após sucesso, mostrar o link público imediatamente e o andamento separado por canal. Uma falha no Buffer jamais oferece republicar o artigo.

## Entrega 2 | Recuperar distribuição

**11. Próximo passo por canal.** Separar “Recarregar dados do Readline” de “Consultar Buffer”. A segunda ação requer recibo consultável e conexão ativa, usa a reconciliação existente com controle de frequência e informa a última consulta bem-sucedida. Em erro, manter o último estado confirmado. Sem identificador, orientar conferência manual e nunca reenviar automaticamente.

| Estado | Ação ou informação principal |
| --- | --- |
| Gerando ou enviando | Acompanhar sem duplicar operação |
| Aguardando aprovação no Studio | Editar ou aprovar a prévia exata |
| Rascunho ou aprovação no Buffer | Indicar que ainda não foi publicado e abrir item ou fila do canal |
| Agendado | Mostrar horário previsto e abrir fila |
| Enviado | Mostrar horário confirmado e link do post quando disponível |
| Falha, desativado ou incerto | Explicar motivo e oferecer somente recuperação segura |

Levar horários do recibo até a tela. Usar links confiáveis disponíveis, com acesso geral ao Buffer e nome do canal como alternativa. Não inventar URLs nem horários. Usar America/Sao_Paulo com indicação de Brasília, data e idioma da interface em cartões e detalhes.

**12. Corrigir prévia.** Distinguir excesso de tamanho, abertura longa, formato inválido, conteúdo proibido, falha de geração e rejeição externa. Explicar o campo e o que corrigir. Antes de qualquer tentativa de envio, permitir editar abertura, resumo e fechamento de prévias aguardando aprovação ou com falha local. Sem texto aproveitável, oferecer preenchimento manual ou nova geração. Preservar o envio automático inicial válido. Não permitir alterar envios já iniciados ou recibos externos.

Mostrar texto final, link canônico fixo e contador por canal incluindo link, separadores e pesos de X. Compartilhar validação com o servidor. Aceitar Node.js e ASP.NET isolados, mantendo bloqueio de URLs extras. Não cortar edições silenciosamente. Avisar que localhost só funciona localmente. Salvar edição invalida aprovação, recalcula hash e exige aprovação explícita daquela cópia antes de enviar. Impedir corrida com o worker e reutilização de aprovação de outro evento, canal ou modo.

**13. Diagnósticos.** Um painel recolhido por padrão, filtrado pelo evento atual, com seletor de publicações anteriores. Cartão traz a falha vigente mais recente e a ação. Detalhes trazem identificador, tentativa e horário no mesmo fuso. Após recuperação, manter o erro apenas no histórico.

## Entrega 3 | Escrever e navegar

**1–2. Salvamento.** Começar com “Nenhuma alteração”. Distinguir alterações locais, “Salvando rascunho…”, “Rascunho salvo às …” após recibo, falha com nova tentativa e conflito. Sem título, explicar a condição para salvar. Autosave não cria versões. “Salvar versão” cria um marco explícito sem chamar IA. “Revisar com IA” fica em Revisar. Com mudanças pendentes, oferecer “Salvar versão e continuar” antes de revisar ou publicar, sem executar a ação seguinte automaticamente.

**3–4. Área de escrita.** Usar a estrutura comum desde a primeira entrega. Em telas largas, texto e prévia renderizada lado a lado, com opção de ocultar prévia. Em telas estreitas, alternar Texto e Prévia mantendo o cursor. Reutilizar o renderizador do blog para rascunho e versão final, identificando a origem. Remover a segunda prévia em Markdown bruto. Mover slug e tags para Detalhes e remoção para menu secundário com confirmação e restrições atuais.

**5. Lista.** Comparar rascunho, última versão e publicação ativa. Exibir “Alterações não publicadas” quando houver divergência com o blog, “Publicado” quando coincidirem e “Rascunho” sem publicação ativa. Se a versão em análise ainda for atual, destacar “Em revisão” preservando o estado do blog como informação secundária. Não atribuir uma revisão antiga ao texto novo.

## Verificação e limites

- Repetir a jornada em 1440×900 e 390×844, em português e inglês, por teclado e toque. Conferir foco visível, ausência de rolagem horizontal, voltar/recarregar, recuperação do rascunho e acesso à revisão sem percorrer o artigo.
- Com respostas controladas, aplicar a correção de “bem bem”, corrigir 2015 para 2005, repetir só a checagem falha e verificar continuidade. Testar cada linha da matriz na interface e em SQL, incluindo tentativa antiga, duplo clique e mudança concorrente.
- Simular primeira publicação, atualização, retirada e republicação, canais desativados, rascunho, fila, recibo incerto, horários ausentes, falha e edição. Verificar que a aprovação antiga não envia texto novo e que o blog continua público.
- Cobrir contadores nos limites, nomes técnicos, URLs reais, localhost e histórico de eventos. Atualizar README e operações. Validação real de Gemini, Tavily e rascunho Buffer fica separada, em instância autorizada, sem agendar no X.
- Fora do escopo: reformulação visual global, troca de provedores, alteração do blog público ou da política automática de primeira publicação. Ficam para o plano técnico a divisão dos componentes, formato das migrações e contratos internos, seguindo os padrões existentes.
