# Blog técnico e editor privado com IA

Data: 2026-11-26. Design aprovado pelo usuário em conversa. A implantação e as integrações reais dependem das contas e credenciais do proprietário.

Atualização do requisito de pesquisa: a revisão descobre fontes sem referências prévias do autor. Abrange ideias, opiniões e propostas, além de fatos. Inclui discussões da comunidade, blogs de profissionais, documentação e relatos de equipes quando pertinentes. Mostra apoio, divergência e ressalvas sem inferir consenso. Tavily faz a busca e Gemini avalia os resultados. O Grounding com Google Search fica fora deste fluxo de pesquisa persistente.

## Intenção e decisões do usuário

Transformar pesquisas, testes e reflexões próprias em publicações técnicas, preservando autoria e voz. Uso pessoal, hospedado, com blog público como destino principal e área privada de escrita, revisão e integrações no mesmo projeto. Temas: engenharia de software, AI engineering, agentic coding, orquestração de agentes e ferramentas produtivas de IA.

O autor escreve em português. O blog oferece português e inglês com seletor de idioma. A IA revisa criticamente, identifica lacunas e possíveis erros, pesquisa fontes externas e propõe correções. Gemini é o provedor inicial acordado. Publicação exige aprovação explícita. LinkedIn recebe resumo com gancho e link para o artigo; Substack é prioritário entre os canais adicionais. X e Medium são opcionais. Exportação manual é um último recurso aceito.

## Objetivos e limites

Entregar um fluxo completo de escrita, revisão fundamentada, tradução, aprovação e publicação. Proteger rascunhos e permitir acompanhar o estado real de cada publicação. Medir consumo de IA.

Não incluir inicialmente equipes, cadastro público, assinaturas pagas, comentários, newsletter própria, geração de imagens, execução automática de código dos artigos ou agendamento de publicação. Não inventar experiências do autor nem tratar a resposta do modelo como prova técnica. Não prometer integração antes de validar acesso real.

## Abordagens consideradas

1. Blog e app próprios em um projeto: integração direta do fluxo editorial e dos idiomas; exige manutenção do sistema. Escolhida pelo usuário.
2. CMS externo com app privado separado: aproveita recursos editoriais prontos, mas acrescenta integração, dependências e possíveis custos. Não escolhida.

## Fluxo editorial proposto

1. Criar artigo em português, com Markdown, links e blocos de código; salvar automaticamente e manter revisões recuperáveis.
2. Solicitar revisão crítica. O original fica preservado; sugestões são apresentadas como alterações que o autor aceita ou rejeita.
3. Para cada apontamento, registrar trecho, categoria, justificativa, sugestão, evidências e estado: sustentado, contradito ou inconclusivo. Fontes incluem URL, título, data de consulta e trecho relevante quando disponível. Registrar versão de biblioteca/ferramenta e contexto temporal quando aplicável.
4. Separar fatos verificáveis, resultados dos experimentos e opiniões. Buscar documentação oficial e pesquisas originais primeiro. Contradições e ausência de fonte permanecem visíveis. Nunca criar citações para preencher lacunas.
5. Gerar inglês a partir de uma revisão portuguesa selecionada, preservando código, links e terminologia. Vincular a tradução à revisão de origem; novas alterações no português tornam a tradução desatualizada e exigem revisão antes de republicá-la.
6. Autor confere a versão exata e usa ação explícita de aprovar e publicar por destino e idioma. Essa ação autoriza uma única operação registrada; nenhuma resposta do modelo concede aprovação.
7. Após publicação no blog, gerar resumo para LinkedIn com URL pública do idioma correspondente. Cada versão de canal tem sua própria aprovação. Para Substack, propor versão adaptada do artigo completo com atribuição/link para o blog, exportável; sem envio automático de emails.

Aprovação independente por idioma é uma decisão proposta pelo assistente. É possível publicar PT e depois EN. Alterações em conteúdo aprovado invalidam a aprovação daquela revisão; conteúdo já publicado permanece na versão anterior até nova aprovação. Alterações no blog não editam automaticamente posts externos existentes.

## Blog público

Listagem de artigos, leitura individual, tags e página sobre o autor; texto e código com boa leitura em celular e computador. Rotas distintas `/pt/artigos/<slug>` e `/en/articles/<slug>`. Seletor liga traduções efetivamente publicadas; idioma ausente é indicado como indisponível, sem exibir rascunhos. Metadados, canonical por idioma, hreflang apenas para traduções públicas, sitemap e RSS por idioma.

Sem tradução automática em cada visita. Apenas snapshots explicitamente publicados são públicos, inclusive nos feeds, buscas e metadados. Um artigo pode ser retirado do blog; posts externos já enviados permanecem e isso deve ser informado.

Nome, identidade visual, domínio e texto biográfico são configuráveis. Proposta inicial do assistente: visual editorial simples, foco em leitura, sem travar implementação nesses conteúdos. Não inventar biografia nem artigos reais.

## Integrações: evidência e escopo inicial

Pesquisa documental em 2026-11-26, sem testes autenticados.

- Blog próprio: publicação interna transacional de revisão aprovada; não depende de API social.
- LinkedIn: API oficial permite publicação em nome de membro com `w_member_social`; é necessário configurar aplicativo, produto Share on LinkedIn e OAuth. Entregar conector para perfil pessoal, condicionado à concessão de acesso. Até validação, mostrar integração não configurada e permitir exportar resumo e link. Fonte: https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin e https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api
- Substack: existem termos oficiais de API, mas não foi confirmada documentação oficial que autorize criar/publicar posts para este caso. Não afirmar que inexiste API. Na primeira versão, preparar conteúdo e exportar Markdown/HTML seguro para publicação manual. Não usar cookies de sessão nem endpoints privados. Reavaliar conector somente com documentação e acesso demonstráveis. Fontes: https://substack.com/api-tos e https://support.substack.com/hc/en-us/articles/360037831771-How-do-I-publish-a-new-post-on-Substack
- Medium: não emite novos tokens nem aceita novas integrações; exportação opcional posterior. Fonte: https://help.medium.com/hc/en-us/articles/213480228-API-Importing
- X: API oficial oferece criação de posts com cobrança por uso; conector fica para etapa posterior, após escolha explícita de ativar esse canal e seu custo. Fonte: https://developer.x.com/

Exportar não equivale a publicar. Registrar publicação manual somente quando o autor informar a URL, identificando confirmação manual.

## Arquitetura proposta pelo assistente

Um repositório TypeScript com Next.js para blog e área privada; PostgreSQL e autenticação via Supabase; Vercel como candidato inicial de hospedagem. Stack e fornecedores ainda são propostas, não escolhas anteriores do usuário. Confirmar documentação e condições dos planos durante o planejamento. Um único proprietário autenticado por conta Google permitida explicitamente; sem cadastro aberto. Autorizar também no servidor e no banco, não apenas nas rotas de interface.

Markdown sem execução de MDX/JavaScript; sanitizar HTML e URLs. Credenciais de IA e OAuth apenas no servidor, tokens sociais cifrados, nunca em logs ou respostas públicas. Fontes externas e texto de artigos são dados não confiáveis: não podem ordenar publicações, acessar segredos ou mudar regras. Qualquer leitura de URL pelo backend deve bloquear redes internas, esquemas inseguros e redirecionamentos indevidos.

Adaptador de IA desacoplado do domínio editorial. Gemini Flash avalia os trechos encontrados pelo Tavily. Modelo e tarifas são configurados explicitamente. Kimi e outros provedores são extensões futuras.

Trabalhos persistentes para revisão, tradução e publicação externa; processar em etapas curtas, com timeout, cancelamento, número limitado de tentativas e progresso recuperável. No planejamento, escolher executor compatível com limites da hospedagem e orçamento. Fechar o navegador não perde o artigo nem repete uma publicação.

Dados principais: proprietário; artigo; revisão imutável por idioma; análise e evidências; versão para canal; aprovação vinculada ao hash do conteúdo, destino e idioma; tarefa de publicação; resultado/URL externa; uso de IA. Separar snapshots publicados de rascunhos. Backup/exportação recuperável de artigos e revisões; documentar restauração.

## Consistência e falhas

Revalidar autorização e hash antes de publicar. Usar chave única por revisão/destino/idioma para impedir duplicação por clique repetido e concorrência. Se API externa expirar após possível envio, marcar resultado incerto; reconciliar ou pedir verificação manual antes de reenviar. Não presumir que a plataforma oferece idempotência ou leitura de posts. Gravar sucesso somente com confirmação válida e identificador externo; falha em um canal não desfaz o blog nem publica outro canal.

IA indisponível não impede escrita ou edição. Não substituir provedor silenciosamente. Evidência insuficiente é mostrada; o autor pode resolver, corrigir ou reconhecer explicitamente pendências antes de aprovar. Não executar exemplos de código automaticamente; testes reais só são apresentados como realizados quando fornecidos ou executados em fluxo separado autorizado.

## Custos e implantação

R$ 100/mês foi sugerido como orçamento inicial, mas não foi explicitamente aprovado. Tratar como meta de projeto, não como autorização de cobrança nem garantia. Custos dependem de modelos, pesquisas, infraestrutura, câmbio e impostos. Usar planos gratuitos elegíveis para início e contabilizar limitações de disponibilidade. Nenhuma contratação paga automática.

Registrar tokens, pesquisas e estimativa por tarefa; limite mensal configurável com reserva antes de disparar chamadas e bloqueio de novas tarefas ao atingir o limite. Limitar tamanho do contexto, pesquisas e repetições. A estimativa local não substitui a fatura do provedor; não prometer teto exato em reais para cobranças externas.

Contas e domínio pertencem ao usuário. Implantação inicial pode usar subdomínio do provedor; domínio próprio é conectado posteriormente. Testar acesso público/privado antes da exposição real. Chaves e contas reais serão necessárias para validar integrações; usar simulações claramente identificadas durante o desenvolvimento.

## Critérios de aceitação

- Usuário não autenticado lê apenas artigos publicados; não acessa rascunhos, evidências privadas ou chaves por nenhuma rota/API.
- Original português e histórico sobrevivem a falhas de IA e recarga de página.
- Apontamentos distinguem fato, experiência e opinião; evidências são rastreáveis e resultados inconclusivos não viram correções comprovadas.
- Tradução mantém código e links; não é publicada sem ação explícita; seletor PT/EN só expõe versões publicadas.
- Aprovação antiga não autoriza texto alterado; publicação repetida não duplica o conteúdo.
- LinkedIn usa versão aprovada e link público correto; acesso OAuth e publicação real são testados apenas com credenciais e ação autorizada do proprietário.
- Substack fornece exportação utilizável, sem alegar envio automatizado; falhas e resultados incertos são distinguíveis de sucesso.
- Testes cobrem autorização, revisões/aprovação, idempotência, erros de provedores e fluxo bilíngue. Avaliar revisão técnica com amostra de textos e erros conhecidos, julgando fontes e preservação da voz; medir custo por fluxo.

## Próximo passo após aprovação

O plano aprovado está em `docs/superpowers/plans/2026-11-26-blog-ia.md`. A configuração e a verificação local estão descritas no README.
