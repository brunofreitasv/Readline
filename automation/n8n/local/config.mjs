import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

const secretKeys = ['encryptionKey', 'inboxOwnerPassword', 'inboxRuntimePassword', 'mockGeminiKey',
  'ingressSecret', 'statusSecret', 'approvalSecret', 'workerSecret'];
export function newSecrets() {
  return Object.fromEntries(secretKeys.map(key => [key, randomBytes(32).toString('hex')]));
}
export function validateSecrets(value) {
  if (!value || Object.keys(value).length !== secretKeys.length ||
      !secretKeys.every(key => typeof value[key] === 'string' && /^[a-f0-9]{64}$/.test(value[key])) ||
      new Set(secretKeys.map(key => value[key])).size !== secretKeys.length) {
    throw Error('Invalid or incomplete local secrets. Recover the existing local setup; do not replace its secrets or database.');
  }
  return value;
}
export function assertLocalSupabase(status) {
  if (!status || !['http://127.0.0.1:54321', 'http://localhost:54321'].includes(status.API_URL)) {
    throw Error('Start a disposable local Supabase stack (default API port 54321); hosted Supabase is not allowed.');
  }
  const anon = status.ANON_KEY || status.PUBLISHABLE_KEY;
  const admin = status.SERVICE_ROLE_KEY || status.SECRET_KEY;
  if (typeof anon !== 'string' || !anon || typeof admin !== 'string' || !admin) {
    throw Error('Local Supabase public and administrative keys are unavailable.');
  }
  return { NEXT_PUBLIC_SUPABASE_URL: status.API_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY: anon, SUPABASE_SERVICE_ROLE_KEY: admin };
}
export function localAppEnvironment(status, secrets, caPath) {
  validateSecrets(secrets);
  return {
    ...assertLocalSupabase(status),
    SITE_URL: 'https://localhost:3443',
    N8N_WEBHOOK_URL: 'https://localhost:8443/webhook/readline-publication-v1',
    N8N_WEBHOOK_SECRET: secrets.ingressSecret,
    PUBLICATION_STATUS_SECRET: secrets.statusSecret,
    WORKER_SECRET: secrets.workerSecret,
    NODE_EXTRA_CA_CERTS: caPath,
    GEMINI_API_KEY: '', GEMINI_MODEL: '', TAVILY_API_KEY: '',
    AI_MONTHLY_BUDGET_MICROUSD: '', AI_INPUT_MICROUSD_PER_MILLION: '',
    AI_OUTPUT_MICROUSD_PER_MILLION: '', AI_SEARCH_MICROUSD_PER_REQUEST: '',
  };
}
export function stackEnvironment(s) {
  validateSecrets(s);
  return {
    N8N_ENCRYPTION_KEY: s.encryptionKey, INBOX_OWNER_PASSWORD: s.inboxOwnerPassword,
    INBOX_RUNTIME_PASSWORD: s.inboxRuntimePassword, MOCK_GEMINI_KEY: s.mockGeminiKey,
  };
}
export function composeArgs(localDir, args) {
  return ['compose', '-p', 'readline-local-n8n', '--env-file', join(localDir,'.local-dev','stack.env'),
    '-f', join(localDir,'compose.yml'), ...args];
}
