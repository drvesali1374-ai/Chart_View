import type express from 'express';
import { createDefaultAdaptiveConfig } from '../src/core/adaptive/defaults';
import { runAdaptiveSystemOptimizer } from '../src/core/adaptive/optimizer/adaptiveOptimizer';
import {
  buildAdaptiveChartOverlayData,
  executeAdaptivePipeline,
  makeAuxiliaryFeaturesForPipeline,
  runSyntheticControlledHealthTest,
  sliceCandlesForAdaptiveSplit,
  summarizeRunForMultiSymbol,
} from '../src/core/adaptive/orchestrator';
import { buildDecisionReplaySnapshot } from '../src/core/adaptive/replay/decisionReplay';
import { syncPromotedStrategies } from '../src/core/strategies/registry';
import { aggregateCandles, isTimeframeCompatible } from '../src/core/timeframes';
import type {
  AdaptiveOptimizerScope,
  AdaptiveSystemConfig,
  HealthMonitorConfig,
  MultiSymbolValidationEntry,
} from '../src/types/adaptive';
import type { TimeframeId } from '../src/types/market';
import {
  deleteAdaptiveOptimization,
  deleteAdaptiveRun,
  getAdaptiveRun,
  listAdaptiveOptimizations,
  listAdaptiveRuns,
  saveAdaptiveOptimization,
  saveAdaptiveRun,
} from './adaptiveStore';
import { listPromotedStrategies } from './discoveryStore';
import { getDataset, loadCandles } from './storage';

function loadSeriesForDataset(datasetId: string, targetTf: TimeframeId) {
  const ds = getDataset(datasetId);
  if (!ds) {
    throw new Error(`مجموعه داده ${datasetId} یافت نشد.`);
  }
  const effectiveTf = isTimeframeCompatible(ds.baseTimeframe, targetTf) ? targetTf : ds.baseTimeframe;
  const baseCandles = loadCandles(ds.id);
  const candles =
    effectiveTf === ds.baseTimeframe ? baseCandles : aggregateCandles(baseCandles, ds.baseTimeframe, effectiveTf);
  return { dataset: ds, timeframe: effectiveTf, candles };
}

function loadAuxDatasets(auxDatasetIds: string[], primaryId: string, targetTf: TimeframeId) {
  const auxList: Array<{ datasetId: string; symbol: string; timeframe: TimeframeId; candles: ReturnType<typeof loadCandles> }> = [];
  for (const id of auxDatasetIds) {
    if (!id || id === primaryId) continue;
    const ds = getDataset(id);
    if (!ds) continue;
    const tf = isTimeframeCompatible(ds.baseTimeframe, targetTf) ? targetTf : ds.baseTimeframe;
    const base = loadCandles(ds.id);
    const candles = tf === ds.baseTimeframe ? base : aggregateCandles(base, ds.baseTimeframe, tf);
    auxList.push({ datasetId: ds.id, symbol: ds.symbol, timeframe: tf, candles });
  }
  return makeAuxiliaryFeaturesForPipeline(auxList);
}

export function registerAdaptiveRoutes(app: express.Application): void {
  app.get('/api/adaptive/runs', (_req, res) => {
    try {
      res.json({ runs: listAdaptiveRuns(40) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در خواندن اجراهای سیستم تطبیقی' });
    }
  });

  app.get('/api/adaptive/runs/:id', (req, res) => {
    try {
      const run = getAdaptiveRun(req.params.id);
      if (!run) {
        res.status(404).json({ error: 'اجرای تطبیقی یافت نشد.' });
        return;
      }
      res.json({ run, chartOverlay: buildAdaptiveChartOverlayData(run) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در خواندن جزئیات اجرا' });
    }
  });

  app.delete('/api/adaptive/runs/:id', (req, res) => {
    try {
      deleteAdaptiveRun(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در حذف اجرا' });
    }
  });

  app.post('/api/adaptive/runs/execute', (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        config?: Partial<AdaptiveSystemConfig>;
        runName?: string;
        confirmHoldoutEvaluation?: boolean;
      };
      const datasetId = String(body.config?.datasetId ?? '').trim();
      if (!datasetId) {
        res.status(400).json({ error: 'انتخاب مجموعه داده الزامی است.' });
        return;
      }

      const defaults = createDefaultAdaptiveConfig(datasetId);
      const mergedConfig: AdaptiveSystemConfig = {
        ...defaults,
        ...(body.config ?? {}),
        datasetId,
        earlyWarning: {
          ...defaults.earlyWarning,
          ...(body.config?.earlyWarning ?? {}),
          featureWeights: {
            ...defaults.earlyWarning.featureWeights,
            ...(body.config?.earlyWarning?.featureWeights ?? {}),
          },
        },
        router: {
          ...defaults.router,
          ...(body.config?.router ?? {}),
        },
        healthMonitor: {
          ...defaults.healthMonitor,
          ...(body.config?.healthMonitor ?? {}),
        },
        riskGovernor: {
          ...defaults.riskGovernor,
          ...(body.config?.riskGovernor ?? {}),
        },
      };

      if (mergedConfig.splitSegment === 'holdout' && !body.confirmHoldoutEvaluation) {
        res.status(400).json({
          error: 'ارزیابی بخش Frozen Holdout تنها با تأیید صریح کاربر پس از اتمام طراحی مجاز است.',
        });
        return;
      }

      const loaded = loadSeriesForDataset(datasetId, mergedConfig.timeframe);
      mergedConfig.timeframe = loaded.timeframe;

      const promoted = listPromotedStrategies();
      syncPromotedStrategies(promoted);

      const auxAssets = loadAuxDatasets(mergedConfig.auxDatasetIds, datasetId, loaded.timeframe);

      const run = executeAdaptivePipeline({
        datasetId: loaded.dataset.id,
        symbol: loaded.dataset.symbol,
        exchange: loaded.dataset.exchange,
        marketType: loaded.dataset.marketType ?? 'spot',
        timeframe: loaded.timeframe,
        rawCandles: loaded.candles,
        auxAssets,
        promotedStrategies: promoted,
        config: mergedConfig,
        runName: body.runName,
      });

      saveAdaptiveRun(run);
      res.status(201).json({
        run,
        chartOverlay: buildAdaptiveChartOverlayData(run),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در اجرای سیستم تطبیقی' });
    }
  });

  app.post('/api/adaptive/runs/:id/replay', (req, res) => {
    try {
      const run = getAdaptiveRun(req.params.id);
      if (!run) {
        res.status(404).json({ error: 'اجرای تطبیقی یافت نشد.' });
        return;
      }
      const barIndex = Number(req.body?.barIndex ?? 0);
      const loaded = loadSeriesForDataset(run.config.datasetId, run.config.timeframe);
      const slice = sliceCandlesForAdaptiveSplit(
        loaded.candles,
        run.config.splitSegment,
        run.config.purgeBars
      );
      const snapshot = buildDecisionReplaySnapshot({
        run,
        candles: slice.candles,
        barIndex,
      });
      res.json({ snapshot });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در بازسازی Decision Replay' });
    }
  });

  app.post('/api/adaptive/optimize', (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        config?: Partial<AdaptiveSystemConfig>;
        scope?: AdaptiveOptimizerScope;
        trialsCount?: number;
        seed?: number;
      };
      const datasetId = String(body.config?.datasetId ?? '').trim();
      if (!datasetId) {
        res.status(400).json({ error: 'انتخاب مجموعه داده برای بهینه‌ساز الزامی است.' });
        return;
      }

      const scope: AdaptiveOptimizerScope =
        body.scope === 'early_warning' ||
        body.scope === 'router' ||
        body.scope === 'health_monitor' ||
        body.scope === 'joint'
          ? body.scope
          : 'joint';

      const defaults = createDefaultAdaptiveConfig(datasetId);
      const baseConfig: AdaptiveSystemConfig = {
        ...defaults,
        ...(body.config ?? {}),
        datasetId,
        earlyWarning: {
          ...defaults.earlyWarning,
          ...(body.config?.earlyWarning ?? {}),
          featureWeights: {
            ...defaults.earlyWarning.featureWeights,
            ...(body.config?.earlyWarning?.featureWeights ?? {}),
          },
        },
        router: {
          ...defaults.router,
          ...(body.config?.router ?? {}),
        },
        healthMonitor: {
          ...defaults.healthMonitor,
          ...(body.config?.healthMonitor ?? {}),
        },
        riskGovernor: {
          ...defaults.riskGovernor,
          ...(body.config?.riskGovernor ?? {}),
        },
      };

      const loaded = loadSeriesForDataset(datasetId, baseConfig.timeframe);
      baseConfig.timeframe = loaded.timeframe;

      const promoted = listPromotedStrategies();
      syncPromotedStrategies(promoted);
      const auxAssets = loadAuxDatasets(baseConfig.auxDatasetIds, datasetId, loaded.timeframe);

      const optimization = runAdaptiveSystemOptimizer({
        datasetId: loaded.dataset.id,
        symbol: loaded.dataset.symbol,
        exchange: loaded.dataset.exchange,
        marketType: loaded.dataset.marketType ?? 'spot',
        timeframe: loaded.timeframe,
        rawCandles: loaded.candles,
        auxAssets,
        promotedStrategies: promoted,
        baseConfig,
        scope,
        trialsCount: body.trialsCount ?? 16,
        seed: body.seed ?? baseConfig.randomSeed,
      });

      saveAdaptiveOptimization(optimization);
      res.status(201).json({ optimization });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در اجرای بهینه‌ساز تطبیقی' });
    }
  });

  app.get('/api/adaptive/optimizations', (_req, res) => {
    try {
      res.json({ optimizations: listAdaptiveOptimizations(30) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در خواندن تاریخچه بهینه‌ساز' });
    }
  });

  app.delete('/api/adaptive/optimizations/:id', (req, res) => {
    try {
      deleteAdaptiveOptimization(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در حذف نتیجه بهینه‌سازی' });
    }
  });

  app.post('/api/adaptive/multi-symbol', (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        datasetIds?: string[];
        config?: Partial<AdaptiveSystemConfig>;
      };
      const ids = Array.isArray(body.datasetIds) ? body.datasetIds.filter((s) => typeof s === 'string' && s.trim()) : [];
      if (ids.length === 0) {
        res.status(400).json({ error: 'حداقل یک مجموعه داده باید برای ارزیابی چندنمادی انتخاب شود.' });
        return;
      }

      const promoted = listPromotedStrategies();
      syncPromotedStrategies(promoted);
      const entries: MultiSymbolValidationEntry[] = [];

      for (const id of ids.slice(0, 6)) {
        const defaults = createDefaultAdaptiveConfig(id);
        const cfg: AdaptiveSystemConfig = {
          ...defaults,
          ...(body.config ?? {}),
          datasetId: id,
          // Multi-symbol sweep strictly blocks Frozen Holdout consumption!
          splitSegment:
            body.config?.splitSegment === 'discovery' || body.config?.splitSegment === 'validation'
              ? body.config.splitSegment
              : 'discovery_plus_validation',
          earlyWarning: {
            ...defaults.earlyWarning,
            ...(body.config?.earlyWarning ?? {}),
            featureWeights: {
              ...defaults.earlyWarning.featureWeights,
              ...(body.config?.earlyWarning?.featureWeights ?? {}),
            },
          },
          router: { ...defaults.router, ...(body.config?.router ?? {}) },
          healthMonitor: { ...defaults.healthMonitor, ...(body.config?.healthMonitor ?? {}) },
          riskGovernor: { ...defaults.riskGovernor, ...(body.config?.riskGovernor ?? {}) },
        };

        const loaded = loadSeriesForDataset(id, cfg.timeframe);
        cfg.timeframe = loaded.timeframe;
        const run = executeAdaptivePipeline({
          datasetId: loaded.dataset.id,
          symbol: loaded.dataset.symbol,
          exchange: loaded.dataset.exchange,
          marketType: loaded.dataset.marketType ?? 'spot',
          timeframe: loaded.timeframe,
          rawCandles: loaded.candles,
          promotedStrategies: promoted,
          config: cfg,
        });
        entries.push(summarizeRunForMultiSymbol(run));
      }

      res.json({ entries });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در اعتبارسنجی چندنمادی' });
    }
  });

  app.post('/api/adaptive/synthetic-health-test', (req, res) => {
    try {
      const defaults = createDefaultAdaptiveConfig('synthetic');
      const healthConfig: HealthMonitorConfig = {
        ...defaults.healthMonitor,
        ...((req.body?.healthMonitor as Partial<HealthMonitorConfig> | undefined) ?? {}),
      };
      const report = runSyntheticControlledHealthTest(healthConfig);
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در آزمایش کنترل‌شده سلامت' });
    }
  });
}
