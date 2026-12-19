import type { Candle, TimeframeId } from '../../types/market';
import type {
  NullMarketModeReport,
  NullMarketReport,
  NullMarketSeedSummary,
  ResearchEventFamilyId,
} from '../../types/research';
import { getTimeframeMs } from '../timeframes';
import { runEventStudy } from './eventStudy';

/**
 * Deterministic Mulberry32 PRNG for reproducible Null-Market calibration.
 */
export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function nextGaussian(rng: () => number): number {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export interface NullMarketSeriesOptions {
  seed: number;
  mode: 'random_walk' | 'volatility_clustered_rw';
  bars: number;
  timeframe: TimeframeId;
  startTimeMs?: number;
}

/**
 * Generates deterministic synthetic candles with ZERO directional predictability:
 * - Mode 1 (`random_walk`): i.i.d. Gaussian log-returns.
 * - Mode 2 (`volatility_clustered_rw`): GARCH(1,1)-style conditional variance, still ZERO mean.
 * Supplementary fields (`quoteVolume`, `tradesCount`, `takerBuyBaseVolume`, `takerBuyQuoteVolume`)
 * correlate with instantaneous bar volatility/activity ONLY — never with future return direction.
 */
export function generateNullMarketCandles(opts: NullMarketSeriesOptions): Candle[] {
  const {
    seed,
    mode,
    bars,
    timeframe,
    startTimeMs = Date.UTC(2025, 0, 1, 0, 0, 0),
  } = opts;
  const rng = createMulberry32(seed);
  const tfMs = getTimeframeMs(timeframe);
  const candles: Candle[] = [];

  let price = 50_000;
  const baseSigma = timeframe === '1h' ? 0.006 : 0.003;
  let variance = baseSigma * baseSigma;
  const omega = 0.08 * variance;
  const alpha = 0.14;
  const beta = 0.78;
  let prevReturn = 0;

  for (let i = 0; i < bars; i++) {
    if (mode === 'volatility_clustered_rw') {
      variance = omega + alpha * (prevReturn * prevReturn) + beta * variance;
      // Clamp variance to avoid explosive tails
      const minV = (baseSigma * 0.35) ** 2;
      const maxV = (baseSigma * 4.5) ** 2;
      variance = Math.max(minV, Math.min(maxV, variance));
    } else {
      variance = baseSigma * baseSigma;
    }

    const sigma = Math.sqrt(variance);
    const z = nextGaussian(rng);
    const ret = sigma * z; // strictly zero drift, zero autocorrelation in sign
    prevReturn = ret;

    const open = price;
    const close = Math.max(1, open * Math.exp(ret));
    const wickUp = Math.abs(nextGaussian(rng)) * sigma * 0.45 * open;
    const wickDn = Math.abs(nextGaussian(rng)) * sigma * 0.45 * open;
    const high = Math.max(open, close) + wickUp;
    const low = Math.max(0.5, Math.min(open, close) - wickDn);

    // Instantaneous activity correlates with |ret| / sigma (realistic, zero future leak)
    const volScale = 0.7 + 0.9 * (Math.abs(z)) + 0.3 * rng();
    const volume = Math.max(1, 200 * volScale);
    const midPrice = (open + high + low + close) / 4;
    const quoteVolume = volume * midPrice;
    const tradesCount = Math.max(10, Math.round(600 * volScale));

    // Taker buy fraction correlates modestly with CURRENT bar z (contemporaneous noise), zero future link
    const rawFrac = 0.5 + 0.12 * Math.tanh(z * 0.7) + 0.07 * nextGaussian(rng);
    const takerFrac = Math.max(0.05, Math.min(0.95, rawFrac));
    const takerBuyBaseVolume = volume * takerFrac;
    const takerBuyQuoteVolume = quoteVolume * takerFrac;

    const openTime = startTimeMs + i * tfMs;
    candles.push({
      openTime,
      closeTime: openTime + tfMs - 1,
      open,
      high,
      low,
      close,
      volume,
      quoteVolume,
      tradesCount,
      takerBuyBaseVolume,
      takerBuyQuoteVolume,
      status: 'complete',
      sourceBarsCount: 1,
      expectedBarsCount: 1,
      coverageRatio: 1,
    });

    price = close;
  }

  return candles;
}

const DEFAULT_NULL_SEEDS = [101, 202, 303, 404, 505];
const FAMILIES_TO_CHECK: ResearchEventFamilyId[] = [
  'R1_taker_flow',
  'R2_compression',
  'R3_path_efficiency',
  'R4_post_shock',
];

export function runNullMarketSuite(params?: {
  timeframe?: TimeframeId;
  barsPerSeed?: number;
  seeds?: number[];
}): NullMarketReport {
  const timeframe: TimeframeId = params?.timeframe ?? '15m';
  const barsPerSeed = Math.max(600, Math.min(4000, Math.trunc(params?.barsPerSeed ?? 1600)));
  const seeds = params?.seeds && params.seeds.length > 0 ? params.seeds : DEFAULT_NULL_SEEDS;

  const modes: NullMarketModeReport[] = [];

  for (const mode of ['random_walk', 'volatility_clustered_rw'] as const) {
    const entries: NullMarketSeedSummary[] = [];
    let dirTotal = 0;
    let dirFalsePasses = 0;
    let dirMaxAbsDiff = 0;
    let magTotal = 0;
    let magPositive = 0;
    const magDiffs: number[] = [];

    for (const seed of seeds) {
      const candles = generateNullMarketCandles({ seed, mode, bars: barsPerSeed, timeframe });
      for (const familyId of FAMILIES_TO_CHECK) {
        const res = runEventStudy({
          familyId,
          candles,
          timeframe,
          splitSegment: 'discovery',
          dataTier: 'orderflow_native',
          allowSyntheticDiagnostic: true,
          includeSensitivity: false,
        });

        for (const grp of res.groups) {
          const primary = grp.horizons[Math.min(1, grp.horizons.length - 1)];
          if (!primary) continue;
          const isMagnitude = grp.directionBias === 'magnitude';
          const diff = isMagnitude ? primary.absDiffVsControlPct : primary.diffVsControlPct;

          entries.push({
            seed,
            familyId,
            checkType: isMagnitude ? 'magnitude' : 'directional',
            primaryHorizonBars: primary.horizonBars,
            groupId: grp.groupId,
            nEvents: primary.nEvents,
            nEff: primary.nEff,
            diffVsControlPct: diff,
            decision: grp.decision,
          });

          if (isMagnitude) {
            magTotal++;
            if (diff > 0) magPositive++;
            magDiffs.push(diff);
          } else {
            dirTotal++;
            if (grp.decision === 'PASS') dirFalsePasses++;
            if (Math.abs(diff) > dirMaxAbsDiff) dirMaxAbsDiff = Math.abs(diff);
          }
        }
      }
    }

    const magMeanDiff =
      magDiffs.length > 0 ? magDiffs.reduce((a, b) => a + b, 0) / magDiffs.length : 0;

    modes.push({
      mode,
      modeLabel:
        mode === 'random_walk'
          ? 'حالت ۱ · گام تصادفی (Random Walk)'
          : 'حالت ۲ · گام تصادفی با خوشه‌بندی نوسان (GARCH-like RW)',
      barsPerSeed,
      seedsUsed: [...seeds],
      directionalTotalChecks: dirTotal,
      directionalFalsePasses: dirFalsePasses,
      directionalMaxAbsDiffPct: Number(dirMaxAbsDiff.toFixed(4)),
      magnitudeTotalChecks: magTotal,
      magnitudePositiveChecks: magPositive,
      magnitudeMeanDiffPct: Number(magMeanDiff.toFixed(4)),
      entries,
    });
  }

  const totalFalsePasses = modes.reduce((acc, m) => acc + m.directionalFalsePasses, 0);
  const totalDirChecks = modes.reduce((acc, m) => acc + m.directionalTotalChecks, 0);
  const falsePassRate = totalDirChecks > 0 ? totalFalsePasses / totalDirChecks : 0;

  return {
    executedAt: Date.now(),
    timeframe,
    modes,
    overallVerdict: falsePassRate <= 0.05 ? 'clean' : 'warning',
    explanation:
      falsePassRate <= 0.05
        ? `آزمون بازار پوچ سالم است: در مجموع ${totalDirChecks} بررسی جهتی روی داده‌های بی‌معنی، فقط ${totalFalsePasses} مورد PASS کاذب (${(falsePassRate * 100).toFixed(1)}%) ثبت شد. بررسی‌های اندازه/نوسان (R2) جداگانه از بررسی‌های جهتی گزارش شده‌اند.`
        : `هشدار کالیبراسیون: نرخ PASS کاذب در بررسی‌های جهتی ${(falsePassRate * 100).toFixed(1)}% (${totalFalsePasses}/${totalDirChecks}) است؛ پیش از اتکا به نتایج بازار واقعی باید آستانه‌ها بازبینی شوند.`,
  };
}
