import { describe, expect, it, vi } from 'vitest';
import { BudgetExceeded, EvalBudget } from '../../evals/budget';

const rates = { inputUsdPerMillion: 1, outputUsdPerMillion: 2, searchUsdPerRequest: 0.001 };
const known = { inputTokens: 50, outputTokens: 10 };
const usage = (value: typeof known) => value;

describe('editorial eval live budget', () => {
  it('reserves before transport and releases only the unused part on settlement', async () => {
    const budget = new EvalBudget(0.0003, rates);
    const call = vi.fn(async () => known);
    await expect(budget.gemini(200, 60, call, usage)).rejects.toBeInstanceOf(BudgetExceeded);
    expect(call).not.toHaveBeenCalled();
    await expect(budget.gemini(100, 100, call, usage)).resolves.toEqual(known);
    expect(budget.snapshot()).toEqual({
      estimatedUsd: 0.00007, inputTokens: 50, outputTokens: 10, searchRequests: 0, unknownUsage: 0,
    });
    await expect(budget.gemini(100, 65, call, usage)).resolves.toEqual(known);
  });

  it('does not allow overlapping calls to spend the same reservation', async () => {
    const budget = new EvalBudget(0.0003, rates);
    let settle!: (value: typeof known) => void;
    const first = budget.gemini(100, 100, () => new Promise<typeof known>(resolve => { settle = resolve; }), usage);
    const second = vi.fn(async () => known);
    await expect(budget.gemini(100, 100, second, usage)).rejects.toBeInstanceOf(BudgetExceeded);
    expect(second).not.toHaveBeenCalled();
    settle(known);
    await first;
  });

  it('retains estimated reservation on failures or missing or invalid usage', async () => {
    const budget = new EvalBudget(0.001, rates);
    const denied = Object.assign(new Error('rate-limited'), { status: 429 });
    await expect(budget.gemini(100, 100, async () => { throw denied; }, () => null)).rejects.toBe(denied);
    await budget.gemini(100, 100, async () => known, () => null);
    await budget.gemini(100, 100, async () => known, () => ({ inputTokens: -1, outputTokens: 1 }));
    expect(budget.snapshot()).toEqual({
      estimatedUsd: 0.0009, inputTokens: 0, outputTokens: 0, searchRequests: 0, unknownUsage: 3,
    });
    await expect(budget.gemini(100, 100, async () => known, usage)).rejects.toBeInstanceOf(BudgetExceeded);
  });

  it('records usage beyond the reservation, returns the result, and prevents further calls', async () => {
    const budget = new EvalBudget(0.01, rates);
    const above = { inputTokens: 100, outputTokens: 101 };
    await expect(budget.gemini(100, 100, async () => above, usage)).resolves.toEqual(above);
    expect(budget.snapshot().estimatedUsd).toBe(0.000302);
    await expect(budget.search(async () => [])).rejects.toBeInstanceOf(BudgetExceeded);
  });

  it('charges each search attempt including failures, without counting unstarted calls', async () => {
    const budget = new EvalBudget(0.002, rates);
    await expect(budget.search(async () => { throw new Error('timeout'); })).rejects.toThrow('timeout');
    await expect(budget.search(async () => [1])).resolves.toEqual([1]);
    const call = vi.fn();
    await expect(budget.search(call)).rejects.toBeInstanceOf(BudgetExceeded);
    expect(call).not.toHaveBeenCalled();
    expect(budget.snapshot()).toEqual({
      estimatedUsd: 0.002, inputTokens: 0, outputTokens: 0, searchRequests: 2, unknownUsage: 0,
    });
  });

  it('accepts explicit free-tier rates but rejects malformed budget, rates and ceilings', async () => {
    expect(() => new EvalBudget(NaN, rates)).toThrow('INVALID_EVAL_BUDGET');
    expect(() => new EvalBudget(0, rates)).toThrow('INVALID_EVAL_BUDGET');
    expect(() => new EvalBudget(1, { ...rates, inputUsdPerMillion: -1 })).toThrow('INVALID_EVAL_RATES');
    const free = new EvalBudget(0.001, { inputUsdPerMillion: 0, outputUsdPerMillion: 0, searchUsdPerRequest: 0 });
    const call = vi.fn(async () => known);
    await expect(free.gemini(0, 10, call, usage)).rejects.toThrow('INVALID_EVAL_TOKEN_CEILING');
    expect(call).not.toHaveBeenCalled();
    await expect(free.gemini(100, 10, call, usage)).resolves.toEqual(known);
    expect(free.snapshot().estimatedUsd).toBe(0);
  });
});
