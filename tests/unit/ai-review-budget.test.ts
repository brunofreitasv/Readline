import { afterEach, expect, it, vi } from 'vitest';
import { estimateUsage, readAiConfig, readReviewSearchKey } from '@/features/ai/budget';

afterEach(() => vi.unstubAllEnvs());
it('allows Gemini without Tavily pricing but never makes unpriced search eligible', () => {
  vi.stubEnv('GEMINI_API_KEY', 'gemini-test');
  vi.stubEnv('GEMINI_MODEL', 'gemini-2.5-flash');
  vi.stubEnv('AI_MONTHLY_BUDGET_MICROUSD', '10000');
  vi.stubEnv('AI_INPUT_MICROUSD_PER_MILLION', '1000000');
  vi.stubEnv('AI_OUTPUT_MICROUSD_PER_MILLION', '1000000');
  vi.stubEnv('TAVILY_API_KEY', 'search-test');
  vi.stubEnv('AI_SEARCH_MICROUSD_PER_REQUEST', '');
  const config = readAiConfig();
  expect(config).toMatchObject({ searchPerRequest: null });
  expect(readReviewSearchKey(config)).toBeUndefined();
  expect(estimateUsage(config!, 'input', false) > BigInt(0)).toBe(true);
  expect(() => estimateUsage(config!, 'input', true)).toThrow('SEARCH_NOT_CONFIGURED');
  vi.stubEnv('AI_SEARCH_MICROUSD_PER_REQUEST', '0');
  expect(readReviewSearchKey(readAiConfig())).toBe('search-test');
});
