import type { Candle } from '../../../types/market';
import type {
  TrendKnowledgeSignal,
  TrendModel,
  TrendModelVersion,
} from '../../../types/trendForensics';
import { VALIDATED_MODEL_STATUSES } from '../defaults';
import { applyCalibration, scoreModelAtBar } from '../models/patternModels';

/**
 * Controlled Read-Only Integration Adapter (`TrendPatternKnowledgeAdapter`)
 * exposing validated Trend Forensics models to Adaptive Intelligence v13 / Decision Replay.
 *
 * STRICT SAFEGUARDS:
 * - DISABLED by default (`enabled = false`).
 * - Exposes ONLY validated models (`validation_passed`, `frozen_ready`, `deployed`).
 * - Strictly read-only (`readOnly: true`) — NEVER executes trades or mutates Router state.
 */
export function buildTrendKnowledgeSignals(params: {
  enabled: boolean;
  models: TrendModel[];
  versionsByModelId: Map<string, TrendModelVersion>;
  candles: Candle[];
  featureRows: Array<Record<string, number | null>>;
  barIndices?: number[];
}): {
  enabled: boolean;
  eligibleModelsCount: number;
  rejectedModelsCount: number;
  signals: TrendKnowledgeSignal[];
  noteFa: string;
} {
  if (!params.enabled) {
    return {
      enabled: false,
      eligibleModelsCount: 0,
      rejectedModelsCount: params.models.length,
      signals: [],
      noteFa: 'آداپتور دانش الگوهای روند به‌طور پیش‌فرض غیرفعال است. برای استفاده اختیاری در ممیزی Adaptive v13 آن را فعال کنید.',
    };
  }

  const eligibleModels = params.models.filter(
    (m) => !m.archivedAt && VALIDATED_MODEL_STATUSES.has(m.status) && params.versionsByModelId.has(m.id)
  );
  const rejectedCount = params.models.length - eligibleModels.length;

  const indices =
    params.barIndices && params.barIndices.length > 0
      ? params.barIndices
      : params.candles.length > 0
        ? [params.candles.length - 1]
        : [];

  const signals: TrendKnowledgeSignal[] = [];
  for (const model of eligibleModels) {
    const version = params.versionsByModelId.get(model.id)!;
    for (const barIdx of indices) {
      if (barIdx < 0 || barIdx >= params.candles.length) continue;
      const c = params.candles[barIdx];
      if (c.status === 'forming') continue;
      const rawFeats = params.featureRows[barIdx];
      if (!rawFeats) continue;

      const rawScore = Number(
        scoreModelAtBar({ artifact: version.artifact, rawFeatures: rawFeats, candles: params.candles, barIdx }).toFixed(4)
      );
      if (rawScore < version.policy.threshold) continue;

      signals.push({
        modelId: model.id,
        modelName: model.name,
        modelVersion: version.version,
        modelStatus: model.status,
        direction: model.direction,
        barIdx,
        barTimeMs: c.closeTime,
        rawScore,
        calibratedProbability: applyCalibration(rawScore, version.calibration),
        readOnly: true,
        noteFa: 'سیگنال فقط‌خواندنی از مدل تاییدشده — بدون اجرای خودکار معامله',
      });
    }
  }

  return {
    enabled: true,
    eligibleModelsCount: eligibleModels.length,
    rejectedModelsCount: rejectedCount,
    signals,
    noteFa: `${eligibleModels.length} مدل تاییدشده به صورت فقط‌خواندنی متصل است (${rejectedCount} مدل غیرمعتبر فیلتر شد).`,
  };
}
