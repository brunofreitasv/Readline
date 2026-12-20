type Rates = { inputUsdPerMillion: number; outputUsdPerMillion: number; searchUsdPerRequest: number };
type TokenUsage = { inputTokens: number; outputTokens: number };

const precision = 18;
const usdScale = 10 ** precision;

function validUsd(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

// Convert the supplied decimal to fixed-point units. Round caps down and
// prices up, so inconsistent floating-point sums cannot authorize overspend.
function units(value: number, decimals: number, roundUp: boolean): bigint {
  const [coefficient, exponent = '0'] = String(value).split('e');
  const [integer, fraction = ''] = coefficient.split('.');
  const digits = BigInt(integer + fraction);
  const power = decimals + Number(exponent) - fraction.length;
  if (power >= 0) return digits * BigInt(10) ** BigInt(power);
  const divisor = BigInt(10) ** BigInt(-power);
  return digits / divisor + BigInt(roundUp && digits % divisor !== BigInt(0));
}

function tokenCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export class BudgetExceeded extends Error {
  constructor() {
    super('EVAL_BUDGET_EXCEEDED');
    this.name = 'BudgetExceeded';
  }
}

export class EvalBudget {
  private readonly cap: bigint;
  private readonly inputPrice: bigint;
  private readonly outputPrice: bigint;
  private readonly searchPrice: bigint;
  private held = BigInt(0);
  private spent = BigInt(0);
  private overrun = false;
  private inputTokens = 0;
  private outputTokens = 0;
  private searchRequests = 0;
  private unknownUsage = 0;

  constructor(maxUsd: number, rates: Rates) {
    if (!validUsd(maxUsd)) throw new Error('INVALID_EVAL_BUDGET');
    this.cap = units(maxUsd, precision, false);
    if (this.cap === BigInt(0)) throw new Error('INVALID_EVAL_BUDGET');
    if (![rates.inputUsdPerMillion, rates.outputUsdPerMillion, rates.searchUsdPerRequest].every(validUsd)) {
      throw new Error('INVALID_EVAL_RATES');
    }
    this.inputPrice = units(rates.inputUsdPerMillion, precision - 6, true);
    this.outputPrice = units(rates.outputUsdPerMillion, precision - 6, true);
    this.searchPrice = units(rates.searchUsdPerRequest, precision, true);
  }

  private tokenCost(input: number, output: number): bigint {
    return BigInt(input) * this.inputPrice + BigInt(output) * this.outputPrice;
  }

  private reserve(cost: bigint): void {
    if (this.overrun || this.spent + this.held + cost > this.cap) throw new BudgetExceeded();
    this.held += cost;
  }

  async gemini<T>(inputCeiling: number, outputCeiling: number, call: () => Promise<T>,
    readUsage: (response: T) => TokenUsage | null): Promise<T> {
    if (![inputCeiling, outputCeiling].every(n => tokenCount(n) && n > 0)) {
      throw new Error('INVALID_EVAL_TOKEN_CEILING');
    }
    const reserved = this.tokenCost(inputCeiling, outputCeiling);
    this.reserve(reserved);
    let usage: TokenUsage | null = null;
    try {
      const response = await call();
      try {
        const candidate = readUsage(response);
        if (candidate && tokenCount(candidate.inputTokens) && candidate.inputTokens > 0
          && tokenCount(candidate.outputTokens)) usage = candidate;
      } catch {
        // Keep the conservative estimate if billing metadata cannot be read.
      }
      return response;
    } finally {
      this.held -= reserved;
      if (usage) {
        this.inputTokens += usage.inputTokens;
        this.outputTokens += usage.outputTokens;
        this.spent += this.tokenCost(usage.inputTokens, usage.outputTokens);
        if (usage.inputTokens > inputCeiling || usage.outputTokens > outputCeiling) this.overrun = true;
      } else {
        this.unknownUsage += 1;
        this.spent += reserved;
      }
    }
  }

  async search<T>(call: () => Promise<T>): Promise<T> {
    this.reserve(this.searchPrice);
    this.held -= this.searchPrice;
    this.spent += this.searchPrice;
    this.searchRequests += 1;
    return call();
  }

  snapshot() {
    return { estimatedUsd: Number(this.spent) / usdScale, inputTokens: this.inputTokens,
      outputTokens: this.outputTokens, searchRequests: this.searchRequests, unknownUsage: this.unknownUsage };
  }
}
