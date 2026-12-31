import type {
  AdaptiveRegimeId,
  AdaptiveSystemConfig,
  AdaptiveWarningLevel,
  DetectorId,
  EarlyWarningConfig,
  HealthMonitorConfig,
  OperationalChangeDefId,
  RiskGovernorConfig,
  RouterConfig,
  RouterMethodId,
  StrategyHealthStatus,
} from '../../types/adaptive';

export const REGIME_LABELS_FA: Record<AdaptiveRegimeId, string> = {
  quiet_trend: 'روند آرام (Quiet Trend)',
  strong_volatile_trend: 'روند پرشتاب و پرنوسان',
  calm_range: 'رنج آرام (Calm Range)',
  choppy_high_vol: 'نوسان آشفته بدون روند',
  transition_uncertainty: 'گذار / ابهام ساختاری',
};

export const WARNING_LABELS_FA: Record<AdaptiveWarningLevel, string> = {
  none: 'عادی',
  watch: 'تحت نظر',
  elevated: 'هشدار میانی',
  critical: 'هشدار بحرانی تغییر',
};

export const DETECTOR_LABELS_FA: Record<DetectorId, string> = {
  ensemble: 'ترکیب هوشمند (Ensemble)',
  cusum: 'CUSUM دوطرفه نرمال',
  bocpd: 'BOCPD بیزی آنلاین',
  page_hinkley: 'Page-Hinkley رانش تدریجی',
  hmm_entropy: 'HMM فیلترشده ۵وضعیتی',
  ewma_vol: 'EWMA نسبت نوسان (پایه)',
};

export const CHANGE_DEF_LABELS_FA: Record<OperationalChangeDefId, string> = {
  variance_shift: 'جهش پایدار واریانس (≥۱.۸×)',
  mean_drift_shift: 'تغییر پایدار میانگین بازده (≥۰.۷۵σ)',
  efficiency_flip: 'چرخش کارایی مسیر (رنج ↔ روند)',
  behavior_cluster_flip: 'تغییر ساختار رفتاری چندعاملی',
};

export const HEALTH_STATUS_LABELS_FA: Record<StrategyHealthStatus, string> = {
  healthy: 'سالم',
  watch: 'زیر نظر',
  degraded: 'افت عملکرد',
  paused: 'توقف موقت',
  recovery: 'در حال بازیابی',
};

export const ROUTER_METHOD_LABELS_FA: Record<RouterMethodId, string> = {
  hybrid_transition_aware: 'روتر ترکیبی آگاه از گذار (پیشنهادی)',
  probability_based: 'تخصیص احتمالاتی رژیم',
  softmax_edge: 'تخصیص Softmax امیدریاضی',
  online_hedge: 'تجمیع آنلاین Hedge',
  health_weighted: 'تخصیص مبتنی بر سلامت',
  simple_regime_switch: 'سوئیچ ساده رژیم',
  equal_fixed_weight: 'وزن ثابت برابر',
};

export const DEFAULT_EARLY_WARNING_CONFIG: EarlyWarningConfig = {
  cusumThreshold: 4.1,
  cusumSlackK: 0.55,
  bocpdHazardRate: 0.025,
  bocpdMaxRunLength: 72,
  pageHinkleyThreshold: 5.2,
  pageHinkleyDelta: 0.12,
  hmmStayProb: 0.89,
  alertThresholdWatch: 0.44,
  alertThresholdElevated: 0.56,
  alertThresholdCritical: 0.72,
  hysteresisExitMargin: 0.09,
  minHoldBars: 3,
  featureWeights: {
    cusum: 0.25,
    bocpd: 0.35,
    pageHinkley: 0.10,
    hmmEntropy: 0.15,
    ewmaVol: 0.15,
  },
  useOrderflowIfAvailable: true,
  useMultiAssetIfAvailable: true,
};

export const DEFAULT_ROUTER_CONFIG: RouterConfig = {
  method: 'hybrid_transition_aware',
  allocationSmoothingAlpha: 0.22,
  rebalanceEveryBars: 6,
  minRebalanceDeltaPct: 7.5,
  minStrategyWeight: 0.04,
  maxStrategyWeight: 0.55,
  minCashReservePct: 0.08,
  transitionSensitivity: 0.72,
  correlationPenalty: 0.35,
  turnoverCostBps: 6,
  softmaxTemperature: 0.85,
  hedgeLearningRate: 0.18,
  minEdgeThresholdR: 0.0,
};

export const DEFAULT_HEALTH_MONITOR_CONFIG: HealthMonitorConfig = {
  rollingTradeWindow: 18,
  minTradesForPause: 10,
  cusumLossThreshold: 4.2,
  pageHinkleyThreshold: 4.8,
  adwinSensitivityZ: 2.15,
  watchHealthThreshold: 64,
  degradedHealthThreshold: 44,
  pauseHealthThreshold: 24,
  recoveryHealthThreshold: 58,
  recoveryMinTrades: 4,
  cooldownBars: 18,
  degradedWeightMultiplier: 0.45,
  recoveryWeightMultiplier: 0.65,
};

export const DEFAULT_RISK_GOVERNOR_CONFIG: RiskGovernorConfig = {
  maxPortfolioExposurePct: 100,
  maxSingleStrategyExposurePct: 60,
  maxLeverage: 1.25,
  maxPortfolioDrawdownPct: 14,
  hardStopDrawdownPct: 22,
  maxDailyTurnoverPct: 85,
  conflictResolutionMode: 'net_positions',
  noTradeTransitionThreshold: 0.86,
};

export function createDefaultAdaptiveConfig(datasetId: string): AdaptiveSystemConfig {
  return {
    datasetId,
    auxDatasetIds: [],
    timeframe: '15m',
    splitSegment: 'discovery_plus_validation',
    purgeBars: 8,
    initialCapital: 10_000,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
    randomSeed: 202612,
    enabledStrategyIds: [
      'trend_staged_v1',
      'fake_breakout_v1',
      'adaptive_donchian_v1',
      'adaptive_mean_reversion_v1',
    ],
    earlyWarning: { ...DEFAULT_EARLY_WARNING_CONFIG, featureWeights: { ...DEFAULT_EARLY_WARNING_CONFIG.featureWeights } },
    router: { ...DEFAULT_ROUTER_CONFIG },
    healthMonitor: { ...DEFAULT_HEALTH_MONITOR_CONFIG },
    riskGovernor: { ...DEFAULT_RISK_GOVERNOR_CONFIG },
    changeDefinitionForEval: 'variance_shift',
  };
}
