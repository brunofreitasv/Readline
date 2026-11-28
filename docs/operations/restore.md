# Backup editorial e recuperação

Os scripts guardam os artigos, revisões, vínculos PT/EN, versões aprovadas do blog e perfil público. O arquivo inclui rascunhos privados. Guarde-o em armazenamento privado com criptografia. Credenciais, tarefas, resultados de revisão e registros de canais não integram este backup editorial.

Use uma versão dos clientes PostgreSQL compatível com o servidor. Configure `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` e o arquivo de senhas do PostgreSQL para a origem. Gere o arquivo com `./scripts/backup.ps1 -Archive editorial.dump`.

Aplique as migrações num banco de staging vazio e provisione o mesmo UUID de proprietário na tabela `owners`. Aponte as variáveis PostgreSQL para staging e rode `./scripts/restore.ps1 -Archive editorial.dump`. O script verifica as entradas do arquivo e executa a restauração em uma transação que exige banco editorial vazio. Use somente arquivos gerados pelo seu próprio backup.

Compare o histórico, os hashes e a ligação entre versões PT/EN no staging. Confira que artigos retirados continuam retirados. O backup preserva os snapshots públicos, portanto mantenha o staging privado durante essa verificação. A recuperação não coloca novos trabalhos na fila.
