-- Run after migration 0027 as an administrator. Set blog_worker_url and blog_worker_secret in Vault.
-- The URL must be the exact HTTPS /api/internal/worker address.
-- Optional non-secret Vault marker blog_worker_outbox_enabled=true permits outbox-only wakes.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('blog-ia-worker', '* * * * *', $dispatch$
  select net.http_post(
    url := endpoint.decrypted_secret,
    headers := jsonb_build_object('Authorization', 'Bearer ' || token.decrypted_secret,
                                  'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  from vault.decrypted_secrets endpoint
  cross join vault.decrypted_secrets token
  where endpoint.name = 'blog_worker_url'
    and token.name = 'blog_worker_secret'
    and endpoint.decrypted_secret ~ '^https://[^/]+/api/internal/worker$'
    and length(token.decrypted_secret) >= 32
    and ((
      exists (select 1 from vault.decrypted_secrets flag
        where flag.name = 'blog_worker_outbox_enabled' and flag.decrypted_secret = 'true')
      and public.publication_outbox_due()
    ) or (
      exists (
        select 1 from public.jobs
        where (status = 'queued' and available_at <= now())
           or (status = 'running' and lease_until <= now())
      )
      and not exists (
        select 1 from public.jobs where status = 'running' and lease_until > now()
      )
    ));
$dispatch$);
