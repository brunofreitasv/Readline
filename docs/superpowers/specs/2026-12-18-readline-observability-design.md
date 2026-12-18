# Observabilidade do Readline — desenho aprovado

**Objetivo:** saber em qual etapa revisão, publicação ou distribuição parou, por quê e o que fazer, sem depender de consultas SQL manuais.

**Escolha:** Studio + logs estruturados. Apenas logs não dão contexto por artigo; um SaaS externo adicionaria custo e configuração. Usar o Supabase já existente para diagnóstico com retenção de 30 dias; usar o terminal e os logs do Vercel para operação. Sem novo SaaS ou envio de telemetria a terceiros.

**Experiência:** histórico recolhido no artigo (etapa, motivo, tentativa, próximo horário/ação, ID copiável) e métricas no Studio (fila, idade do mais antigo, falhas, retries, tempos e custo estimado). Distinguir revisar de buscar fontes, gerar prévia de enviar ao Buffer, e rascunho aceito de post publicado. Publicação editorial entra no mesmo fluxo de diagnóstico. Quando não houver dados, dizer isso explicitamente.

**Limites:** só metadados técnicos permitidos. Nunca registrar credenciais, header, prompt, trechos de artigo, URL com query, corpo do provedor, erro bruto ou identificadores pessoais desnecessários. Histórico e métricas acessíveis só ao dono autenticado; logs apenas no servidor. Falha de telemetria não altera publicação, retries, aprovação ou proteção contra duplicação. Sem disparar posts reais nem aplicar migrations de produção na implementação/teste.
