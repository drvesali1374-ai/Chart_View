import { GoogleGenAI } from '@google/genai';
import type {
  CandidateDiagnosis,
  CandidateMetrics,
  DiscoveryAiStatus,
  StrategySpec,
} from '../src/types/discovery';
import { ALL_FEATURE_IDS } from '../src/core/discovery/features';
import { validateStrategySpec } from '../src/core/discovery/evaluator';
import { ALL_ARCHETYPES } from '../src/core/discovery/generator';

const GEMINI_MODEL = 'gemini-helium';

export class GeminiResearcherError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 502, code = 'GEMINI_ERROR') {
    super(message);
    this.name = 'GeminiResearcherError';
    this.status = status;
    this.code = code;
  }
}

export function getGeminiAiStatus(): DiscoveryAiStatus {
  const offlineMode = process.env.CHART_VIEW_OFFLINE === '1';
  const configured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 5);
  if (offlineMode) {
    return {
      configured,
      model: GEMINI_MODEL,
      offlineMode: true,
      message: configured
        ? 'حالت آفلاین فعال است؛ کلید سرور تنظیم شده اما در صورت قطع اینترنت از موتور الگوریتمی محلی استفاده کنید.'
        : 'حالت آفلاین فعال است؛ موتور الگوریتمی محلی (local_engine) بدون نیاز به اینترنت و کلید API در دسترس است.',
    };
  }
  return {
    configured,
    model: GEMINI_MODEL,
    offlineMode: false,
    message: configured
      ? `پژوهشگر هوشمند Gemini (${GEMINI_MODEL}) آماده است.`
      : 'کلید GEMINI_API_KEY در متغیرهای سرور تنظیم نشده است. می‌توانید در Settings > Secrets آن را تنظیم کنید یا از حالت الگوریتمی محلی (local_engine) استفاده نمایید.',
  };
}

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiResearcherError(
      'کلید GEMINI_API_KEY روی سرور تنظیم نشده است. لطفاً کلید را در Settings > Secrets تنظیم کنید یا حالت موتور را به الگوریتمی محلی (local_engine) تغییر دهید.',
      503,
      'GEMINI_KEY_MISSING'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function extractGeminiError(err: unknown): GeminiResearcherError {
  if (err instanceof GeminiResearcherError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (/API_KEY_INVALID|401|403|PERMISSION_DENIED/i.test(msg)) {
    return new GeminiResearcherError(
      'کلید GEMINI_API_KEY نامعتبر است یا دسترسی لازم ندارد. لطفاً Settings > Secrets را بررسی کنید.',
      403,
      'GEMINI_AUTH_ERROR'
    );
  }
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return new GeminiResearcherError(
      'سهمیه یا محدودیت نرخ درخواست Gemini به پایان رسیده است (429). کمی صبر کنید یا از موتور محلی استفاده کنید.',
      429,
      'GEMINI_QUOTA'
    );
  }
  return new GeminiResearcherError(
    `خطا در ارتباط با پژوهشگر هوشمند Gemini: ${msg}`,
    502,
    'GEMINI_UPSTREAM_ERROR'
  );
}

const CONDITION_SCHEMA = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: ['leaf', 'group'] },
    feature: { type: 'string', enum: ALL_FEATURE_IDS },
    op: { type: 'string', enum: ['gt', 'gte', 'lt', 'lte', 'cross_above', 'cross_below'] },
    value: { type: 'number' },
    combinator: { type: 'string', enum: ['all', 'any'] },
    conditions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['leaf'] },
          feature: { type: 'string', enum: ALL_FEATURE_IDS },
          op: { type: 'string', enum: ['gt', 'gte', 'lt', 'lte', 'cross_above', 'cross_below'] },
          value: { type: 'number' },
        },
        required: ['type', 'feature', 'op', 'value'],
      },
    },
  },
  required: ['type'],
};

const EXIT_SCHEMA = {
  type: 'object',
  properties: {
    tpAtrMult: { type: ['number', 'null'] },
    slAtrMult: { type: ['number', 'null'] },
    tpPct: { type: ['number', 'null'] },
    slPct: { type: ['number', 'null'] },
    trailingAtrMult: { type: ['number', 'null'] },
    trailingActivateAtrMult: { type: ['number', 'null'] },
    maxHoldBars: { type: ['integer', 'null'] },
    conditionalExit: { type: ['object', 'null'] },
  },
  required: ['tpAtrMult', 'slAtrMult', 'maxHoldBars'],
};

const CANDIDATE_PROPOSAL_SCHEMA = {
  type: 'object',
  properties: {
    proposals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          archetype: { type: 'string', enum: ALL_ARCHETYPES },
          hypothesis: { type: 'string' },
          rationale: { type: 'string' },
          diffSummary: { type: 'string' },
          spec: {
            type: 'object',
            properties: {
              schemaVersion: { type: 'integer' },
              name: { type: 'string' },
              archetype: { type: 'string' },
              description: { type: 'string' },
              directionMode: { type: 'string', enum: ['both', 'long_only', 'short_only'] },
              emaFastPeriod: { type: 'integer' },
              emaSlowPeriod: { type: 'integer' },
              donchianPeriod: { type: 'integer' },
              atrPeriod: { type: 'integer' },
              regimeGate: {
                type: 'string',
                enum: ['any', 'trending', 'ranging', 'low_vol', 'high_vol', 'mid_or_high_vol'],
              },
              noTradeFilter: { type: ['object', 'null'] },
              longEntry: CONDITION_SCHEMA,
              shortEntry: CONDITION_SCHEMA,
              longExit: EXIT_SCHEMA,
              shortExit: EXIT_SCHEMA,
              sizing: {
                type: 'object',
                properties: {
                  mode: { type: 'string', enum: ['fixed_equity_pct', 'atr_risk_pct'] },
                  fixedSizePct: { type: 'number' },
                  riskPerTradePct: { type: 'number' },
                  maxNotionalPct: { type: 'number' },
                  cooldownBars: { type: 'integer' },
                  allowReverse: { type: 'boolean' },
                  maxDailyTrades: { type: ['integer', 'null'] },
                },
                required: ['mode', 'fixedSizePct', 'riskPerTradePct', 'maxNotionalPct', 'cooldownBars', 'allowReverse'],
              },
              feeBpsPerSide: { type: 'number' },
              slippageBpsPerSide: { type: 'number' },
            },
            required: [
              'schemaVersion',
              'name',
              'archetype',
              'description',
              'directionMode',
              'emaFastPeriod',
              'emaSlowPeriod',
              'donchianPeriod',
              'atrPeriod',
              'regimeGate',
              'longEntry',
              'shortEntry',
              'longExit',
              'shortExit',
              'sizing',
              'feeBpsPerSide',
              'slippageBpsPerSide',
            ],
          },
        },
        required: ['name', 'archetype', 'hypothesis', 'rationale', 'spec'],
      },
    },
  },
  required: ['proposals'],
};

export interface GeminiCandidateProposal {
  name: string;
  hypothesis: string;
  rationale: string;
  diffSummary: string;
  spec: StrategySpec;
}

function normalizeGeminiProposals(
  rawText: string | undefined,
  feeBpsPerSide: number,
  slippageBpsPerSide: number,
  allowOrderflow: boolean
): GeminiCandidateProposal[] {
  if (!rawText || !rawText.trim()) {
    throw new GeminiResearcherError('پاسخ خالی از پژوهشگر هوشمند Gemini دریافت شد.');
  }
  let parsed: { proposals?: Array<Record<string, unknown>> };
  try {
    parsed = JSON.parse(rawText.trim()) as { proposals?: Array<Record<string, unknown>> };
  } catch {
    throw new GeminiResearcherError('خروجی JSON پژوهشگر Gemini قابل تجزیه نبود.');
  }
  const items = Array.isArray(parsed.proposals) ? parsed.proposals : [];
  const accepted: GeminiCandidateProposal[] = [];

  for (const item of items) {
    const rawSpec = (item.spec ?? {}) as Record<string, unknown>;
    const patchedSpec = {
      ...rawSpec,
      schemaVersion: 1,
      name: String(item.name ?? rawSpec.name ?? 'ایده Gemini'),
      description: String(item.hypothesis ?? rawSpec.description ?? ''),
      feeBpsPerSide,
      slippageBpsPerSide,
      noTradeFilter: rawSpec.noTradeFilter ?? null,
      longExit: {
        tpPct: null,
        slPct: null,
        trailingAtrMult: null,
        trailingActivateAtrMult: null,
        conditionalExit: null,
        ...((rawSpec.longExit as Record<string, unknown>) ?? {}),
      },
      shortExit: {
        tpPct: null,
        slPct: null,
        trailingAtrMult: null,
        trailingActivateAtrMult: null,
        conditionalExit: null,
        ...((rawSpec.shortExit as Record<string, unknown>) ?? {}),
      },
      sizing: {
        maxDailyTrades: null,
        ...((rawSpec.sizing as Record<string, unknown>) ?? {}),
      },
    };

    const check = validateStrategySpec(patchedSpec);
    if (!check.valid || !check.spec) {
      continue;
    }
    const specJson = JSON.stringify(check.spec);
    if (!allowOrderflow && /takerImbalance/.test(specJson)) {
      continue;
    }
    accepted.push({
      name: String(item.name ?? check.spec.name).slice(0, 80),
      hypothesis: String(item.hypothesis ?? check.spec.description).slice(0, 400),
      rationale: String(item.rationale ?? 'پیشنهاد ساختاریافته Gemini').slice(0, 400),
      diffSummary: String(item.diffSummary ?? 'معماری جدید پیشنهادی Gemini').slice(0, 260),
      spec: check.spec,
    });
  }

  if (accepted.length === 0) {
    throw new GeminiResearcherError(
      'پیشنهادهای بازگشتی Gemini با طرحواره امن StrategySpec سازگار نبودند.',
      502,
      'GEMINI_INVALID_SPEC'
    );
  }
  return accepted;
}

export async function generateStrategiesWithGemini(input: {
  count: number;
  symbol: string;
  timeframe: string;
  allowOrderflow: boolean;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  memorySummary: string;
}): Promise<GeminiCandidateProposal[]> {
  const ai = getClient();
  const allowedFeatures = input.allowOrderflow
    ? ALL_FEATURE_IDS
    : ALL_FEATURE_IDS.filter((f) => !f.startsWith('takerImbalance'));

  const systemInstruction = `You are a quantitative trading researcher generating SAFE declarative JSON StrategySpec blueprints for crypto futures (${input.symbol} ${input.timeframe}).
Never output executable code. Only use features from the exact allowlist.
Write name, hypothesis, rationale, and diffSummary in clear, natural Persian (Farsi).
Always propose genuinely diverse trading mechanisms (not minor tweaks of the same idea).
Keep thresholds realistic so each strategy produces 20 to 150 trades over 2000-5000 candles.`;

  const prompt = `Generate exactly ${Math.max(1, Math.min(4, input.count))} distinct StrategySpec proposals.
Allowed features: ${allowedFeatures.join(', ')}.
${input.allowOrderflow ? 'Native orderflow features (takerImbalance*) ARE available.' : 'Do NOT use takerImbalance* features (dataset is ohlcv_only).'}
Prior experiment memory (avoid repeating failed ideas):
${input.memorySummary || 'No prior runs yet.'}`;

  try {
    const interaction = await ai.interactions.create({
      model: GEMINI_MODEL,
      system_instruction: systemInstruction,
      input: prompt,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: CANDIDATE_PROPOSAL_SCHEMA,
      },
    });
    return normalizeGeminiProposals(
      interaction.output_text,
      input.feeBpsPerSide,
      input.slippageBpsPerSide,
      input.allowOrderflow
    );
  } catch (err) {
    throw extractGeminiError(err);
  }
}

export async function mutateStrategyWithGemini(input: {
  parentName: string;
  parentSpec: StrategySpec;
  metrics: CandidateMetrics;
  diagnosis: CandidateDiagnosis;
  allowOrderflow: boolean;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  generation: number;
}): Promise<GeminiCandidateProposal> {
  const ai = getClient();
  const allowedFeatures = input.allowOrderflow
    ? ALL_FEATURE_IDS
    : ALL_FEATURE_IDS.filter((f) => !f.startsWith('takerImbalance'));

  const systemInstruction = `You are a quantitative trading researcher performing a targeted structural mutation of a candidate StrategySpec (generation ${input.generation}).
Diagnose the real weaknesses from backtest metrics and propose ONE genuinely improved child StrategySpec JSON.
Explain name, hypothesis, rationale, and diffSummary in Persian (Farsi).
Use ONLY features from the allowlist. Never output executable code.`;

  const prompt = `Parent: ${input.parentName}
Spec: ${JSON.stringify(input.parentSpec)}
Metrics (Discovery): return=${input.metrics.netReturnPct}%, PF=${input.metrics.profitFactor}, expR=${input.metrics.expectancyR}, DD=${input.metrics.maxDrawdownPct}%, trades=${input.metrics.tradeCount}, blockStability=${input.metrics.blockStabilityPct}%, feeDrag=${input.metrics.feeDragPctOfGross}%
Long: ${input.metrics.longStats.netProfitPct}% (${input.metrics.longStats.tradeCount} trades), Short: ${input.metrics.shortStats.netProfitPct}% (${input.metrics.shortStats.tradeCount} trades)
Diagnosis: ${input.diagnosis.summary}
Weaknesses: ${input.diagnosis.weaknesses.map((w) => `${w.code}: ${w.evidence}`).join('; ')}
Allowed features: ${allowedFeatures.join(', ')}
Return JSON object with "proposals" array containing exactly 1 evolved StrategySpec.`;

  try {
    const interaction = await ai.interactions.create({
      model: GEMINI_MODEL,
      system_instruction: systemInstruction,
      input: prompt,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: CANDIDATE_PROPOSAL_SCHEMA,
      },
    });
    const list = normalizeGeminiProposals(
      interaction.output_text,
      input.feeBpsPerSide,
      input.slippageBpsPerSide,
      input.allowOrderflow
    );
    return list[0];
  } catch (err) {
    throw extractGeminiError(err);
  }
}
