import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as language from '@/features/interface-language/service';
import * as actions from '@/features/interface-language/actions';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), maybeSingle: vi.fn(), owner: vi.fn(), sameOrigin: vi.fn(), revalidate: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
vi.mock('@/lib/security/same-origin', () => ({ isSameOriginRequest: mocks.sameOrigin }));
vi.mock('@/features/auth/owner', () => ({ requireOwner: mocks.owner }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: () => ({ select: () => ({ maybeSingle: mocks.maybeSingle }) }),
    rpc: mocks.rpc,
  }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.sameOrigin.mockResolvedValue(true);
  mocks.owner.mockResolvedValue({ id: 'owner' });
});

describe('interface language', () => {
  it('reads the saved English preference, without using content locale', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: { locale: 'en' }, error: null });
    expect(await language.getInterfaceLocale()).toBe('en');
  });

  it('falls back to Portuguese when the migration is not installed', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: { code: '42P01' } });
    expect(await language.getInterfaceLocale()).toBe('pt');
  });

  it('refreshes the shared layout after a valid change', async () => {
    mocks.rpc.mockResolvedValue({ data: 'en', error: null });
    expect(await actions.saveInterfaceLocale('pt', 'en')).toEqual({ ok: true, locale: 'en' });
    expect(mocks.revalidate).toHaveBeenCalledWith('/', 'layout');
  });

  it('does not mutate the preference on cross-origin requests or invalid input', async () => {
    mocks.sameOrigin.mockResolvedValueOnce(false);
    expect(await actions.saveInterfaceLocale('pt', 'en')).toEqual({ ok: false, code: 'UNAUTHORIZED' });
    expect(await actions.saveInterfaceLocale('pt', 'fr')).toEqual({ ok: false, code: 'INVALID' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('reports a stale write without changing the rendered configuration', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PT409' } });
    expect(await actions.saveInterfaceLocale('pt', 'en')).toEqual({ ok: false, code: 'STALE' });
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
});
