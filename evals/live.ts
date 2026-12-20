import { GoogleGenAI } from '@google/genai';
import { previewOutputTokens, type GeminiTransport } from '@/features/ai/gemini';
import { searchCommunity } from '@/features/ai/search';
import type { EvalBudget } from './budget';

export function liveConfig(cap:string|undefined, liveSearch:boolean, env:Record<string,string | undefined>=process.env) {
  if (!cap || !/^\d+(?:\.\d{1,12})?$/.test(cap) || Number(cap)<=0
    || !Number.isFinite(Number(cap))) throw new Error('LIVE_BUDGET_REQUIRED');
  const apiKey = env.GEMINI_API_KEY?.trim();
  const model = env.GEMINI_MODEL?.trim();
  if (!apiKey || !model || !/^[\w./-]{1,100}$/.test(model)) throw new Error('GEMINI_CONFIG_REQUIRED');
  const rate = (value?:string) => value && /^\d{1,15}$/.test(value) ? Number(value)/1_000_000 : null;
  const inputUsdPerMillion = rate(env.AI_INPUT_MICROUSD_PER_MILLION);
  const outputUsdPerMillion = rate(env.AI_OUTPUT_MICROUSD_PER_MILLION);
  if (inputUsdPerMillion===null || outputUsdPerMillion===null) throw new Error('GEMINI_PRICING_REQUIRED');
  const searchKey = liveSearch ? env.TAVILY_API_KEY?.trim() : undefined;
  const searchPrice = liveSearch ? rate(env.AI_SEARCH_MICROUSD_PER_REQUEST) : 0;
  if (liveSearch && (!searchKey || searchPrice===null)) throw new Error('SEARCH_CONFIG_REQUIRED');
  return {apiKey,model,maxUsd:Number(cap),searchKey,rates:{inputUsdPerMillion,outputUsdPerMillion,searchUsdPerRequest:searchPrice ?? 0}};
}
type LiveConfig = ReturnType<typeof liveConfig>;

export function liveTransport(config:LiveConfig,budget:EvalBudget,send?:GeminiTransport):GeminiTransport {
  const client = send ? undefined : new GoogleGenAI({apiKey:config.apiKey,vertexai:false,
    httpOptions:{baseUrl:'https://generativelanguage.googleapis.com',retryOptions:{attempts:1}}});
  return async request => {
    const {maxOutputTokens,systemInstruction,responseJsonSchema} = request.config ?? {};
    if (!maxOutputTokens) throw new Error('UNBOUNDED_GEMINI_REQUEST');
    const bytes = Buffer.byteLength(JSON.stringify([request.contents,systemInstruction,responseJsonSchema]),'utf8');
    // Allow system framing and reserve output separately for reasoning tokens,
    // following the conservative production estimate; actual usage is settled.
    return budget.gemini(bytes+8192,maxOutputTokens*2,
      ()=>send ? send(request) : client!.models.generateContent(request),
      response=>response.usageMetadata ? {
        inputTokens:response.usageMetadata.promptTokenCount ?? 0,
        outputTokens:previewOutputTokens(response.usageMetadata,Boolean(response.text)),
      } : null);
  };
}
export function liveLookup(config:LiveConfig,budget:EvalBudget,search=searchCommunity) {
  if (!config.searchKey) throw new Error('SEARCH_CONFIG_REQUIRED');
  const key = config.searchKey;
  return (query:string)=>budget.search(()=>search(query,key,AbortSignal.timeout(10_000)));
}
