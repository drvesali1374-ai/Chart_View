import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  CandidateDiagnosis,
  CandidateMetrics,
  DiscoveryAiStatus,
  StrategySpec,
} from '../src/types/discovery';
import { ORDERFLOW_NATIVE_FEATURES } from '../src/types/discovery';
import { ALL_FEATURE_IDS } from '../src/core/discovery/features';
import { getSpecReferencedFeatures, validateStrategySpec } from '../src/core/discovery/evaluator';
import { ALL_ARCHETYPES } from '../src/core/discovery/generator';
import { getAppMeta, getDb, runInTransaction, setAppMeta } from './db';

const GEMINI_MODEL = 'gemini-helium';
const MAX_GEMINI_CALLS_PER_WINDOW = 6;
const BUDGET_WINDOW_MS = 60 * 60 * 1000;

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

function readBudgetState(): { used: number; remaining: number; windowStart: number } {
  const now = Date.now();
  try {
    const startRaw = Number(getAppMeta('gemini_calls_window_start') ?? 0);
    const usedRaw = Number(getAppMeta('gemini_calls_used') ?? 0);
    if (!Number.isFinite(startRaw) || startRaw <= 0 || now - startRaw > BUDGET_WINDOW_MS) {
      return { used: 0, remaining: MAX_GEMINI_CALLS_PER_WINDOW, windowStart: now };
    }
    const used = Math.max(0, Math.round(usedRaw));
    return {
      used,
      remaining: Math.max(0, MAX_GEMINI_CALLS_PER_WINDOW - used),
      windowStart: startRaw,
    };
  } catch {
    return { used: 0, remaining: MAX_GEMINI_CALLS_PER_WINDOW, windowStart: now };
  }
}

function incrementBudgetUsage(): void {
  const now = Date.now();
  const state = readBudgetState();
  setAppMeta('gemini_calls_window_start', String(state.used === 0 ? now : state.windowStart));
  setAppMeta('gemini_calls_used', String(state.used + 1));
}

function countGeminiCacheEntries(): number {
  try {
    const db = getDb();
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM gemini_cache').get() as { cnt: number } | undefined;
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  }
}

function getCachedProposals(cacheKey: string): GeminiCandidateProposal[] | null {
  try {
    const db = getDb();
    const row = db
      .prepare('SELECT response_json FROM gemini_cache WHERE cache_key = ?')
      .get(cacheKey) as { response_json: string } | undefined;
    if (!row?.response_json) return null;
    const parsed = JSON.parse(row.response_json) as GeminiCandidateProposal[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function saveCachedProposals(cacheKey: string, kind: string, proposals: GeminiCandidateProposal[]): void {
  try {
    runInTransaction((db) => {
      db.prepare(
        `INSERT INTO gemini_cache (cache_key, kind, response_json, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           response_json = excluded.response_json,
           created_at = excluded.created_at`
      ).run(cacheKey, kind, JSON.stringify(proposals), Date.now());
    });
  } catch {
    // Cache write error should not block caller if live response succeeded
  }
}

function buildPromptCacheKey(kind: string, payload: unknown): string {
  return crypto
    .createHash('sha256')
    .update(`${kind}::${GEMINI_MODEL}::${JSON.stringify(payload)}`)
    .digest('hex');
}

export function getGeminiAiStatus(): DiscoveryAiStatus {
  const offlineMode = process.env.CHART_VIEW_OFFLINE === '1';
  const configured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 5);
  const budget = readBudgetState();
  const cacheEntries = countGeminiCacheEntries();

  if (offlineMode) {
    return {
      configured,
      model: GEMINI_MODEL,
      offlineMode: true,
      cacheEntries,
      callsRemainingSessionBudget: budget.remaining,
      message: configured
        ? 'حالت آفلاین فعال است؛ کلید سرور تنظیم شده اما موتور پیش‌فرض مستقل و محلی (local_engine) است.'
        : 'حالت آفلاین فعال است؛ موتور الگوریتمی محلی (local_engine) بدون نیاز به اینترنت و کلید API در دسترس است.',
    };
  }
  return {
    configured,
    model: GEMINI_MODEL,
    offlineMode: false,
    cacheEntries,
    callsRemainingSessionBudget: budget.remaining,
    message: configured
      ? `دستیار اختیاری Gemini (${GEMINI_MODEL}) آماده است | باقی‌مانده سهمیه ساعتی: ${budget.remaining}/${MAX_GEMINI_CALLS_PER_WINDOW} | کش محلی: ${cacheEntries}`
      : 'کلید GEMINI_API_KEY روی سرور تنظیم نشده است. موتور الگوریتمی محلی (local_engine) به‌صورت کامل و مستقل آماده کار است.',
  };
}

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiResearcherError(
      'کلید GEMINI_API_KEY روی سرور تنظیم نشده است. لطفاً کلید را در Settings > Secrets تنظیم کنید یا از موتور الگوریتمی محلی (local_engine) استفاده نمایید.',
      503,
      'GEMINI_KEY_MISSING'
    );
  }
  const budget = readBudgetState();
  if (budget.remaining <= 0) {
    throw new GeminiResearcherError(
      `سقف مصرف ایمن تماس با Gemini (${MAX_GEMINI_CALLS_PER_WINDOW} فراخوانی در ساعت) پر شده است. از نتایج کش یا موتور محلی مستقل استفاده کنید.`,
      429,
      'GEMINI_BUDGET_EXCEEDED'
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
    `خطا در ارتباط با دستیار اختیاری Gemini: ${msg}`,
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
    tpMode: { type: 'string', enum: ['atr', 'pct', 'none'] },
    slMode: { type: 'string', enum: ['atr', 'pct', 'none'] },
    tpAtrMult: { type: ['number', 'null'] },
    slAtrMult: { type: ['number', 'null'] },
    tpPct: { type: ['number', 'null'] },
    slPct: { type: ['number', 'null'] },
    breakevenTriggerAtrMult: { type: ['number', 'null'] },
    breakevenOffsetAtrMult: { type: ['number', 'null'] },
    partialTpAtrMult: { type: ['number', 'null'] },
    partialTpClosePct: { type: ['number', 'null'] },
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
              longSetup: { type: ['object', 'null'] },
              shortSetup: { type: ['object', 'null'] },
              setupValidBars: { type: ['integer', 'null'] },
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
    throw new GeminiResearcherError('پاسخ خالی از دستیار Gemini دریافت شد.');
  }
  let parsed: { proposals?: Array<Record<string, unknown>> };
  try {
    parsed = JSON.parse(rawText.trim()) as { proposals?: Array<Record<string, unknown>> };
  } catch {
    throw new GeminiResearcherError('خروجی JSON دستیار Gemini قابل تجزیه نبود.');
  }
  const items = Array.isArray(parsed.proposals) ? parsed.proposals : [];
  const accepted: GeminiCandidateProposal[] = [];

  for (const item of items) {
    const rawSpec = (item.spec ?? {}) as Record<string, unknown>;
    const patchedSpec = {
      ...rawSpec,
      schemaVersion: 2,
      name: String(item.name ?? rawSpec.name ?? 'ایده Gemini'),
      description: String(item.hypothesis ?? rawSpec.description ?? ''),
      feeBpsPerSide,
      slippageBpsPerSide,
      noTradeFilter: rawSpec.noTradeFilter ?? null,
      longSetup: rawSpec.longSetup ?? null,
      shortSetup: rawSpec.shortSetup ?? null,
      setupValidBars: rawSpec.setupValidBars ?? 4,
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
    const refsNative = getSpecReferencedFeatures(check.spec).some((f) =>
      ORDERFLOW_NATIVE_FEATURES.has(f)
    );
    if (!allowOrderflow && refsNative) {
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
  const cacheKey = buildPromptCacheKey('ideate', input);
  const cached = getCachedProposals(cacheKey);
  if (cached) {
    return cached;
  }

  const ai = getClient();
  const allowedFeatures = input.allowOrderflow
    ? ALL_FEATURE_IDS
    : ALL_FEATURE_IDS.filter((f) => !ORDERFLOW_NATIVE_FEATURES.has(f));

  const systemInstruction = `You are a quantitative trading researcher generating SAFE declarative JSON StrategySpec blueprints (schemaVersion=2) for crypto futures (${input.symbol} ${input.timeframe}).
Never output executable code. Only use features from the exact allowlist.
You can combine HTF S/R features (htfRoomToLongAtr, htfAtSupport, htfTrend1h, htfTrend4h), market psychology features (trappedBuyersScore, trappedSellersScore, panicSellIntensity, greedChaseZ, effortVsResult, exhaustionCapitulationScore), and Setup->Trigger rules (longSetup/shortSetup + longEntry/shortEntry).
Write name, hypothesis, rationale, and diffSummary in clear, natural Persian (Farsi).
Always propose genuinely diverse trading mechanisms (not minor tweaks of the same idea).`;

  const prompt = `Generate exactly ${Math.max(1, Math.min(4, input.count))} distinct StrategySpec proposals.
Allowed features: ${allowedFeatures.join(', ')}.
${input.allowOrderflow ? 'Native orderflow features (takerImbalance*, orderflowAbsorption) ARE available.' : 'Do NOT use takerImbalance* or orderflowAbsorption features (dataset is ohlcv_only).'}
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
    const list = normalizeGeminiProposals(
      interaction.output_text,
      input.feeBpsPerSide,
      input.slippageBpsPerSide,
      input.allowOrderflow
    );
    incrementBudgetUsage();
    saveCachedProposals(cacheKey, 'ideate', list);
    return list;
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
  const cacheKey = buildPromptCacheKey('mutate', {
    parentName: input.parentName,
    spec: input.parentSpec,
    generation: input.generation,
    ret: input.metrics.netReturnPct,
    pf: input.metrics.profitFactor,
    weak: input.diagnosis.weaknesses.map((w) => w.code),
  });
  const cached = getCachedProposals(cacheKey);
  if (cached && cached[0]) {
    return cached[0];
  }

  const ai = getClient();
  const allowedFeatures = input.allowOrderflow
    ? ALL_FEATURE_IDS
    : ALL_FEATURE_IDS.filter((f) => !ORDERFLOW_NATIVE_FEATURES.has(f));

  const systemInstruction = `You are a quantitative trading researcher performing a targeted structural mutation of a candidate StrategySpec (generation ${input.generation}).
Diagnose the real weaknesses from backtest metrics and propose ONE genuinely improved child StrategySpec JSON.
Explain name, hypothesis, rationale, and diffSummary in Persian (Farsi).
Use ONLY features from the allowlist. Never output executable code.`;

  const prompt = `Parent: ${input.parentName}
Spec: ${JSON.stringify(input.parentSpec)}
Metrics (Discovery): return=${input.metrics.netReturnPct}%, winRate=${input.metrics.winRatePct}%, PF=${input.metrics.profitFactor}, expR=${input.metrics.expectancyR}, DD=${input.metrics.maxDrawdownPct}%, trades=${input.metrics.tradeCount}, blockStability=${input.metrics.blockStabilityPct}%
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
    incrementBudgetUsage();
    saveCachedProposals(cacheKey, 'mutate', list);
    return list[0];
  } catch (err) {
    throw extractGeminiError(err);
  }
}

const TREND_HYPOTHESIS_SCHEMA = {
  type: 'object',
  properties: {
    hypotheses: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          titleFa: { type: 'string' },
          statementFa: { type: 'string' },
          direction: { type: 'string', enum: ['bullish', 'bearish'] },
          stage: {
            type: 'string',
            enum: [
              'pre_trend',
              'early_trigger',
              'initial_impulse',
              'trend_development',
              'maturity_exhaustion',
              'termination_reversal',
            ],
          },
          featureIds: { type: 'array', items: { type: 'string' } },
          rationaleFa: { type: 'string' },
          expectedMechanismFa: { type: 'string' },
        },
        required: ['titleFa', 'statementFa', 'direction', 'stage', 'featureIds', 'rationaleFa'],
      },
    },
  },
  required: ['hypotheses'],
};

/**
 * Generates structured Trend Forensics hypotheses from a compact JSON Evidence Packet.
 * Never receives raw candle dumps and cannot fabricate statistics or executable code.
 */
export async function proposeTrendForensicsHypothesesWithGemini(evidence: {
  runId: string;
  symbol: string;
  timeframe: string;
  dataTier: string;
  isSyntheticData: boolean;
  bullishEventsCount: number;
  bearishEventsCount: number;
  topBullishFeatures: Array<{ id: string; label: string; cohensD: number | null; q: number | null; stab: number }>;
  topBearishFeatures: Array<{ id: string; label: string; cohensD: number | null; q: number | null; stab: number }>;
  genomesSummary: Array<{ name: string; direction: string; members: number; avgMovePct: number }>;
}): Promise<import('../src/types/trendForensics').TrendHypothesis[]> {
  const ai = getClient();
  const allowedFeatureIds = new Set([
    ...evidence.topBullishFeatures.map((f) => f.id),
    ...evidence.topBearishFeatures.map((f) => f.id),
  ]);

  const systemInstruction = `You are a quantitative market microstructure researcher assisting with Trend Forensics.
You receive ONLY a compact statistical Evidence Packet. Never invent p-values, returns, or new numbers.
Never output executable code. Write all fields in clear natural Persian (Farsi).
Always distinguish association from causality. Return strictly valid JSON matching the schema.`;

  const prompt = `Propose 2 to 4 testable hypotheses (mix of bullish and bearish if evidence exists) based ONLY on this Evidence Packet:
${JSON.stringify(evidence)}`;

  try {
    const interaction = await ai.interactions.create({
      model: GEMINI_MODEL,
      system_instruction: systemInstruction,
      input: prompt,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: TREND_HYPOTHESIS_SCHEMA,
      },
    });
    incrementBudgetUsage();
    const parsed = JSON.parse(interaction.output_text || '{}') as {
      hypotheses?: Array<Record<string, unknown>>;
    };
    const list = Array.isArray(parsed.hypotheses) ? parsed.hypotheses : [];
    const now = Date.now();
    return list.slice(0, 4).map((h, idx) => {
      const fids = Array.isArray(h.featureIds)
        ? h.featureIds.map(String).filter((id) => allowedFeatureIds.has(id)).slice(0, 6)
        : [];
      const dir = h.direction === 'bearish' ? 'bearish' : 'bullish';
      return {
        id: `hyp_ai_${evidence.runId}_${now}_${idx}`,
        runId: evidence.runId,
        source: 'gemini_ai',
        titleFa: String(h.titleFa ?? 'فرضیه پژوهشی AI').slice(0, 140),
        statementFa: String(h.statementFa ?? '').slice(0, 500),
        direction: dir,
        stage: (typeof h.stage === 'string' ? h.stage : 'pre_trend') as import('../src/types/trendForensics').TrendStageId,
        featureIds: fids,
        suggestedConditions: [],
        rationaleFa: String(h.rationaleFa ?? 'پیشنهاد مبتنی بر Evidence Packet آماری').slice(0, 400),
        expectedMechanismFa: String(h.expectedMechanismFa ?? 'نیازمند آزمون برون‌نمونه — بدون ادعای علیّت قطعی').slice(0, 400),
        status: 'proposed',
        testResultSummary: null,
        createdAt: now,
      };
    });
  } catch (err) {
    throw extractGeminiError(err);
  }
}

