# Arquivamento e exclusão definitiva de artigos

Aprovado por Bruno em 20/12/2026. Base funcional: PR #9, branch codex/editorial-evals-studio-ux.

## Objetivo

Dar ao autor duas ações inequívocas. **Arquivar artigo** é reversível: retira o artigo do ar (URL direta e variantes, listagens, RSS e sitemap), impede novos envios e cancela pendências no Buffer. Preserva texto e histórico. O status **Arquivado** aparece no filtro **Arquivados**, separado da listagem padrão. **Restaurar como rascunho** não restaura publicação nem distribuição. Manter **Retirar do blog** como ação distinta em Publicar, sem arquivar no Studio.

**Excluir definitivamente** requer confirmação com o título e aviso de perda do texto e histórico. Pode partir de qualquer estado ativo ou arquivado. Primeiro, torna o artigo privado e bloqueia novos envios. Depois, resolve pendências no Buffer. Só então apaga o artigo e dados editoriais dependentes. Se houver falha ou resultado incerto, mantém os dados privados e exibe exclusão pendente; não há botão para ignorar a pendência. Só permitir restaurar um arquivado depois de concluída a limpeza; restauração indisponível quando há exclusão definitiva em curso.

## Alternativas

- Reutilizar apenas a remoção atual: preserva a exigência de retirar do blog separadamente e deixa a limpeza externa manual.
- Exclusão direta seguida de limpeza: mais rápida na UI, mas perde a referência a envios em andamento e dificulta recuperar falhas.
- **Escolhida:** retirada local imediata e limpeza externa durável, compartilhada por arquivamento e exclusão. A exclusão final depende de resolução confirmada dos envios pendentes.

## Limites e invariantes

- Usar IDs exatos, da mesma integração e de todos os eventos daquele artigo. Não buscar por texto nem tocar em posts não vinculados. Conferir envios em curso e incluir recibos que cheguem depois da retirada.
- Cancelar rascunhos, itens aguardando aprovação e agendamentos no Buffer. Itens já publicados não são uma pendência cancelável: sinalizar remoção manual na rede, sem alegar sucesso. Status desconhecido, credencial inválida ou envio incerto sem ID não autorizam exclusão.
- Manter status por canal, retentativas seguras e a retirada pública mesmo se o Buffer estiver fora. Não reativar envios antigos ao restaurar.
- Migração aditiva; artigos anteriormente removidos continuam removidos. Nenhum artigo real, canal externo ou banco de produção será alterado na validação.
- Diagnósticos sem texto, tokens ou respostas brutas; não prometer apagar cópias, backups ou posts já publicados em sistemas externos.

Referência: [Buffer: Posts and Scheduling](https://developers.buffer.com/guides/posts-and-scheduling.html).
