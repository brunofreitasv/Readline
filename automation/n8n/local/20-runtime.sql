-- Runs only when the dedicated local inbox volume is first created.
\getenv runtime_password INBOX_RUNTIME_PASSWORD
CREATE ROLE readline_n8n_workflow LOGIN PASSWORD :'runtime_password';
