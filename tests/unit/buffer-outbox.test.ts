import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runPublicationOutbox } from '@/features/distribution/outbox';

const fakes = vi.hoisted(() => ({
  recover: vi.fn(), due: vi.fn(), preview: vi.fn(), dispatch: vi.fn(), reconcile: vi.fn(), health: vi.fn(),
}));
vi.mock('@/features/distribution/repository', () => ({ recoverBufferWork: fakes.recover, bufferWorkDue: fakes.due }));
vi.mock('@/features/distribution/preview', () => ({ runNextDistributionPreview: fakes.preview }));
vi.mock('@/features/distribution/worker', () => ({
  dispatchNextBufferDestination: fakes.dispatch, reconcileNextBufferPost: fakes.reconcile, refreshBufferHealth: fakes.health,
}));

describe('distribution worker ticks', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('BUFFER_API_KEY', 'fixture-key-not-used');
    vi.stubEnv('BUFFER_LIVE_ENABLED', 'true');
    vi.stubEnv('APP_ENV', 'preview');
    vi.stubEnv('BUFFER_ALLOW_LOCAL_LIVE', undefined);
    fakes.due.mockResolvedValue(true);
    fakes.recover.mockResolvedValue(0);
    fakes.preview.mockResolvedValue({ processed: false });
    fakes.dispatch.mockResolvedValue(false);
    fakes.reconcile.mockResolvedValue(false);
    fakes.health.mockResolvedValue(false);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('still recovers expired arms without a key but does not run Gemini or Buffer', async () => {
    vi.stubEnv('BUFFER_API_KEY', '');
    fakes.recover.mockResolvedValueOnce(1);
    expect(await runPublicationOutbox()).toEqual({ processed: true });
    expect(fakes.recover).toHaveBeenCalledOnce();
    expect(fakes.preview).not.toHaveBeenCalled();
    expect(fakes.dispatch).not.toHaveBeenCalled();
    expect(fakes.reconcile).not.toHaveBeenCalled();
    expect(fakes.health).not.toHaveBeenCalled();
  });

  it('does no provider or preview work at idle', async () => {
    fakes.due.mockResolvedValueOnce(false);
    expect(await runPublicationOutbox()).toEqual({ processed: false });
    expect(fakes.preview).not.toHaveBeenCalled();
    expect(fakes.dispatch).not.toHaveBeenCalled();
    expect(fakes.reconcile).not.toHaveBeenCalled();
    expect(fakes.health).not.toHaveBeenCalled();
  });

  it.each([
    { env: 'production', runtime: 'production', enabled: 'true', local: undefined, mode: 'live' },
    { env: 'production', runtime: 'production', enabled: 'false', local: undefined, mode: 'draft' },
    { env: 'development', runtime: 'development', enabled: 'true', local: undefined, mode: 'draft' },
    { env: 'development', runtime: 'development', enabled: 'true', local: 'true', mode: 'live' },
    { env: 'preview', runtime: 'production', enabled: 'true', local: 'true', mode: 'draft' },
    { env: undefined, runtime: 'production', enabled: 'true', local: undefined, mode: 'draft' },
  ])('bounds work per tick in $env/$enabled using $mode only', async ({ env, runtime, enabled, local, mode }) => {
    vi.stubEnv('APP_ENV', env);
    vi.stubEnv('NODE_ENV', runtime);
    vi.stubEnv('BUFFER_ALLOW_LOCAL_LIVE', local);
    vi.stubEnv('BUFFER_LIVE_ENABLED', enabled);
    fakes.reconcile.mockResolvedValueOnce(true);
    expect(await runPublicationOutbox()).toEqual({ processed: true });
    expect(fakes.preview).toHaveBeenCalledExactlyOnceWith(mode);
    for (const call of [fakes.dispatch, fakes.reconcile, fakes.health]) {
      expect(call).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode }), expect.anything(), expect.anything());
    }
  });

  it('does not attempt any other provider slots after a provider rate limit on the same tick', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 429 }));
    vi.stubGlobal('fetch', fetch);
    fakes.dispatch.mockImplementationOnce(async (_config, _gateway, client) => {
      await client.discover().catch(() => undefined);
      return true;
    });
    expect(await runPublicationOutbox()).toEqual({ processed: true });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fakes.reconcile).not.toHaveBeenCalled();
    expect(fakes.health).not.toHaveBeenCalled();
    expect(fakes.preview).toHaveBeenCalledOnce();
  });

  it('isolates preview and receipt failures while retaining the status/health slots', async () => {
    fakes.preview.mockRejectedValueOnce(new Error('fixture preview failure'));
    fakes.dispatch.mockRejectedValueOnce(new Error('fixture DB failure'));
    await expect(runPublicationOutbox()).rejects.toThrow('BUFFER_WORKER_FAILED');
    expect(fakes.reconcile).toHaveBeenCalledOnce();
    expect(fakes.health).toHaveBeenCalledOnce();
  });
});
