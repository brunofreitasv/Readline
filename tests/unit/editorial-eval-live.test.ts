import { expect,it,vi } from 'vitest';
import { liveConfig, liveTransport } from '../../evals/live';
import { BudgetExceeded, EvalBudget } from '../../evals/budget';

const env = {GEMINI_API_KEY:'testing',GEMINI_MODEL:'test-model',AI_INPUT_MICROUSD_PER_MILLION:'1000000',
  AI_OUTPUT_MICROUSD_PER_MILLION:'1000000',TAVILY_API_KEY:'test-search',AI_SEARCH_MICROUSD_PER_REQUEST:'1000'};
it('does not accept implicit live spend or missing configuration',()=>{
  expect(()=>liveConfig(undefined,false,env)).toThrow('LIVE_BUDGET_REQUIRED');
  expect(()=>liveConfig('0.05',false,{...env,GEMINI_API_KEY:''})).toThrow('GEMINI_CONFIG_REQUIRED');
  expect(()=>liveConfig('0.05',true,{...env,AI_SEARCH_MICROUSD_PER_REQUEST:undefined})).toThrow('SEARCH_CONFIG_REQUIRED');
  expect(liveConfig('0.05',false,env).rates.searchUsdPerRequest).toBe(0);
});
it('gates before calling transport and bills conservative usage after errors',async()=>{
  const send = vi.fn().mockRejectedValue({status:429});
  const config = liveConfig('0.05',false,env);
  const request = {model:'test-model',contents:'synthetic',config:{maxOutputTokens:8192,systemInstruction:'review'}};
  const refused = new EvalBudget(0.001,config.rates);
  await expect(liveTransport(config,refused,send)(request)).rejects.toBeInstanceOf(BudgetExceeded);
  expect(send).not.toHaveBeenCalled();
  const allowed = new EvalBudget(0.05,config.rates);
  await expect(liveTransport(config,allowed,send)(request)).rejects.toMatchObject({status:429});
  expect(allowed.snapshot()).toMatchObject({unknownUsage:1});
  expect(allowed.snapshot().estimatedUsd).toBeGreaterThan(0);
});
