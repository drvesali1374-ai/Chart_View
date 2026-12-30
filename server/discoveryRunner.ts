import crypto from 'crypto';
import type { Candle, DatasetDataTier, TimeframeId } from '../src/types/market';
import type {
  CrossDatasetCandidateEntry,
  DiscoveryEvent,
  DiscoverySession,
  ParetoCandidateSummary,
  StrategyCandidate,
  StrategySpec,
} from '../src/types/discovery';
import {
  aggregateCandles,
  computeDatasetDataTier,
  computeQualitySummary,
  computeSupplementaryFieldsSummary,
  detectDataGaps,
  isTimeframeCompatible,
} from '../src/core/timeframes';
import { buildFeatureMatrix, type FeatureMatrix } from '../src/core/discovery/features';
import { diagnoseCandidate } from '../src/core/discovery/diagnostics';
import {
  crossoverSpecs,
  type LineageStatsEntry,
  mutateCandidateSpec,
  selectNextLineageUcb,
} from '../src/core/discovery/evolver';
import {
  assembleCompositionalCandidate,
  computeSpecFingerprint,
  generateDiversePopulation,
  LINEAGE_LABELS_FA,
} from '../src/core/discovery/generator';
import {
  classifyCandidateStatus,
  evaluateCandidateMetrics,
} from '../src/core/discovery/scoring';
import {
  optimizeCandidateTpSlPareto,
  type TpSlOptimizationOutput,
} from '../src/core/discovery/tpSlOptimizer';
import {
  createOrResetResearchSplit,
  getResearchSplit,
  recordHoldoutAccessAndConsume,
  sliceCandlesForSplit,
} from './researchStore';
import {
  appendDiscoveryEvent,
  getDiscoverySession,
  getStrategyCandidate,
  listStrategyCandidates,
  upsertDiscoverySession,
  upsertStrategyCandidate,
} from './discoveryStore';
import {
  generateStrategiesWithGemini,
  mutateStrategyWithGemini,
} from './geminiResearcher';
import { getDataset, loadCandles, StorageError } from './storage';

const activeControllers = new Map<
  string,
  { paused: boolean; stopped: boolean; running: boolean }
>();

function logEvent(
  sessionId: string,
  level: DiscoveryEvent['level'],
  phase: DiscoveryEvent['phase'],
  message: string,
  candidateId: string | null = null
): void {
  appendDiscoveryEvent({
    id: `dev_${crypto.randomBytes(5).toString('hex')}`,
    sessionId,
    level,
    phase,
    message,
    candidateId,
    createdAt: Date.now(),
  });
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

export function loadPreparedDatasetSplit(datasetId: string, targetTf: TimeframeId): {
  dataset: NonNullable<ReturnType<typeof getDataset>>;
  timeframe: TimeframeId;
  dataTier: DatasetDataTier;
  split: ReturnType<typeof createOrResetResearchSplit>;
  discoveryCandles: Candle[];
  validationCandles: Candle[];
  allCandles: Candle[];
} {
  const dataset = getDataset(datasetId);
  if (!dataset) throw new StorageError('مجموعه داده یافت نشد', 'NOT_FOUND');
  const timeframe = isTimeframeCompatible(dataset.baseTimeframe, targetTf)
    ? targetTf
    : dataset.baseTimeframe;
  const baseCandles = loadCandles(dataset.id);
  const allCandles =
    dataset.baseTimeframe === timeframe
      ? baseCandles
      : aggregateCandles(baseCandles, dataset.baseTimeframe, timeframe);

  const gaps = detectDataGaps(allCandles, timeframe, dataset.requestedStartTime, dataset.requestedEndTime);
  const quality = computeQualitySummary(allCandles, timeframe, gaps, 0, 0, dataset.exchange);
  const supp = quality.supplementaryFields ?? computeSupplementaryFieldsSummary(allCandles);
  const dataTier = quality.dataTier ?? computeDatasetDataTier(dataset.exchange, supp);

  const split = createOrResetResearchSplit(dataset.id, timeframe, allCandles, false);
  const discoveryCandles = sliceCandlesForSplit(allCandles, split, 'discovery');
  const validationCandles = sliceCandlesForSplit(allCandles, split, 'validation');

  return {
    dataset,
    timeframe,
    dataTier,
    split,
    discoveryCandles,
    validationCandles,
    allCandles,
  };
}

/**
 * Evaluates a candidate strictly on Discovery, Validation, and optional Cross-Dataset Validation.
 * NEVER touches Frozen Holdout!
 */
export function evaluateCandidateNow(input: {
  spec: StrategySpec;
  datasetId: string;
  crossDatasetIds: string[];
  timeframe: TimeframeId;
  precomputed?: {
    primaryDiscMatrix?: FeatureMatrix;
    primaryValMatrix?: FeatureMatrix;
  };
}): {
  dataTier: DatasetDataTier;
  timeframe: TimeframeId;
  discoveryMetrics: NonNullable<StrategyCandidate['discoveryMetrics']>;
  validationMetrics: NonNullable<StrategyCandidate['validationMetrics']>;
  crossDatasetResults: CrossDatasetCandidateEntry[];
  diagnosis: NonNullable<StrategyCandidate['diagnosis']>;
  status: StrategyCandidate['status'];
  statusReasons: string[];
  score: number;
} {
  const primary = loadPreparedDatasetSplit(input.datasetId, input.timeframe);
  const discoveryMetrics = evaluateCandidateMetrics({
    candles: primary.discoveryCandles,
    spec: input.spec,
    datasetId: primary.dataset.id,
    symbol: primary.dataset.symbol,
    timeframe: primary.timeframe,
    dataTier: primary.dataTier,
    splitSegment: 'discovery',
    includeStressAndSensitivity: true,
    precomputedMatrix: input.precomputed?.primaryDiscMatrix,
  });

  const validationMetrics = evaluateCandidateMetrics({
    candles: primary.validationCandles,
    spec: input.spec,
    datasetId: primary.dataset.id,
    symbol: primary.dataset.symbol,
    timeframe: primary.timeframe,
    dataTier: primary.dataTier,
    splitSegment: 'validation',
    includeStressAndSensitivity: false,
    precomputedMatrix: input.precomputed?.primaryValMatrix,
  });

  const crossDatasetResults: CrossDatasetCandidateEntry[] = [];
  for (const crossId of input.crossDatasetIds) {
    if (!crossId || crossId === input.datasetId) continue;
    try {
      const x = loadPreparedDatasetSplit(crossId, primary.timeframe);
      const xm = evaluateCandidateMetrics({
        candles: x.validationCandles.length >= 80 ? x.validationCandles : x.discoveryCandles,
        spec: input.spec,
        datasetId: x.dataset.id,
        symbol: x.dataset.symbol,
        timeframe: x.timeframe,
        dataTier: x.dataTier,
        splitSegment: x.validationCandles.length >= 80 ? 'validation' : 'discovery',
        includeStressAndSensitivity: false,
      });
      crossDatasetResults.push({
        datasetId: x.dataset.id,
        symbol: x.dataset.symbol,
        exchange: x.dataset.exchange,
        timeframe: x.timeframe,
        dataTier: x.dataTier,
        splitSegment: xm.splitSegment === 'validation' ? 'validation' : 'discovery',
        blockedReason: xm.blockedReason,
        tradeCount: xm.tradeCount,
        netReturnPct: xm.netReturnPct,
        profitFactor: xm.profitFactor,
        expectancyR: xm.expectancyR,
        maxDrawdownPct: xm.maxDrawdownPct,
        passed: !xm.blockedReason && xm.tradeCount >= 5 && xm.netReturnPct > 0 && xm.profitFactor >= 1.0,
      });
    } catch {
      // Skip missing/incompatible cross dataset gracefully
    }
  }

  const cls = classifyCandidateStatus({
    dataTier: primary.dataTier,
    discovery: discoveryMetrics,
    validation: validationMetrics,
    crossDataset: crossDatasetResults,
  });

  const diagnosis = diagnoseCandidate({
    discovery: discoveryMetrics,
    validation: validationMetrics,
    crossDataset: crossDatasetResults,
  });

  // Combined honesty-weighted score penalizing OOS drop
  let score = discoveryMetrics.compositeScore;
  if (!validationMetrics.blockedReason && validationMetrics.tradeCount >= 8) {
    score = Math.round((discoveryMetrics.compositeScore * 0.45 + validationMetrics.compositeScore * 0.55) * 100) / 100;
  } else if (discoveryMetrics.tradeCount < 15) {
    score -= 20;
  }

  return {
    dataTier: primary.dataTier,
    timeframe: primary.timeframe,
    discoveryMetrics,
    validationMetrics,
    crossDatasetResults,
    diagnosis,
    status: cls.status,
    statusReasons: cls.reasons,
    score: Math.round(score * 100) / 100,
  };
}

/**
 * One-time guarded Final Holdout evaluation for a single frozen candidate.
 * Reuses research_splits.holdout_consumed & holdout_access_logs monotonically.
 */
export function evaluateCandidateFinalHoldoutOnce(input: {
  candidateId: string;
  confirmConsume: boolean;
}): StrategyCandidate {
  if (!input.confirmConsume) {
    throw new StorageError('تأیید آگاهانه مصرف یک‌باره Holdout الزامی است.', 'HOLDOUT_CONFIRM_REQUIRED');
  }
  const cand = getStrategyCandidate(input.candidateId);
  if (!cand) throw new StorageError('کاندید استراتژی یافت نشد', 'NOT_FOUND');
  if (cand.status !== 'validated' && cand.status !== 'promoted') {
    throw new StorageError(
      'ارزیابی نهایی Holdout فقط برای کاندیدهای اعتبارسنجی‌شده (validated) مجاز است.',
      'HOLDOUT_BLOCKED'
    );
  }
  if (cand.dataTier === 'synthetic_test') {
    throw new StorageError(
      'مصرف یک‌باره Holdout روی داده مصنوعی (Simulator) مسدود است.',
      'SYNTHETIC_DATA_ONLY'
    );
  }

  const primary = loadPreparedDatasetSplit(cand.datasetId, cand.timeframe);
  const split = getResearchSplit(primary.dataset.id, primary.timeframe);
  if (!split) throw new StorageError('تقسیم‌بندی زمانی برای این مجموعه داده یافت نشد.', 'NOT_FOUND');
  if (split.holdoutConsumed) {
    throw new StorageError(
      'بازه Frozen Holdout این مجموعه داده قبلاً مصرف شده است و امکان اجرای مجدد ندارد.',
      'HOLDOUT_ALREADY_CONSUMED'
    );
  }

  const holdoutCandles = sliceCandlesForSplit(primary.allCandles, split, 'holdout', {
    allowFinalHoldoutGate: true,
  });
  const holdoutMetrics = evaluateCandidateMetrics({
    candles: holdoutCandles,
    spec: cand.spec,
    datasetId: primary.dataset.id,
    symbol: primary.dataset.symbol,
    timeframe: primary.timeframe,
    dataTier: primary.dataTier,
    splitSegment: 'holdout',
    includeStressAndSensitivity: true,
  });

  recordHoldoutAccessAndConsume({
    splitId: split.id,
    datasetId: primary.dataset.id,
    timeframe: primary.timeframe,
    hypothesisId: null,
    runId: cand.id,
    candidateSummary: `Discovery Candidate Final Holdout: ${cand.name} (${cand.id}) | ret=${holdoutMetrics.netReturnPct}%`,
  });

  const updated: StrategyCandidate = {
    ...cand,
    holdoutMetrics,
    updatedAt: Date.now(),
  };
  upsertStrategyCandidate(updated);
  return updated;
}

/**
 * Runs on-demand coarse-to-fine asymmetric Long/Short & ATR-vs-Pct TP/SL Pareto optimization
 * strictly on Discovery + 1-time Validation snapshot for the selected candidate.
 * NEVER touches Frozen Holdout!
 */
export function optimizeCandidateTpSlParetoNow(
  candidateId: string,
  options?: { saveBalancedVariant?: boolean }
): {
  candidate: StrategyCandidate;
  result: TpSlOptimizationOutput;
  savedVariant: StrategyCandidate | null;
} {
  const cand = getStrategyCandidate(candidateId);
  if (!cand) throw new StorageError('کاندید استراتژی یافت نشد', 'NOT_FOUND');

  const primary = loadPreparedDatasetSplit(cand.datasetId, cand.timeframe);
  const discMatrix = buildFeatureMatrix(primary.discoveryCandles, {
    emaFastPeriod: cand.spec.emaFastPeriod,
    emaSlowPeriod: cand.spec.emaSlowPeriod,
    donchianPeriod: cand.spec.donchianPeriod,
    atrPeriod: cand.spec.atrPeriod,
    dataTier: primary.dataTier,
    timeframe: primary.timeframe,
    htfConfig: cand.spec.htfConfig,
  });
  const valMatrix = buildFeatureMatrix(primary.validationCandles, {
    emaFastPeriod: cand.spec.emaFastPeriod,
    emaSlowPeriod: cand.spec.emaSlowPeriod,
    donchianPeriod: cand.spec.donchianPeriod,
    atrPeriod: cand.spec.atrPeriod,
    dataTier: primary.dataTier,
    timeframe: primary.timeframe,
    htfConfig: cand.spec.htfConfig,
  });

  const result = optimizeCandidateTpSlPareto({
    candidateId: cand.id,
    candidateName: cand.name,
    spec: cand.spec,
    discoveryCandles: primary.discoveryCandles,
    discoveryMatrix: discMatrix,
    validationCandles: primary.validationCandles,
    validationMatrix: valMatrix,
    datasetId: primary.dataset.id,
    symbol: primary.dataset.symbol,
    timeframe: primary.timeframe,
    dataTier: primary.dataTier,
  });

  let savedVariant: StrategyCandidate | null = null;
  if (options?.saveBalancedVariant) {
    const session = cand.sessionId ? getDiscoverySession(cand.sessionId) : null;
    const crossIds = session?.crossDatasetIds ?? [];
    const balSpec: StrategySpec = {
      ...result.bestBalancedSpec,
      name: `${cand.name.replace(/\s*·\s*پارتو.*$/, '').slice(0, 38)} · پارتو TP/SL`,
    };
    const evalRes = evaluateCandidateNow({
      spec: balSpec,
      datasetId: cand.datasetId,
      crossDatasetIds: crossIds,
      timeframe: primary.timeframe,
      precomputed: { primaryDiscMatrix: discMatrix, primaryValMatrix: valMatrix },
    });
    const now = Date.now();
    savedVariant = {
      id: `cand_${crypto.randomBytes(5).toString('hex')}`,
      sessionId: cand.sessionId,
      parentId: cand.id,
      secondaryParentId: null,
      rootArchetype: cand.rootArchetype,
      generation: cand.generation + 1,
      name: balSpec.name,
      hypothesis: cand.hypothesis,
      rationale: 'بهینه‌سازی مستقل و نامتقارن حد سود و حد ضرر (مقایسه ATR در برابر درصد ثابت) با کنترل پلاتو.',
      diffSummary: `پارتو TP/SL متعادل (${result.evaluatedConfigsCount} ترکیب بررسی شد)`,
      origin: 'local_mutator',
      spec: balSpec,
      datasetId: cand.datasetId,
      timeframe: primary.timeframe,
      dataTier: primary.dataTier,
      status: evalRes.status,
      statusReasons: evalRes.statusReasons,
      discoveryMetrics: evalRes.discoveryMetrics,
      validationMetrics: evalRes.validationMetrics,
      holdoutMetrics: null,
      crossDatasetResults: evalRes.crossDatasetResults,
      diagnosis: evalRes.diagnosis,
      score: evalRes.score,
      createdAt: now,
      updatedAt: now,
    };
    upsertStrategyCandidate(savedVariant);
    if (session) {
      recomputeSessionStats(session, { paretoWinners: result.paretoWinners });
    }
  }

  return {
    candidate: cand,
    result,
    savedVariant,
  };
}

function buildLineageStatsList(
  cands: StrategyCandidate[],
  allowOrderflow: boolean
): NonNullable<DiscoverySession['progress']['lineageStats']> {
  const statsMap = new Map<string, LineageStatsEntry>();
  for (const c of cands) {
    const tag = (c.spec.lineageTag || c.rootArchetype) as LineageStatsEntry['lineageTag'];
    const cur = statsMap.get(tag) ?? {
      lineageTag: tag,
      attempts: 0,
      validatedCount: 0,
      bestScore: -100,
      totalScore: 0,
    };
    cur.attempts += 1;
    if (c.status === 'validated' || c.status === 'promoted') cur.validatedCount += 1;
    if (c.score > cur.bestScore) cur.bestScore = c.score;
    cur.totalScore += c.score;
    statsMap.set(tag, cur);
  }
  const ranked = selectNextLineageUcb({
    stats: statsMap,
    allowOrderflow,
    totalTrials: Math.max(1, cands.length),
  });
  return ranked.map((r) => ({
    lineageTag: r.lineageTag,
    attempts: r.attempts,
    validatedCount: r.validatedCount,
    bestScore: r.bestScore,
    ucbScore: r.ucbScore,
  }));
}

function recomputeSessionStats(
  session: DiscoverySession,
  extra?: {
    paretoWinners?: ParetoCandidateSummary[];
    lineageStats?: DiscoverySession['progress']['lineageStats'];
  }
): DiscoverySession {
  const cands = listStrategyCandidates({ sessionId: session.id, limit: 500 });
  const best = [...cands].sort((a, b) => b.score - a.score)[0] ?? null;
  const allowOrderflow = session.config.allowOrderflowFeatures !== false;
  const next: DiscoverySession = {
    ...session,
    progress: {
      ...session.progress,
      candidatesCreated: cands.length,
      candidatesEvaluated: cands.filter((c) => c.discoveryMetrics !== null).length,
      validatedCount: cands.filter((c) => c.status === 'validated' || c.status === 'promoted').length,
      needsMoreTestingCount: cands.filter((c) => c.status === 'needs_more_testing').length,
      rejectedCount: cands.filter((c) => c.status === 'rejected').length,
      bestScore: best ? best.score : null,
      bestCandidateId: best ? best.id : null,
      paretoWinners: extra?.paretoWinners ?? session.progress.paretoWinners,
      lineageStats: extra?.lineageStats ?? buildLineageStatsList(cands, allowOrderflow),
    },
    updatedAt: Date.now(),
  };
  upsertDiscoverySession(next);
  return next;
}

function buildMemorySummary(sessionId: string): string {
  const past = listStrategyCandidates({ limit: 25 }).filter((c) => c.sessionId === sessionId || c.status === 'rejected' || c.status === 'validated');
  if (past.length === 0) return '';
  return past
    .slice(0, 12)
    .map(
      (c) =>
        `- ${c.rootArchetype} (${c.status}, score=${c.score}, disc=${c.discoveryMetrics?.netReturnPct ?? '—'}%, val=${c.validationMetrics?.netReturnPct ?? '—'}%): ${c.diagnosis?.summary ?? ''}`
    )
    .join('\n');
}

export function startDiscoverySessionLoop(sessionId: string): DiscoverySession {
  const existing = getDiscoverySession(sessionId);
  if (!existing) throw new StorageError('جلسه کشف یافت نشد', 'NOT_FOUND');

  const prevCtrl = activeControllers.get(sessionId);
  if (prevCtrl && prevCtrl.running) {
    prevCtrl.paused = false;
    prevCtrl.stopped = false;
    return existing;
  }

  const ctrl = { paused: false, stopped: false, running: true };
  activeControllers.set(sessionId, ctrl);

  const started: DiscoverySession = {
    ...existing,
    status: 'running',
    startedAt: existing.startedAt ?? Date.now(),
    lastError: null,
    finishedAt: null,
    updatedAt: Date.now(),
  };
  upsertDiscoverySession(started);

  // Run asynchronously so HTTP requests respond immediately & pause/stop works smoothly
  void (async () => {
    let session = started;
    try {
      const primary = loadPreparedDatasetSplit(session.datasetId, session.timeframe);
      const allowOrderflow =
        session.config.allowOrderflowFeatures && primary.dataTier === 'orderflow_native';

      logEvent(
        session.id,
        'info',
        'ideation',
        `آغاز جلسه «${session.name}» روی ${primary.dataset.symbol} (${primary.timeframe}) — نوع داده: ${primary.dataTier} | حالت موتور: ${session.mode === 'gemini_researcher' ? 'Gemini Researcher' : 'الگوریتمی محلی (Offline)'}`
      );

      // Determine starting generation from persisted candidates (enables seamless resume!)
      const existingCands = listStrategyCandidates({ sessionId: session.id, limit: 500 });
      const existingFps = new Set(existingCands.map((c) => computeSpecFingerprint(c.spec)));
      const maxGenDone = existingCands.reduce((m, c) => Math.max(m, c.generation), 0);

      // Generation 1: Initial Diverse Ideation & Architecture Creation
      if (maxGenDone < 1 && !ctrl.stopped && !ctrl.paused) {
        session = {
          ...session,
          progress: { ...session.progress, currentGeneration: 1, phase: 'ideation' },
          updatedAt: Date.now(),
        };
        upsertDiscoverySession(session);

        let drafts: Array<{
          name: string;
          hypothesis: string;
          rationale: string;
          diffSummary: string;
          origin: StrategyCandidate['origin'];
          spec: StrategySpec;
        }> = [];

        if (session.mode === 'gemini_researcher') {
          logEvent(session.id, 'info', 'ideation', 'در حال درخواست معماری‌های استراتژی متنوع از Gemini...');
          const proposals = await generateStrategiesWithGemini({
            count: Math.min(4, session.config.initialPopulation),
            symbol: primary.dataset.symbol,
            timeframe: primary.timeframe,
            allowOrderflow,
            feeBpsPerSide: session.config.feeBpsPerSide,
            slippageBpsPerSide: session.config.slippageBpsPerSide,
            memorySummary: buildMemorySummary(session.id),
          });
          drafts = proposals.map((p) => ({
            ...p,
            origin: 'gemini_generator' as const,
          }));
        } else {
          const generated = generateDiversePopulation({
            count: session.config.initialPopulation,
            seed: session.config.seed,
            feeBpsPerSide: session.config.feeBpsPerSide,
            slippageBpsPerSide: session.config.slippageBpsPerSide,
            allowOrderflow,
            focusArchetypes: session.config.focusArchetypes,
            avoidFingerprints: existingFps,
          });
          drafts = generated.map((g) => ({
            name: g.name,
            hypothesis: g.hypothesis,
            rationale: g.rationale,
            diffSummary: 'معماری پایه جدید (نسل ۱)',
            origin: 'local_generator' as const,
            spec: g.spec,
          }));
        }

        for (const d of drafts) {
          if (ctrl.stopped || ctrl.paused) break;
          session = {
            ...session,
            progress: { ...session.progress, phase: 'backtest' },
            updatedAt: Date.now(),
          };
          upsertDiscoverySession(session);

          const evalRes = evaluateCandidateNow({
            spec: d.spec,
            datasetId: session.datasetId,
            crossDatasetIds: session.crossDatasetIds,
            timeframe: primary.timeframe,
          });
          const candId = `cand_${crypto.randomBytes(5).toString('hex')}`;
          const now = Date.now();
          const cand: StrategyCandidate = {
            id: candId,
            sessionId: session.id,
            parentId: null,
            secondaryParentId: null,
            rootArchetype: d.spec.archetype,
            generation: 1,
            name: d.name,
            hypothesis: d.hypothesis,
            rationale: d.rationale,
            diffSummary: d.diffSummary,
            origin: d.origin,
            spec: d.spec,
            datasetId: session.datasetId,
            timeframe: evalRes.timeframe,
            dataTier: evalRes.dataTier,
            status: evalRes.status,
            statusReasons: evalRes.statusReasons,
            discoveryMetrics: evalRes.discoveryMetrics,
            validationMetrics: evalRes.validationMetrics,
            holdoutMetrics: null,
            crossDatasetResults: evalRes.crossDatasetResults,
            diagnosis: evalRes.diagnosis,
            score: evalRes.score,
            createdAt: now,
            updatedAt: now,
          };
          upsertStrategyCandidate(cand);
          existingFps.add(computeSpecFingerprint(d.spec));
          session = recomputeSessionStats(session);

          logEvent(
            session.id,
            cand.status === 'validated'
              ? 'success'
              : cand.status === 'rejected'
              ? 'warn'
              : 'info',
            'validation',
            `نسل ۱ | ${cand.name}: ${cand.status} | امتیاز=${cand.score} | Disc=${cand.discoveryMetrics?.netReturnPct}% | Val=${cand.validationMetrics?.netReturnPct}%`,
            cand.id
          );
          await yieldTick();
        }
      }

      // Generations 2..N: Diagnostic-Guided Evolution & Crossover
      const startGen = Math.max(2, maxGenDone + 1);
      for (let gen = startGen; gen <= session.config.maxGenerations; gen++) {
        if (ctrl.stopped || ctrl.paused) break;

        session = {
          ...session,
          progress: { ...session.progress, currentGeneration: gen, phase: 'diagnosis' },
          updatedAt: Date.now(),
        };
        upsertDiscoverySession(session);

        const pool = listStrategyCandidates({ sessionId: session.id, limit: 500 })
          .filter((c) => c.discoveryMetrics !== null && !c.discoveryMetrics.blockedReason)
          .sort((a, b) => b.score - a.score);

        if (pool.length === 0) {
          logEvent(session.id, 'warn', 'diagnosis', 'هیچ کاندید قابل‌تکاملی یافت نشد؛ توقف چرخه تکامل.');
          break;
        }

        // Preserve archetype diversity when picking parents to evolve
        const parents: StrategyCandidate[] = [];
        const usedArch = new Set<string>();
        for (const c of pool) {
          if (parents.length >= session.config.mutationsPerGeneration) break;
          if (!usedArch.has(c.rootArchetype) || parents.length < 2) {
            parents.push(c);
            usedArch.add(c.rootArchetype);
          }
        }
        if (parents.length < session.config.mutationsPerGeneration) {
          for (const c of pool) {
            if (parents.length >= session.config.mutationsPerGeneration) break;
            if (!parents.some((p) => p.id === c.id)) parents.push(c);
          }
        }

        for (let i = 0; i < parents.length; i++) {
          if (ctrl.stopped || ctrl.paused) break;
          const parent = parents[i];
          session = {
            ...session,
            progress: { ...session.progress, phase: 'mutation' },
            updatedAt: Date.now(),
          };
          upsertDiscoverySession(session);

            let childDraft: {
              name: string;
              hypothesis: string;
              rationale: string;
              diffSummary: string;
              origin: StrategyCandidate['origin'];
              spec: StrategySpec;
              secondaryParentId: string | null;
            };

            if (session.mode === 'gemini_researcher' && parent.discoveryMetrics && parent.diagnosis) {
              logEvent(session.id, 'info', 'mutation', `نسل ${gen} | درخواست جهش هدفمند از Gemini برای «${parent.name}»...`, parent.id);
              const prop = await mutateStrategyWithGemini({
                parentName: parent.name,
                parentSpec: parent.spec,
                metrics: parent.discoveryMetrics,
                diagnosis: parent.diagnosis,
                allowOrderflow,
                feeBpsPerSide: session.config.feeBpsPerSide,
                slippageBpsPerSide: session.config.slippageBpsPerSide,
                generation: gen,
              });
              childDraft = { ...prop, origin: 'gemini_mutator', secondaryParentId: null };
            } else if (i === parents.length - 1 && parents.length >= 2 && gen >= 2) {
              // Complementarity-checked crossover of two distinct top architectures
              const pA = parents[0];
              const pB = parents[1];
              const xo = crossoverSpecs({
                parentA: pA.spec,
                parentB: pB.spec,
                generation: gen,
                seed: (session.config.seed + gen * 997 + i * 37) >>> 0,
              });
              childDraft = { ...xo, secondaryParentId: pB.id };
            } else if (i === 0 && gen >= 2 && !session.config.focusArchetypes?.length) {
              // Allocate top slot when an under-sampled lineage has highest UCB1 exploration/exploitation score
              const curCands = listStrategyCandidates({ sessionId: session.id, limit: 500 });
              const ucbList = buildLineageStatsList(curCands, allowOrderflow);
              const topUcb = ucbList[0];
              if (topUcb && topUcb.attempts === 0) {
                const draft = assembleCompositionalCandidate({
                  lineageTag: topUcb.lineageTag as LineageStatsEntry['lineageTag'],
                  seed: (session.config.seed + gen * 3571 + i * 19) >>> 0,
                  feeBpsPerSide: session.config.feeBpsPerSide,
                  slippageBpsPerSide: session.config.slippageBpsPerSide,
                  allowOrderflow,
                  seqIndex: curCands.length + 1,
                });
                childDraft = {
                  name: draft.name,
                  hypothesis: draft.hypothesis,
                  rationale: draft.rationale,
                  diffSummary: `کشف رده تازه با UCB1 (${LINEAGE_LABELS_FA[draft.lineageTag]})`,
                  origin: 'local_generator',
                  spec: draft.spec,
                  secondaryParentId: null,
                };
              } else {
                const mut = mutateCandidateSpec({
                  parentSpec: parent.spec,
                  parentName: parent.name,
                  diagnosis:
                    parent.diagnosis ?? {
                      strengths: [],
                      weaknesses: [],
                      summary: 'بهینه‌سازی اکتشافی',
                      recommendedAction: 'evolve',
                    },
                  generation: gen,
                  seed: (session.config.seed + gen * 1301 + i * 73) >>> 0,
                  allowOrderflow,
                  avoidFingerprints: existingFps,
                });
                childDraft = { ...mut, secondaryParentId: null };
              }
            } else {
              const mut = mutateCandidateSpec({
                parentSpec: parent.spec,
                parentName: parent.name,
                diagnosis:
                  parent.diagnosis ?? {
                    strengths: [],
                    weaknesses: [],
                    summary: 'بهینه‌سازی اکتشافی',
                    recommendedAction: 'evolve',
                  },
                generation: gen,
                seed: (session.config.seed + gen * 1301 + i * 73) >>> 0,
                allowOrderflow,
                avoidFingerprints: existingFps,
              });
              childDraft = { ...mut, secondaryParentId: null };
            }

            const evalRes = evaluateCandidateNow({
              spec: childDraft.spec,
              datasetId: session.datasetId,
              crossDatasetIds: session.crossDatasetIds,
              timeframe: primary.timeframe,
            });
            const candId = `cand_${crypto.randomBytes(5).toString('hex')}`;
            const now = Date.now();
            const child: StrategyCandidate = {
              id: candId,
              sessionId: session.id,
              parentId: parent.id,
              secondaryParentId: childDraft.secondaryParentId,
              rootArchetype: childDraft.spec.archetype,
              generation: gen,
              name: childDraft.name,
              hypothesis: childDraft.hypothesis,
              rationale: childDraft.rationale,
              diffSummary: childDraft.diffSummary,
              origin: childDraft.origin,
              spec: childDraft.spec,
              datasetId: session.datasetId,
              timeframe: evalRes.timeframe,
              dataTier: evalRes.dataTier,
              status: evalRes.status,
              statusReasons: evalRes.statusReasons,
              discoveryMetrics: evalRes.discoveryMetrics,
              validationMetrics: evalRes.validationMetrics,
              holdoutMetrics: null,
              crossDatasetResults: evalRes.crossDatasetResults,
              diagnosis: evalRes.diagnosis,
              score: evalRes.score,
              createdAt: now,
              updatedAt: now,
            };
            upsertStrategyCandidate(child);
            existingFps.add(computeSpecFingerprint(childDraft.spec));
            session = recomputeSessionStats(session);

            logEvent(
              session.id,
              child.status === 'validated'
                ? 'success'
                : child.status === 'rejected'
                ? 'warn'
                : 'info',
              'validation',
              `نسل ${gen} | ${child.name} [${child.diffSummary}]: ${child.status} | امتیاز=${child.score} | Disc=${child.discoveryMetrics?.netReturnPct}% | Val=${child.validationMetrics?.netReturnPct}%`,
              child.id
            );
            await yieldTick();
        }
      }

      // Final Stage: Independent Long/Short ATR-vs-Pct TP/SL Pareto Optimization strictly on Discovery
      if (!ctrl.stopped && !ctrl.paused) {
        const finalPool = listStrategyCandidates({ sessionId: session.id, limit: 500 })
          .filter((c) => c.discoveryMetrics !== null && !c.discoveryMetrics.blockedReason && (c.discoveryMetrics.tradeCount ?? 0) >= 8)
          .sort((a, b) => (b.discoveryMetrics?.compositeScore ?? b.score) - (a.discoveryMetrics?.compositeScore ?? a.score));

        if (finalPool.length > 0) {
          session = {
            ...session,
            progress: { ...session.progress, phase: 'tp_sl_pareto' },
            updatedAt: Date.now(),
          };
          upsertDiscoverySession(session);
          logEvent(
            session.id,
            'info',
            'validation',
            `آغاز بهینه‌سازی پارتو TP/SL (مقایسه ATR در برابر درصد ثابت + Long/Short نامتقارن) برای «${finalPool[0].name}»...`,
            finalPool[0].id
          );
          try {
            const paretoRun = optimizeCandidateTpSlParetoNow(finalPool[0].id, {
              saveBalancedVariant: true,
            });
            session = recomputeSessionStats(session, {
              paretoWinners: paretoRun.result.paretoWinners,
            });
            logEvent(
              session.id,
              'success',
              'validation',
              `پارتو TP/SL تکمیل شد (${paretoRun.result.evaluatedConfigsCount} ترکیب بررسی شد) | ۳ گزینه نهایی برای تصمیم‌گیری کاربر آماده شد.`,
              paretoRun.savedVariant?.id ?? finalPool[0].id
            );
          } catch (err) {
            logEvent(
              session.id,
              'warn',
              'validation',
              `بهینه‌سازی پارتو TP/SL انجام نشد: ${err instanceof Error ? err.message : String(err)}`
            );
          }
          await yieldTick();
        }
      }

      if (ctrl.stopped) {
        session = {
          ...session,
          status: 'stopped',
          finishedAt: Date.now(),
          updatedAt: Date.now(),
        };
        upsertDiscoverySession(session);
        logEvent(session.id, 'warn', 'system', 'جلسه توسط کاربر متوقف شد.');
      } else if (ctrl.paused) {
        session = {
          ...session,
          status: 'paused',
          updatedAt: Date.now(),
        };
        upsertDiscoverySession(session);
        logEvent(session.id, 'info', 'system', 'جلسه موقتاً متوقف (Paused) شد و آماده ادامه است.');
      } else {
        session = {
          ...session,
          status: 'completed',
          progress: { ...session.progress, phase: 'done' },
          finishedAt: Date.now(),
          updatedAt: Date.now(),
        };
        upsertDiscoverySession(session);
        logEvent(
          session.id,
          'success',
          'system',
          `پایان موفقیت‌آمیز جلسه | کاندیدها: ${session.progress.candidatesCreated} | اعتبارسنجی‌شده: ${session.progress.validatedCount} | نیازمند آزمایش: ${session.progress.needsMoreTestingCount} | ردشده: ${session.progress.rejectedCount}`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const latest = getDiscoverySession(session.id) ?? session;
      upsertDiscoverySession({
        ...latest,
        status: 'failed',
        lastError: msg,
        finishedAt: Date.now(),
        updatedAt: Date.now(),
      });
      logEvent(session.id, 'error', 'system', `خطا در اجرای جلسه: ${msg}`);
    } finally {
      ctrl.running = false;
      activeControllers.delete(sessionId);
    }
  })();

  return started;
}

export function pauseDiscoverySession(sessionId: string): DiscoverySession {
  const s = getDiscoverySession(sessionId);
  if (!s) throw new StorageError('جلسه کشف یافت نشد', 'NOT_FOUND');
  const ctrl = activeControllers.get(sessionId);
  if (ctrl) ctrl.paused = true;
  const updated: DiscoverySession = {
    ...s,
    status: s.status === 'running' ? 'paused' : s.status,
    updatedAt: Date.now(),
  };
  upsertDiscoverySession(updated);
  return updated;
}

export function stopDiscoverySession(sessionId: string): DiscoverySession {
  const s = getDiscoverySession(sessionId);
  if (!s) throw new StorageError('جلسه کشف یافت نشد', 'NOT_FOUND');
  const ctrl = activeControllers.get(sessionId);
  if (ctrl) ctrl.stopped = true;
  const updated: DiscoverySession = {
    ...s,
    status: 'stopped',
    finishedAt: Date.now(),
    updatedAt: Date.now(),
  };
  upsertDiscoverySession(updated);
  return updated;
}
