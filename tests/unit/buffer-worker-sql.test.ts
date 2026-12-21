import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/internal/worker/route';
import { BufferClient, BufferError, type BufferAccount } from '@/features/distribution/buffer-client';
import type { DistributionDestination } from '@/features/distribution/types';
import { sqlBufferFixture } from '../sql/buffer-distribution.mjs';

const fake = vi.hoisted(() => ({ rpc: vi.fn(), generate: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: fake.rpc }) }));
vi.mock('@google/genai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@google/genai')>()),
  GoogleGenAI: class { models = { generateContent: fake.generate }; },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fake.rpc.mockReset();
  fake.generate.mockReset();
});

it('publishes and meters drafts through the real worker and ledger, fences updates, and never resends an ambiguous create', async () => {
  const db = new PGlite();
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const channelId = 'fixture-x';
  const account: BufferAccount = { id: 'fixture-account', organizations: [{
    id: 'fixture-org', name: 'Fixture org', channels: [{
      id: channelId, organizationId: 'fixture-org', name: 'Fixture X', displayName: null,
      service: 'twitter', isDisconnected: false, isLocked: false, isQueuePaused: false,
      allowedActions: ['readUpdates', 'scheduleUpdates'],
    }],
  }] };
  vi.stubEnv('SITE_URL', 'https://blog.example.test');
  vi.stubEnv('BUFFER_API_KEY', 'fixture-buffer-key');
  vi.stubEnv('GEMINI_API_KEY', 'fixture-gemini-key');
  vi.stubEnv('GEMINI_MODEL', 'gemini-3-flash');
  vi.stubEnv('AI_MONTHLY_BUDGET_MICROUSD', '1000000');
  vi.stubEnv('AI_INPUT_MICROUSD_PER_MILLION', '1000000');
  vi.stubEnv('AI_OUTPUT_MICROUSD_PER_MILLION', '1000000');
  vi.stubEnv('APP_ENV', 'development');
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('BUFFER_LIVE_ENABLED', 'true');
  vi.stubEnv('BUFFER_ALLOW_LOCAL_LIVE', undefined); // No local live opt-in.
  vi.stubEnv('WORKER_SECRET', 'fixture-worker-key');
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const network = vi.fn(() => { throw new Error('Unexpected network: this test is fully local'); });
  vi.stubGlobal('fetch', network);

  fake.generate.mockResolvedValue({
    text: JSON.stringify([{ channelId, summary: 'Um resumo curto.', hook: 'Um gancho.' }]),
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 6 },
  });
  vi.spyOn(BufferClient.prototype, 'discover').mockResolvedValue(account);
  const getPost = vi.spyOn(BufferClient.prototype, 'getPost').mockRejectedValue(new Error('No read expected'));
  const createPost = vi.spyOn(BufferClient.prototype, 'createPost').mockImplementation(async ({ channelId, text }) => ({
    id: `fixture-draft-${createPost.mock.calls.length}`, channelId, text, status: 'draft',
    createdAt: new Date().toISOString(), dueAt: null, sentAt: null, externalLink: null,
  }));

  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $uid$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $uid$;
      grant usage on schema auth to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to service_role;
    `);
    const directory = new URL('../../supabase/migrations/', import.meta.url);
    for (const name of (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()) {
      await db.exec(await readFile(new URL(name, directory), 'utf8'));
    }
    await db.query('insert into public.owners (user_id) values ($1)', [ownerId]);

    // Only transport is replaced. Real repository functions call the real
    // migrated RPCs with their original named parameters and service role.
    const queryRpc = async (name: string, args: Record<string, unknown>) => {
      const keys = Object.keys(args);
      if (![name, ...keys].every(key => /^[a-z][a-z0-9_]*$/.test(key))) throw new Error('Invalid fixture RPC identifier');
      const values = keys.map(key => Array.isArray(args[key]) ? JSON.stringify(args[key]) : args[key]);
      try {
        const { rows } = await db.transaction(async transaction => {
          await transaction.exec(`set local role service_role; set local "request.jwt.claim.sub" = '';`);
          return transaction.query<{ value: unknown }>(`select public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(',')}) as value`, values);
        });
        return { data: rows[0].value, error: null };
      } catch (error) {
        return { data: null, error: { message: (error as Error).message } };
      }
    };
    fake.rpc.mockImplementation((name: string, args: Record<string, unknown> = {}) => {
      const promise = queryRpc(name, args);
      return Object.assign(promise, { abortSignal: () => promise });
    });

    const sql = sqlBufferFixture(db, ownerId);
    await sql.service();
    expect(await sql.discover(0, [{ channelId, service: 'twitter', name: 'Fixture X',
      health: 'healthy', canPublish: true, canRead: true }])).toBe(true);
    await sql.owner();
    const settings = await sql.settings();
    expect(await sql.set(settings.generation, true, 'draft', [channelId])).toMatchObject({ enabled: true, mode: 'draft' });

    const tick = async () => {
      const response = await POST(new Request('http://127.0.0.1/api/internal/worker', {
        method: 'POST', headers: { authorization: 'Bearer fixture-worker-key' },
      }));
      expect(await response.json()).not.toHaveProperty('error');
      expect(response.status).toBe(200);
    };
    const first = await sql.save('worker-fixture');
    const current = async (): Promise<DistributionDestination> => {
      await sql.owner();
      return (await sql.distribution(first)).events.find((item: { current: boolean }) => item.current).destinations[0];
    };
    const publish = async (revision: typeof first) => {
      await sql.owner();
      await sql.publishAttested(revision, 'draft');
      await tick(); // Preview and dispatch may run in different worker slots.
      await tick();
    };
    await publish(first);
    const original = await current();
    expect(original).toMatchObject({ status: 'awaiting_approval', providerStatus: null,
      requiresApproval: true, canEditPreview: true });
    expect(createPost).not.toHaveBeenCalled();
    expect(await sql.approve(original.eventId, channelId, original.previewHash ?? '')).toBe(true);
    await tick();
    expect(await current()).toMatchObject({ status: 'draft', providerStatus: 'draft' });
    expect(createPost).toHaveBeenCalledExactlyOnceWith({
      channelId, mode: 'draft', text: 'Um gancho.\n\nUm resumo curto.\n\nVeja o post completo em:\nhttps://blog.example.test/pt/artigos/worker-fixture',
    });

    const second = await sql.save('worker-fixture', first.articleId, first.revisionId, 'b'.repeat(64));
    await publish(second);
    const update = await current();
    expect(update).toMatchObject({ status: 'awaiting_approval', providerStatus: null, requiresApproval: true });
    expect(update.eventId).not.toBe(original.eventId);
    expect(update.previewHash).not.toBe(original.previewHash);
    expect(createPost).toHaveBeenCalledTimes(1);
    expect(await sql.approve(update.eventId, channelId, original.previewHash ?? '')).toBe(false);
    await tick();
    expect(createPost).toHaveBeenCalledTimes(1);
    await sql.owner();
    expect(await sql.approve(update.eventId, channelId, update.previewHash ?? '')).toBe(true);
    await tick();
    expect(await current()).toMatchObject({ status: 'draft', providerStatus: 'draft' });
    expect(createPost).toHaveBeenCalledTimes(2);
    expect(createPost).toHaveBeenLastCalledWith({ channelId, mode: 'draft', text: update.previewText });

    const third = await sql.save('worker-fixture', first.articleId, second.revisionId, 'c'.repeat(64));
    await publish(third);
    const ambiguous = await current();
    expect(await sql.approve(ambiguous.eventId, channelId, ambiguous.previewHash ?? '')).toBe(true);
    createPost.mockRejectedValueOnce(new BufferError('unknown_effect'));
    await tick();
    await tick();
    await tick();
    expect(await current()).toMatchObject({ status: 'uncertain', providerStatus: null });
    expect(createPost).toHaveBeenCalledTimes(3);
    expect(getPost).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
    expect(fake.generate).toHaveBeenCalledTimes(3);
    await db.exec('reset role');
    const accepted = info.mock.calls.map(call => JSON.parse(String(call[0])))
      .find(record => record.code === 'BUFFER_DRAFT_ACCEPTED' && record.eventId === original.eventId);
    expect(accepted).toBeDefined();
    expect((await db.query(`select diagnostic_id, run_id, code, stage from public.operational_diagnostics
      where diagnostic_id = $1`, [accepted.diagnosticId])).rows).toEqual([
      { diagnostic_id: accepted.diagnosticId, run_id: accepted.runId, code: 'BUFFER_DRAFT_ACCEPTED', stage: 'distribution.buffer' },
    ]);
    expect((await db.query(`select 1 from public.operational_diagnostics where code = 'BUFFER_PUBLISHED'`)).rows).toEqual([]);
    expect((await db.query(`select state, input_tokens, output_tokens, search_requests
      from public.ai_usage_reservations order by id`)).rows).toEqual(Array.from({ length: 3 }, () =>
      ({ state: 'settled', input_tokens: 10, output_tokens: 6, search_requests: 0 })));
  } finally {
    await db.close();
  }
});
