import test from 'node:test';
import assert from 'node:assert/strict';
import { newSecrets, validateSecrets, localAppEnvironment, composeArgs, stackEnvironment, assertLocalSupabase } from './config.mjs';

const status = { API_URL: 'http://127.0.0.1:54321', ANON_KEY: 'local-anon', SERVICE_ROLE_KEY: 'local-service' };

test('generate distinct private values and reject accidental reuse or missing values', () => {
  const secrets = newSecrets();
  assert.equal(new Set(Object.values(secrets)).size, 8);
  assert.ok(Object.values(secrets).every(x => /^[a-f0-9]{64}$/.test(x)));
  assert.deepEqual(validateSecrets(secrets), secrets);
  assert.throws(() => validateSecrets({ ...secrets, workerSecret: secrets.statusSecret }));
  assert.throws(() => validateSecrets({ ...secrets, inboxOwnerPassword: '' }));
});

test('only local Supabase status is allowed and local newer key names work', () => {
  assert.deepEqual(assertLocalSupabase(status), {
    NEXT_PUBLIC_SUPABASE_URL: status.API_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
  });
  assert.throws(() => assertLocalSupabase({ ...status, API_URL: 'https://example.supabase.co' }));
  assert.throws(() => assertLocalSupabase({ ...status, API_URL: 'http://localhost:54321@evil.test' }));
  assert.throws(() => assertLocalSupabase({ ...status, SERVICE_ROLE_KEY: undefined }));
  assert.equal(assertLocalSupabase({ API_URL: 'http://localhost:54321', PUBLISHABLE_KEY: 'pk-local', SECRET_KEY: 'sk-local' }).SUPABASE_SERVICE_ROLE_KEY, 'sk-local');
});

test('local app uses fixed HTTPS origins, local keys, and disables editorial remote providers', () => {
  const secrets = newSecrets();
  const env = localAppEnvironment(status, secrets, '/private/root.crt');
  assert.equal(env.SITE_URL, 'https://localhost:3443');
  assert.equal(env.N8N_WEBHOOK_URL, 'https://localhost:8443/webhook/readline-publication-v1');
  assert.equal(env.NEXT_PUBLIC_SUPABASE_URL, status.API_URL);
  assert.equal(env.WORKER_SECRET, secrets.workerSecret);
  assert.equal(env.PUBLICATION_STATUS_SECRET, secrets.statusSecret);
  assert.equal(env.N8N_WEBHOOK_SECRET, secrets.ingressSecret);
  assert.equal(env.NODE_EXTRA_CA_CERTS, '/private/root.crt');
  for (const key of ['GEMINI_API_KEY','GEMINI_MODEL','TAVILY_API_KEY','AI_MONTHLY_BUDGET_MICROUSD']) assert.equal(env[key], '');
});

test('compose can only address the standalone local project and its explicit env file', () => {
  const args = composeArgs('/repo/local', ['up', '-d', 'proxy']);
  assert.deepEqual(args.slice(0,3), ['compose','-p','readline-local-n8n']);
  assert.equal(args[3], '--env-file');
  assert.match(args[4], /[\\/]local[\\/]\.local-dev[\\/]stack\.env$/);
  assert.equal(args[5], '-f');
  assert.match(args[6], /[\\/]local[\\/]compose\.yml$/);
  assert.deepEqual(args.slice(7), ['up','-d','proxy']);
  const s = newSecrets(), e = stackEnvironment(s);
  assert.equal(e.INBOX_OWNER_PASSWORD, s.inboxOwnerPassword);
  assert.equal(e.INBOX_RUNTIME_PASSWORD, s.inboxRuntimePassword);
  assert.equal(e.N8N_ENCRYPTION_KEY, s.encryptionKey);
  assert.equal(e.MOCK_GEMINI_KEY, s.mockGeminiKey);
});
