import 'server-only';

import { createAdminClient } from '@/lib/supabase/admin';
import { REVIEW_LIMITS, type Usage } from './contracts';

const million = BigInt(1_000_000);
const pgBigIntMax = BigInt('9223372036854775807');

export type AiConfig = {
  apiKey: string;
  model: string;
  monthly: bigint;
  inputPerMillion: bigint;
  outputPerMillion: bigint;
  searchPerRequest: bigint | null;
};

function configuredRate(value: string | undefined): bigint | null {
  if (!value || !/^\d{1,19}$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= pgBigIntMax ? parsed : null;
}

export function readAiConfig(): AiConfig | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = process.env.GEMINI_MODEL?.trim();
  const monthly = configuredRate(process.env.AI_MONTHLY_BUDGET_MICROUSD);
  const inputPerMillion = configuredRate(process.env.AI_INPUT_MICROUSD_PER_MILLION);
  const outputPerMillion = configuredRate(process.env.AI_OUTPUT_MICROUSD_PER_MILLION);
  const searchPerRequest = configuredRate(process.env.AI_SEARCH_MICROUSD_PER_REQUEST);
  if (!apiKey || !model || !/^gemini-\d+(?:\.\d+)?-flash(?:-lite)?(?:-\d{3})?$/.test(model)
    || !monthly || inputPerMillion === null || outputPerMillion === null) return null;
  return { apiKey, model, monthly, inputPerMillion, outputPerMillion, searchPerRequest };
}

// An unpriced optional search service must not block metered Gemini text work.
export function readReviewSearchKey(config: AiConfig | null): string | undefined {
  return config && config.searchPerRequest !== null ? process.env.TAVILY_API_KEY?.trim() || undefined : undefined;
}

function cost(config: AiConfig, inputTokens: bigint, outputTokens: bigint, searchRequests: bigint): bigint {
  if (searchRequests > BigInt(0) && config.searchPerRequest === null) throw new Error('SEARCH_NOT_CONFIGURED');
  const tokens = inputTokens * config.inputPerMillion + outputTokens * config.outputPerMillion;
  return (tokens + million - BigInt(1)) / million + searchRequests * (config.searchPerRequest ?? BigInt(0));
}

export function estimateUsage(config: AiConfig, serializedInput: string, groundsOnSearch: boolean): bigint {
  const inputTokens = BigInt(Buffer.byteLength(serializedInput, 'utf8') + 8192);
  const searchRequests = BigInt(Number(groundsOnSearch));
  return cost(config, inputTokens, BigInt(REVIEW_LIMITS.outputTokens * 2), searchRequests);
}

export function actualUsage(config: AiConfig, usage: Usage): bigint {
  return cost(config, BigInt(usage.inputTokens), BigInt(usage.outputTokens), BigInt(usage.searchRequests));
}

export async function reserveUsage(jobId: string, attemptKey: string, estimatedMicrousd: bigint,
  config: AiConfig | null = readAiConfig()): Promise<string> {
  if (!config) throw new Error('AI_DISABLED');
  const { data, error } = await createAdminClient().rpc('reserve_ai_usage', {
    p_job_id: jobId, p_attempt_key: attemptKey, p_estimated_microusd: estimatedMicrousd.toString(),
    p_month_limit_microusd: config.monthly.toString(),
  });
  if (error || typeof data !== 'string') throw new Error(error?.message ?? 'BUDGET_RESERVATION_FAILED');
  return data;
}

export async function settleUsage(reservationId: string, actualMicrousd: bigint | null, usage?: Usage): Promise<void> {
  const client = createAdminClient();
  const data = {
    p_reservation_id: reservationId, p_actual_microusd: actualMicrousd?.toString() ?? null,
  };
  const { error } = usage && actualMicrousd !== null
    ? await client.rpc('settle_metered_ai_usage', { ...data, p_input_tokens: usage.inputTokens,
      p_output_tokens: usage.outputTokens, p_search_requests: usage.searchRequests })
    : await client.rpc('settle_ai_usage', data);
  if (error) throw new Error(error.message);
}
