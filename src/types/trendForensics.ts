import type { DatasetDataTier, TimeframeId } from './market';
import type { SplitSegment } from './research';

export type DataTier = DatasetDataTier;
export type ResearchSplitSegment = SplitSegment | 'discovery_plus_validation' | 'full';

export type TrendDirection = 'bullish' | 'bearish';
export type TrendOutcomeDirection = TrendDirection | 'neutral';

export type TrendSegmentationMethodId =
  | 'trend_scanning'
  | 'directional_change'
  | 'change_point'
  | 'triple_barrier';

export type TrendStageId =
  | 'pre_trend'
  | 'early_trigger'
  | 'initial_impulse'
  | 'trend_development'
  | 'maturity_exhaustion'
  | 'termination_reversal';

export type TrendRunStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed';

export type TrendModelStatus =
  | 'draft'
  | 'research_candidate'
  | 'validation_passed'
  | 'frozen_ready'
  | 'deployed'
  | 'retired'
  | 'rejected';

export type TrendModelAlgorithmId =
  | 'prototype_matching'
  | 'sequence_dtw'
  | 'rule_based'
  | 'logistic_regression'
  | 'shallow_decision_tree';

export type TrendTransferMode = 'zero_shot' | 'target_calibrated';

export type TrendPredictionStatus =
  | 'PENDING'
  | 'SUCCESS'
  | 'FAILED'
  | 'NEUTRAL'
  | 'EXPIRED'
  | 'INVALIDATED';

export type TrendInferenceLevel = 'association' | 'predictive' | 'causal_evidence';

export type TrendClusteringMethodId = 'kmeans' | 'hierarchical' | 'kmedoids' | 'cosine';

export type TrendForensicsTabId =
  | 'overview'
  | 'events'
  | 'anatomy'
  | 'genomes'
  | 'library'
  | 'forecast'
  | 'researcher'
  | 'optimizer';

export interface TrendSegmentationConfig {
  enabledMethods: TrendSegmentationMethodId[];
  /** Horizons (in bars) for Trend Scanning OLS slope t-stat (label-only). */
  trendScanningHorizons: number[];
  /** Minimum |t-stat| for Trend Scanning labeler. */
  trendScanningMinTStat: number;
  /** Threshold in ATR multiples for Directional Change reversal detection. */
  directionalChangeAtrMult: number;
  /** Fallback percentage threshold if ATR is tiny. */
  directionalChangeMinPct: number;
  /** Change Point Detection penalty multiplier (higher -> fewer segments). */
  changePointPenalty: number;
  /** Minimum bars per detected segment. */
  minSegmentBars: number;
  /** Upper/lower barrier ATR multiple for Triple Barrier (label-only). */
  tripleBarrierAtrMult: number;
  /** Max holding horizon in bars for Triple Barrier (label-only). */
  tripleBarrierMaxBars: number;
  /** Minimum number of methods agreeing to promote a Consensus Trend Event. */
  consensusMinAgreement: number;
  /** Maximum bar tolerance when matching start indices across methods. */
  consensusToleranceBars: number;
  /** Minimum absolute move (%) for consensus event retention. */
  minEventMovePct: number;
  /** Minimum move in ATR multiples for consensus event retention. */
  minEventMoveAtr: number;
}

export interface TrendForensicsConfig {
  segmentation: TrendSegmentationConfig;
  /** Strictly causal offsets before event start (negative integers, e.g., [-24,-12,-6,-3,-1]). */
  preTrendOffsets: number[];
  /** Sequence window length (bars) prior to confirmation for DTW / Matrix Profile / Shapelets. */
  sequenceWindowBars: number;
  /** Clustering method for Trend Genome discovery. */
  clusteringMethod: TrendClusteringMethodId;
  /** Target cluster count (auto-bounded by sample size). */
  clusterCount: number;
  /** Matrix Profile motif subsequence lengths. */
  motifLengths: number[];
  /** Minimum matching score threshold for forecast generation. */
  matchingThreshold: number;
  /** Cooldown bars between same-direction predictions from the same model. */
  cooldownBars: number;
  /** Forecast evaluation horizon (bars) used by Outcome Resolver. */
  forecastHorizonBars: number;
  /** ATR multiple required in forecast direction for SUCCESS. */
  successAtrTarget: number;
  /** Adverse ATR multiple triggering FAILED. */
  failureAtrStop: number;
  /** Number of bootstrap resamples for effect size CIs. */
  bootstrapResamples: number;
  /** BH-FDR q-value threshold for feature discovery reporting. */
  fdrAlpha: number;
  /** Optional random seed for deterministic runs. */
  seed: number;
  /** Whether to include auxiliary dataset IDs for causal cross-asset context. */
  auxDatasetIds: string[];
  /** Run Null-Market sanity checks during full analysis. */
  runNullMarketCheck: boolean;
  /** Whether to use only real-data features (strictly respects dataTier). */
  strictDataTier: boolean;
  /** Split segment scope (never includes holdout unless explicit one-shot audit). */
  splitSegment: ResearchSplitSegment;
}

export interface TrendMethodDetection {
  method: TrendSegmentationMethodId;
  direction: TrendDirection;
  /** Retrospective start bar index & timestamp (label-only, NOT known in real time). */
  retrospectiveStartIdx: number;
  retrospectiveStartTime: number;
  /** First causal bar index & timestamp at which this detection was actually knowable. */
  firstKnownIdx: number;
  firstKnownAt: number;
  /** Retrospective end bar index & timestamp (label-only). */
  retrospectiveEndIdx: number;
  retrospectiveEndTime: number;
  /** First causal timestamp confirming the trend ended. */
  endConfirmedAt: number;
  /** True for future-looking labelers (Trend Scanning, Triple Barrier). */
  isLabelOnly: boolean;
  strengthScore: number;
  tStat: number | null;
  exitReason: string;
}

export interface TrendEvent {
  id: string;
  runId: string;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  direction: TrendDirection;
  /** Label-only retrospective start of the trend. */
  retrospectiveStartIdx: number;
  retrospectiveStartTime: number;
  /** Earliest causal moment the trend became detectable without look-ahead. */
  firstKnownIdx: number;
  firstKnownAt: number;
  /** Label-only retrospective end of the trend. */
  retrospectiveEndIdx: number;
  retrospectiveEndTime: number;
  /** Earliest causal moment the trend end was confirmed. */
  endConfirmedAt: number;
  startPrice: number;
  endPrice: number;
  firstKnownPrice: number;
  durationBars: number;
  confirmationLagBars: number;
  movePct: number;
  moveAtr: number;
  slopePerBarPct: number;
  tStat: number | null;
  pathEfficiency: number;
  mfePct: number;
  maePct: number;
  mfeAtr: number;
  maeAtr: number;
  maxPullbackPct: number;
  pullbackCount: number;
  avgPullbackDepthPct: number;
  hhCount: number;
  hlCount: number;
  lhCount: number;
  llCount: number;
  volatilityAtrPct: number;
  exitReason: string;
  /** Multi-method consensus metadata */
  agreementCount: number;
  totalMethodsEvaluated: number;
  agreedMethods: TrendSegmentationMethodId[];
  directionAgreementPct: number;
  startDeltaBars: number;
  confirmationDeltaBars: number;
  consensusConfidence: number;
  splitSegment: 'discovery' | 'validation' | 'holdout';
  dataTier: DataTier;
  isSyntheticData: boolean;
  genomeId?: string | null;
  methodDetections: TrendMethodDetection[];
}

export interface TrendFeatureMeta {
  id: string;
  labelFa: string;
  group:
    | 'candle_micro'
    | 'volatility'
    | 'volume_activity'
    | 'orderflow_native'
    | 'momentum_trend'
    | 'structure_htf'
    | 'psychology'
    | 'cross_asset'
    | 'time_session'
    | 'derivatives';
  requiresOrderflowNative: boolean;
  requiresCrossAsset: boolean;
  requiresDerivatives: boolean;
  descriptionFa: string;
}

export interface TrendFeatureSnapshot {
  id: string;
  runId: string;
  eventId: string | null;
  isControl: boolean;
  direction: TrendDirection;
  stage: TrendStageId;
  /** Relative offset in bars from retrospectiveStart (negative = pre_trend, 0+ = in-trend). */
  offsetBars: number;
  barIdx: number;
  barTimeMs: number;
  /** Close time of the closed bar actually observed (strictly causal). */
  observedCloseTimeMs: number;
  features: Record<string, number | null>;
  missingFeatureCount: number;
  splitSegment: 'discovery' | 'validation' | 'holdout';
}

export interface TrendControlMatch {
  eventId: string;
  controlBarIdx: number;
  controlTimeMs: number;
  direction: TrendDirection;
  priorVolTertile: number;
  utcSessionBlock: number;
  volumeBand: number;
  matchDistance: number;
  features: Record<string, number | null>;
}

export interface TrendFeatureStat {
  featureId: string;
  labelFa: string;
  group: TrendFeatureMeta['group'];
  direction: TrendDirection;
  stage: TrendStageId;
  offsetBars: number | null;
  rawN: number;
  controlN: number;
  effectiveN: number;
  missingRatePct: number;
  trendMean: number | null;
  trendMedian: number | null;
  trendStd: number | null;
  trendP25: number | null;
  trendP75: number | null;
  controlMean: number | null;
  controlMedian: number | null;
  controlStd: number | null;
  cohensD: number | null;
  cliffsDelta: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  pValue: number | null;
  fdrQValue: number | null;
  fdrSignificant: boolean;
  /** Fraction of chronological blocks keeping the same effect sign (0..100). */
  blockStabilityPct: number;
  blocksCount: number;
  permutationImportance: number | null;
  inferenceLevel: TrendInferenceLevel;
  unavailableReason: string | null;
}

export interface TrendStageAnatomy {
  stage: TrendStageId;
  labelFa: string;
  descriptionFa: string;
  direction: TrendDirection;
  sampleCount: number;
  effectiveSampleSize: number;
  topFeatures: TrendFeatureStat[];
  preTrendTrajectory?: Array<{
    offsetBars: number;
    featureId: string;
    labelFa: string;
    trendMedian: number | null;
    controlMedian: number | null;
    cohensD: number | null;
  }>;
}

export interface TrendMotifOrDiscord {
  id: string;
  kind: 'motif' | 'discord';
  lengthBars: number;
  primaryStartIdx: number;
  primaryStartTimeMs: number;
  matchStartIdx: number | null;
  matchStartTimeMs: number | null;
  distance: number;
  directionHint: TrendOutcomeDirection;
  normalizedPattern: number[];
  descriptionFa: string;
}

export interface TrendShapelet {
  id: string;
  featureId: string;
  direction: TrendDirection;
  lengthBars: number;
  values: number[];
  distanceThreshold: number;
  infoGain: number;
  separationScore: number;
  descriptionFa: string;
}

export interface TrendGenomeInstance {
  eventId: string;
  symbol: string;
  timeframe: TimeframeId;
  retrospectiveStartTime: number;
  firstKnownAt: number;
  retrospectiveEndTime: number;
  movePct: number;
  moveAtr: number;
  durationBars: number;
  similarityToMedoid: number;
  splitSegment: 'discovery' | 'validation' | 'holdout';
}

export interface TrendGenome {
  id: string;
  runId: string;
  name: string;
  direction: TrendDirection;
  descriptionFa: string;
  clusteringMethod: TrendClusteringMethodId;
  memberCount: number;
  effectiveSampleSize: number;
  medoidEventId: string;
  /** Feature IDs used in this Genome's vector space. */
  featureIds: string[];
  /** Representative scaled centroid / medoid vector (null where unavailable). */
  representativeVector: Record<string, number | null>;
  /** Representative causal pre-trend close-normalized sequence. */
  representativeSequence: number[];
  /** Typical (p25, median, p75) raw feature ranges. */
  featureRanges: Record<string, { p25: number; median: number; p75: number }>;
  avgInternalSimilarity: number;
  symbols: string[];
  timeframes: TimeframeId[];
  lifecycleDistribution: Record<TrendStageId, number>;
  discoveryStats: {
    eventCount: number;
    avgMovePct: number;
    avgMoveAtr: number;
    avgDurationBars: number;
    controlSeparationScore: number;
    bestFdrQValue: number | null;
  };
  validationStats: {
    eventCount: number;
    avgMovePct: number;
    avgMoveAtr: number;
    directionConsistencyPct: number;
    blockStabilityPct: number;
  } | null;
  schemaVersion: number;
  fingerprint: string;
  validityStatus: 'exploratory' | 'candidate' | 'validated' | 'weak' | 'insufficient_data';
  instances: TrendGenomeInstance[];
  createdAt: number;
}

export interface TrendScalerParams {
  method: 'robust_iqr' | 'zscore';
  featureIds: string[];
  centers: Record<string, number>;
  scales: Record<string, number>;
  missingRatePct: Record<string, number>;
  fitOnSegment: 'discovery';
  fitSampleCount: number;
}

export interface TrendRuleCondition {
  featureId: string;
  op: '>' | '>=' | '<' | '<=';
  threshold: number;
  weight?: number;
}

export interface TrendModelCalibration {
  isCalibrated: boolean;
  method: 'platt_oof' | 'isotonic_binned' | 'none';
  bins?: Array<{ scoreMin: number; scoreMax: number; empProb: number; count: number }>;
  slope?: number;
  intercept?: number;
  validationEce: number | null;
  validationBrier: number | null;
  sampleCount: number;
  noteFa: string;
}

export interface TrendModelMatchingPolicy {
  threshold: number;
  cooldownBars: number;
  deduplicationBars: number;
  invalidationAtrMult: number;
  horizonBars: number;
  successAtrTarget: number;
  failureAtrStop: number;
  requireDataTier: 'any' | 'orderflow_native';
}

export interface TrendModelArtifact {
  algorithm: TrendModelAlgorithmId;
  scaler: TrendScalerParams;
  featureIds: string[];
  /** Used by prototype_matching */
  prototypeVector?: Record<string, number | null>;
  /** Used by sequence_dtw */
  sequenceTemplate?: number[];
  sequenceLength?: number;
  dtwSakoeChibaBand?: number;
  /** Used by rule_based */
  rules?: TrendRuleCondition[];
  /** Used by logistic_regression */
  weights?: Record<string, number>;
  bias?: number;
  /** Used by shallow_decision_tree */
  tree?: TrendDecisionTreeNode;
}

export interface TrendDecisionTreeNode {
  kind: 'leaf' | 'split';
  score?: number;
  count?: number;
  featureId?: string;
  threshold?: number;
  left?: TrendDecisionTreeNode;
  right?: TrendDecisionTreeNode;
}

export interface TrendModelMetrics {
  id: string;
  modelId: string;
  modelVersion: number;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  splitSegment: 'discovery' | 'validation' | 'cross_symbol' | 'holdout_audit' | 'live_ledger';
  transferMode: TrendTransferMode | 'in_sample';
  sampleCount: number;
  effectiveSampleSize: number;
  statusBreakdown: Record<TrendPredictionStatus, number>;
  /** Separated prediction quality metrics (NOT trading PnL). */
  predictionMetrics: {
    precision: number | null;
    recall: number | null;
    f1: number | null;
    prAuc: number | null;
    rocAuc: number | null;
    brierScore: number | null;
    logLoss: number | null;
    calibrationErrorEce: number | null;
    falsePositiveRate: number | null;
    falseAlarmsPer1000Bars: number | null;
    trueTrendRecall: number | null;
    meanLeadTimeBars: number | null;
    medianLeadTimeBars: number | null;
    meanRetroLeadTimeBars: number | null;
    blockStabilityPct: number | null;
    avgMfeAtr: number | null;
    avgMaeAtr: number | null;
  };
  /** Optional simplified directional proxy (explicitly separated from trading backtest). */
  directionalProxyNoteFa: string;
  avgDirectedMovePct: number | null;
  evaluatedAt: number;
}

export interface TrendModelVersion {
  id: string;
  modelId: string;
  version: number;
  direction: TrendDirection;
  algorithm: TrendModelAlgorithmId;
  featureSchemaVersion: number;
  modelFingerprint: string;
  artifact: TrendModelArtifact;
  calibration: TrendModelCalibration;
  policy: TrendModelMatchingPolicy;
  sourceDatasetId: string;
  sourceSymbol: string;
  sourceTimeframe: TimeframeId;
  sourceDataTier: DataTier;
  sourceRunId: string | null;
  sourceGenomeId: string | null;
  notesFa: string;
  trainingMetrics: TrendModelMetrics | null;
  validationMetrics: TrendModelMetrics | null;
  isImmutable: boolean;
  createdAt: number;
}

export interface TrendModel {
  id: string;
  name: string;
  descriptionFa: string;
  direction: TrendDirection;
  algorithm: TrendModelAlgorithmId;
  status: TrendModelStatus;
  latestVersion: number;
  activeVersion: number;
  sourceSymbol: string;
  sourceTimeframe: TimeframeId;
  sourceDataTier: DataTier;
  sourceGenomeId: string | null;
  tags: string[];
  modelFingerprint: string;
  /** Optional cached metrics summary for table views. */
  validationSummary: {
    precision: number | null;
    recall: number | null;
    f1: number | null;
    falseAlarmsPer1000Bars: number | null;
    sampleCount: number;
    effectiveSampleSize: number;
    blockStabilityPct: number | null;
    isCalibrated: boolean;
  } | null;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}

export interface TrendPatternRecord {
  id: string;
  runId: string;
  name: string;
  descriptionFa: string;
  direction: TrendDirection;
  kind: 'genome' | 'motif' | 'discord' | 'shapelet' | 'rule';
  sourceGenomeId: string | null;
  featureIds: string[];
  conditions: TrendRuleCondition[];
  supportCount: number;
  effectiveSampleSize: number;
  effectSizeCohensD: number | null;
  fdrQValue: number | null;
  validationConsistent: boolean;
  createdAt: number;
}

export interface TrendCompatibilityReport {
  compatible: boolean;
  transferMode: TrendTransferMode;
  targetDatasetId: string;
  targetSymbol: string;
  targetTimeframe: TimeframeId;
  targetDataTier: DataTier;
  requiredFeatures: string[];
  availableFeatures: string[];
  missingFeatures: string[];
  orderflowMismatch: boolean;
  timeframeMismatch: boolean;
  warnings: string[];
  canRunZeroShot: boolean;
  canRunTargetCalibrated: boolean;
}

export interface TrendModelDeployment {
  id: string;
  modelId: string;
  modelVersion: number;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  transferMode: TrendTransferMode;
  compatibility: TrendCompatibilityReport;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface TrendPrediction {
  id: string;
  deploymentId: string | null;
  modelId: string;
  modelName: string;
  modelVersion: number;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  direction: TrendDirection;
  transferMode: TrendTransferMode;
  /** Strictly causal timestamp of the closed candle that triggered this forecast. */
  triggerBarIdx: number;
  triggerTimeMs: number;
  triggerPrice: number;
  atrAtTrigger: number;
  /** Raw uncalibrated similarity or model score (0..1). NEVER labeled as Probability. */
  rawScore: number;
  /** Strictly null unless model calibration is validated out-of-fold. */
  calibratedProbability: number | null;
  horizonBars: number;
  targetAtrPrice: number;
  invalidationPrice: number;
  expiresAtMs: number;
  status: TrendPredictionStatus;
  featureSnapshot: Record<string, number | null>;
  matchedGenomeId: string | null;
  similarInstances: Array<{
    eventId: string;
    symbol: string;
    timeMs: number;
    movePct: number;
    similarity: number;
  }>;
  triggerReasonFa: string;
  isSyntheticData: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface TrendPredictionOutcome {
  id: string;
  predictionId: string;
  resolvedStatus: Exclude<TrendPredictionStatus, 'PENDING'>;
  resolvedBarIdx: number;
  resolvedTimeMs: number;
  resolvedPrice: number;
  matchedEventId: string | null;
  retrospectiveStartTime: number | null;
  firstKnownAt: number | null;
  /** Bars from prediction trigger to retrospective start (positive = early forecast). */
  leadTimeFromRetroBars: number | null;
  /** Bars from prediction trigger to causal confirmation (positive = earlier than detection). */
  leadTimeFromFirstKnownBars: number | null;
  mfePct: number;
  maePct: number;
  mfeAtr: number;
  maeAtr: number;
  finalMovePct: number;
  finalMoveAtr: number;
  resolutionReasonFa: string;
  resolvedAt: number;
}

export interface TrendHypothesis {
  id: string;
  runId: string | null;
  source: 'offline_engine' | 'gemini_ai' | 'user';
  titleFa: string;
  statementFa: string;
  direction: TrendDirection;
  stage: TrendStageId;
  featureIds: string[];
  suggestedConditions: TrendRuleCondition[];
  rationaleFa: string;
  expectedMechanismFa: string;
  status: 'proposed' | 'tested_supported' | 'tested_rejected' | 'inconclusive';
  testResultSummary: {
    rawN: number;
    effectiveN: number;
    cohensD: number | null;
    fdrQValue: number | null;
    blockStabilityPct: number | null;
    inferenceLevel: TrendInferenceLevel;
    noteFa: string;
  } | null;
  createdAt: number;
}

export interface TrendExperiment {
  id: string;
  runId: string | null;
  hypothesisId: string | null;
  trialIndex: number;
  nameFa: string;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  configHash: string;
  testedFeaturesCount: number;
  rawPValue: number | null;
  fdrQValue: number | null;
  effectSize: number | null;
  outcome: 'supported' | 'rejected' | 'inconclusive';
  notesFa: string;
  createdAt: number;
}

export interface TrendNullMarketReport {
  runsCount: number;
  models: Array<'random_walk' | 'volatility_clustered_rw'>;
  realFdrSurvivorsCount: number;
  nullAvgFdrSurvivorsCount: number;
  nullFalseDiscoveryRatePct: number;
  passedSanityCheck: boolean;
  summaryFa: string;
}

export interface TrendForensicsSummary {
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  dataTier: DataTier;
  isSyntheticData: boolean;
  splitSegment: ResearchSplitSegment;
  totalBarsAnalyzed: number;
  closedBarsUsed: number;
  formingBarsExcluded: number;
  bullishEventsCount: number;
  bearishEventsCount: number;
  totalConsensusEvents: number;
  avgAgreementCount: number;
  discoveryEventsCount: number;
  validationEventsCount: number;
  holdoutLockedBars: number;
  featuresEvaluatedCount: number;
  fdrSurvivorsCount: number;
  totalTrialsLogged: number;
  multipleTestingWarning: boolean;
  genomesCount: number;
  motifsCount: number;
  discordsCount: number;
  shapeletsCount: number;
  nullMarketPassed: boolean | null;
  durationMs: number;
  warningsFa: string[];
}

export interface TrendForensicsRun {
  id: string;
  name: string;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  status: TrendRunStatus;
  progressPct: number;
  currentStepFa: string;
  config: TrendForensicsConfig;
  summary: TrendForensicsSummary | null;
  anatomies: TrendStageAnatomy[];
  featureStats: TrendFeatureStat[];
  motifsAndDiscords: TrendMotifOrDiscord[];
  shapelets: TrendShapelet[];
  nullMarketReport: TrendNullMarketReport | null;
  errorMessage: string | null;
  startedAt: number;
  updatedAt: number;
  completedAt: number | null;
}

export interface TrendForensicsOptimizerCandidate {
  id: string;
  labelFa: string;
  profile: 'balanced_robust' | 'high_recall' | 'low_false_alarm';
  configPatch: {
    directionalChangeAtrMult: number;
    consensusMinAgreement: number;
    matchingThreshold: number;
    forecastHorizonBars: number;
    clusterCount: number;
    sequenceWindowBars: number;
  };
  discoveryScore: number;
  validationScore: number;
  f1Score: number;
  recallScore: number;
  falseAlarmsPer1000Bars: number;
  blockStabilityPct: number;
  sampleCount: number;
  paretoRank: number;
  overfitGap: number;
}

export interface TrendForensicsOptimizerResult {
  id: string;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  evaluationsCount: number;
  holdoutTouched: false;
  candidates: TrendForensicsOptimizerCandidate[];
  allEvaluated: TrendForensicsOptimizerCandidate[];
  warningsFa: string[];
  durationMs: number;
  createdAt: number;
}

export interface TrendKnowledgeSignal {
  modelId: string;
  modelName: string;
  modelVersion: number;
  modelStatus: TrendModelStatus;
  direction: TrendDirection;
  barIdx: number;
  barTimeMs: number;
  rawScore: number;
  calibratedProbability: number | null;
  readOnly: true;
  noteFa: string;
}

export interface TrendForecastChartMarker {
  id: string;
  predictionId?: string;
  kind: 'prediction' | 'trend_event';
  direction: TrendDirection;
  status: TrendPredictionStatus | 'real_trend';
  /** Causal time at which the marker/forecast was actually known. */
  firstKnownAtMs: number;
  /** Retrospective start (shown distinctly with connector line when available). */
  retrospectiveStartTimeMs?: number | null;
  endTimeMs?: number | null;
  price: number;
  modelId?: string;
  modelName?: string;
  modelVersion?: number;
  rawScore: number;
  calibratedProbability: number | null;
  titleFa: string;
  detailFa: string;
  leadTimeBars?: number | null;
  mfeAtr?: number | null;
  maeAtr?: number | null;
}

export interface TrendForecastOverlayVisibility {
  showPredictions: boolean;
  showPending: boolean;
  showSuccess: boolean;
  showFailed: boolean;
  showNeutralExpired: boolean;
  showBullish: boolean;
  showBearish: boolean;
  showRealTrends: boolean;
  showRetroMarkers: boolean;
  showGenomeSpans: boolean;
  selectedModelId: string | 'all';
}

export interface TrendForecastOverlayData {
  runId?: string | null;
  labelFa: string;
  symbol: string;
  timeframe: TimeframeId;
  isSyntheticData: boolean;
  markers: TrendForecastChartMarker[];
  genomeSpans: Array<{
    eventId: string;
    genomeId: string;
    genomeName: string;
    direction: TrendDirection;
    startTimeMs: number;
    endTimeMs: number;
  }>;
  availableModels: Array<{ id: string; name: string }>;
}
