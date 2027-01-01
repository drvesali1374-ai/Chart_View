# طرح معماری و گزارش اجرایی آزمایشگاه تحلیل، کشف و پیش‌بینی روند (Chart View v14)

این سند معماری فنی، طراحی پایگاه‌داده، اندپوینت‌های API، بنچمارک واقعی روی داده `binance_futures_XRPUSDT_5m`، محدودیت‌های صادقانه و ماتریس چهار‌سطحی وضعیت تکمیل **Trend Forensics & Discovery Lab (v14)** را مستند می‌کند.

---

## ۱. اصول طراحی و محدودیت‌های علمی

- **حفظ کامل بخش‌های قبلی**: فایل‌های `src/core/strategies/trendStagedStrategy.ts` و `src/core/strategies/fakeBreakoutStrategy.ts` بدون تغییر باقی مانده‌اند. موتورهای Research Lab، Discovery، Adaptive v13، Early Warning، Router و Health Monitor تضعیف نشده‌اند.
- **عدم نگاه به آینده (Strict Zero Look-Ahead)**:
  - فقط کندل‌های بسته‌شده (`status !== 'forming'`) پردازش می‌شوند.
  - زمان `retrospectiveStartTime` (شروع واقعی حرکت پس از وقوع) و `firstKnownAt` (نخستین زمان علّی شناخته‌شدن رویداد) به‌صورت جداگانه ذخیره و نمایش داده می‌شوند.
  - روش‌های برچسب‌زنی `Trend Scanning` و `Triple Barrier` صرفاً **label-only** هستند و هرگز به‌عنوان ویژگی ورودی استفاده نمی‌شوند.
  - بازه **Frozen Holdout** از کشف روند، خوشه‌بندی ژنوم، بهینه‌ساز Pareto و ارزیابی پیش‌فرض قفل شده است (`discovery + validation` با بافر Purge).
- **صداقت آماری و کیفیت داده**:
  - فیلدهای مفقود `takerBuy*` و `quoteVolume` هرگز با CLV proxy یا صفر پر نمی‌شوند.
  - اسلات‌های `derivatives` (Funding/OI) تا زمان ورود داده واقعی `null` باقی می‌مانند.
  - امتیازهای شباهت/الگوی خام تا زمان کالیبراسیون خارج از نمونه (`fitModelCalibration`) هرگز به‌عنوان «احتمال» نمایش داده نمی‌شوند (`کالیبره‌نشده`).
  - در دفتر کل پیش‌بینی‌ها (**Prediction Ledger**)، رکوردهای `FAILED` دقیقاً هم‌ردیف `SUCCESS`، `NEUTRAL` و `PENDING` نمایش داده می‌شوند.
  - داده‌های `simulator_spot_BTCUSDT_5m` و `Null-Market` صراحتاً به‌عنوان مصنوعی برچسب می‌خورند.
- **سازگاری کامل با Chart View Offline**: پیاده‌سازی ۱۰۰٪ در TypeScript و Node.js خالص (بدون وابستگی به Python).

---

## ۲. معماری ماژول‌ها

### لایه هسته خالص (`/src/core/trendForensics/`)
- `defaults.ts`: تنظیمات پیش‌فرض، برچسب‌های فارسی، `stableFingerprint` و `normalizeConfig`.
- `segmentation/trendSegmentation.ts`: بخش‌بندی چندروشی (`Trend Scanning`, `Directional Change`, `Change Point`, `Triple Barrier`) و ترکیب اجماعی با `MFE/MAE`، پولبک، `HH/HL/LH/LL` و کارایی مسیر.
- `features/forensicsFeatures.ts`: بازاستفاده از `buildAdaptiveFeatureSeries` (مشتق‌شده از ماتریس ویژگی Discovery) همراه با ویژگی‌های ساختار کندل، نوسان Parkinson/Garman-Klass/Vol-of-Vol، `MACD/ATR`، `ADX/+DI/-DI`، `ROC 5/12/24`، هم‌ترازی علّی Cross-Asset (`aux.closeTime <= primary.closeTime`) و گیت سخت‌گیرانه `orderflow_native`.
- `snapshots/anatomy.ts`: برش ۶ مرحله‌ای علّی چرخه عمر روند (`pre_trend`, `early_trigger`, `initial_impulse`, `trend_development`, `maturity_exhaustion`, `termination_reversal`).
- `controls/matchedControls.ts`: انتخاب کنترل‌های هم‌تراز غیرروند بر اساس سه‌دهک ATR علّی، بلاک سشن UTC و باند حجم درون همان Split.
- `statistics/discoveryStats.ts`: تفکیک صعودی/نزولی، Cohen's d، Cliff's Delta، بوت‌استرپ بلاکی، p-value و اصلاح چندآزمونی **Benjamini-Hochberg FDR (q-value)**، پایداری علامت در بلاک‌های زمانی و `N_eff` واقعی غیرهم‌پوشان.
- `clustering/genomeEngine.ts`: مقیاس‌گذاری مقاوم فقط روی Discovery، خوشه‌بندی `K-Means` / `Hierarchical` / `K-Medoids` / `Cosine`، فاصله `DTW` با پنجره Sakoe-Chiba، استخراج Motif/Discord با Matrix Profile، Shapeletهای تمایزگر و ساخت ژنوم روند با شناسه یکتای جهت‌دار (`gen_${runId}_${direction}_${idx}`).
- `models/patternModels.ts`: پنج الگوریتم توصیفی JSON (بدون `eval`): `prototype_matching`, `sequence_dtw`, `rule_based`, `logistic_regression`, `shallow_decision_tree` + بررسی سازگاری انتقال + کالیبراسیون خارج از نمونه.
- `resolver/outcomeResolver.ts`: حل‌وفصل Idempotent (`PENDING -> SUCCESS | FAILED | NEUTRAL | EXPIRED | INVALIDATED`) با Lead Time دوگانه و معیارهای تفکیک‌شده Precision, Recall, F1, False Alarms/1k bars, `N_eff`.
- `optimizer/forensicsOptimizer.ts`: بهینه‌ساز چندهدفه Pareto اختصاصی (قفل‌شده از Holdout) با سه پروفایل فارسی.
- `adapter/knowledgeAdapter.ts`: آداپتور فقط‌خواندنی برای سیستم تطبیقی v13 (به‌طور پیش‌فرض غیرفعال و محدود به مدل‌های تاییدشده).
- `orchestrator.ts`: پایپ‌لاین کامل، `runTrendNullMarketSanityCheck` (بازاستفاده از `generateNullMarketCandles`)، تولید فرضیه آفلاین و سازنده داده لایه نمودار.

### لایه سرور و SQLite Schema v6
- `/server/db.ts`: مهاجرت غیرمخرب `CURRENT_SCHEMA_VERSION = 6` با ۱۳ جدول جدید:
  `trend_forensics_runs`, `trend_events`, `trend_feature_snapshots`, `trend_genomes`, `trend_hypotheses`, `trend_experiments`, `trend_patterns`, `trend_models`, `trend_model_versions`, `trend_model_deployments`, `trend_predictions`, `trend_prediction_outcomes`, `trend_model_metrics`.
- `/server/trendForensicsStore.ts`: CRUD پارامتری‌شده، نسخه‌گذاری تغییرناپذیر مدل (`INSERT OR IGNORE`)، حل‌وفصل Idempotent، و یکپارچگی کامل با Backup/Restore.
- `/server/trendForensicsRunner.ts`: اجرای ناهمگام قابل بازیابی/توقف/ادامه/لغو با قفل Holdout از طریق `createOrResetResearchSplit` و `sliceCandlesForSplit`.
- `/server/trendForensicsResolver.ts` و اتصال به `/server/ingestion.ts` و راه‌اندازی سرور در `/server.ts`.
- `/server/trendForensicsRoutes.ts`: REST API کامل زیر مسیر `/api/trend-forensics/*`.
- `/server/geminiResearcher.ts`: افزودن `proposeTrendForensicsHypothesesWithGemini` با Evidence Packet فشرده JSON، مدل `gemini-helium`، سهمیه مشترک و اعتبارسنجی دقیق ویژگی‌های مجاز.

### لایه رابط کاربری (فارسی RTL) و نمودار
- `/src/services/trendForensicsApi.ts` و `/src/components/trendForensics/*` (۸ تب تخصصی).
- تب هفتم `تحلیل روند` در `TopNav.tsx` و مدیریت state پایدار `trendForensicsWorkspace` در `App.tsx`.
- لایه مستقل `trend_forecast_overlay_v1` در `src/core/strategyLayer.ts` و نوار ابزار فیلتر در `ChartWorkspace.tsx` (نمایش هم‌زمان `SUCCESS` / `FAILED` / `PENDING`، خط‌چین Lead Time و بازه ژنوم).

---

## ۳. نتایج واقعی بنچمارک روی `binance_futures_XRPUSDT_5m`

داده‌های واقعی ذخیره‌شده در `candles` (`2,000` کندل `5m` بسته‌شده با `orderflow_native`: `takerBuyBaseVolume` و `quoteVolume` کامل `2000/2000`).  
*(تذکر شفاف: فیلد `datasets.candle_count` در فراداده قدیمی عدد `25,921` را نشان می‌دهد، اما در جدول `candles` دقیقاً `2,000` ردیف موجود است.)*

- **پوشش ویژگی‌های واقعی در `15m` (پس از اصلاح کلیدهای ماتریس Discovery روی `533` کندل غیرHoldout)**:
  - `takerImbalance1`: `533/533` | `takerImbalance3`: `531/533` | `orderflowAbsorption`: `520/533`
  - `volumeRatio`: `523/533` | `compressionStreak`: `533/533` | `bbWidthPct`: `489/533`
  - `rsi14`: `519/533` | `adx14`: `506/533`
- **اجرای کامل از طریق رابط کاربری (`XRPUSDT · 15m`, Holdout قفل‌شده = `134` کندل)**:
  - روندهای اجماعی: `35` (`18` صعودی، `17` نزولی)
  - یافته‌های عبوری از BH-FDR: `0` از `61` ویژگی علّی (صادقانه برای نمونه کوتاه ~5.5 روزه)
  - ژنوم‌ها: `6` خانواده متمایز (`3` صعودی + `3` نزولی) | موتیف: `2` | دیسکورد: `2` | شپلت: `0`
  - آزمون Null-Market (`random_walk`, `volatility_clustered_rw`): میانگین یافته کاذب `0.0` در برابر `0` یافته واقعی (`موفق`)
  - ذخیره مدل `خانواده نزولی #3 (prototype_matching)` و اجرای Zero-Shot روی `XRPUSDT (15m)`:
    - کل پیش‌بینی‌های دفتر کل: `23` (`7` `SUCCESS`، `15` `FAILED`، `1` `NEUTRAL`، `0` `PENDING`)
    - `Precision`: `31.8%` | `Recall`: `7.1%` | `F1`: `0.1166` | هشدار کاذب / ۱۰۰۰ کندل: `30.86` | `Lead Time (علّی)`: `0.14` کندل | وضعیت کالیبراسیون: `کالیبره‌نشده`
- **بنچمارک `1h` (`168` کندل، `134` ارزیابی‌شده، `34` Holdout قفل‌شده)**:
  - روندهای اجماعی: `10` (`6` صعودی، `4` نزولی)، `0` یافته FDR، `2` ژنوم، `2` موتیف، `2` دیسکورد.

---

## ۴. اشکالات مهم کشف و رفع‌شده حین تست مرورگر واقعی

1. ناهماهنگی ۵ نام کلید در `forensicsFeatures.ts` هنگام خواندن ماتریس ویژگی Discovery (`volumeRatio20`, `compressionBars`, `bbWidthPercentile`, `takerImbalance`, `takerImbalanceMa3`) که باعث `null` شدن کاذب Orderflow واقعی می‌شد — برطرف شد و پوشش به `520–533/533` رسید.
2. تداخل شناسه ژنوم‌های صعودی و نزولی در `genomeEngine.ts` (`direction[0]` که برای هر دو `'b'` بود) باعث بازنویسی در SQLite می‌شد — با `direction` کامل رفع شد و هر ۶ ژنوم مجزا نمایش داده می‌شوند.
3. ناهماهنگی احتمالی اندیس ویژگی در بازه Purge حین ارزیابی مدل روی `discovery + validation` در `trendForensicsRoutes.ts` — محاسبه ماتریس ویژگی دقیقاً روی `evalCandles` فاقد Holdout منتقل شد.

---

## ۵. ماتریس وضعیت تکمیل (۴ سطحی و صادقانه)

| مؤلفه | پیاده‌سازی | تست واحد / Build | اجرا روی داده واقعی | اعتبارسنجی آماری معنادار |
| :--- | :---: | :---: | :---: | :---: |
| بخش‌بندی چندروشی و تفکیک علّی/پس‌نگر | بله | بله | بله (`XRPUSDT 15m/1h`) | نیازمند تاریخچه بلندتر |
| ویژگی‌های ۶۱‌گانه علّی و Orderflow بومی | بله | بله | بله (`533/533`) | خیر (`0` عبوری از FDR) |
| آناتومی ۶ مرحله و کنترل هم‌تراز | بله | بله | بله | خیر (نمونه محدود) |
| ژنوم روند، DTW، Matrix Profile و Shapelet | بله | بله | بله (`6` ژنوم، `4` موتیف/دیسکورد) | خیر (کاندید پژوهشی) |
| کتابخانه مدل، نسخه‌گذاری و دفتر کل پیش‌بینی | بله | بله | بله (`23` رکورد ثبت‌شده) | خیر (`Precision 31.8%`، کالیبره‌نشده) |
| پژوهشگر آفلاین، Gemini AI و Null-Market | بله | بله | بله (آفلاین و Null-Market) | Gemini اختیاری نیازمند کلید سرور |
| بهینه‌ساز Pareto قفل‌شده از Holdout | بله | بله | بله (باز کردن و آماده‌سازی UI) | نیازمند داده بیشتر |
| لایه نمودار پیش‌بینی و واکنش‌گرایی دسکتاپ/موبایل | بله | بله | بله (بدون خطای کنسول) | — |

## ۶. محدودیت‌های فعلی

- تاریخچه واقعی ذخیره‌شده در `data/chart_view.db` برای `XRPUSDT` تنها `2,000` کندل `5m` (~7 روز) است؛ برای کسب توان آماری واقعی (عبور از BH-FDR و کالیبراسیون احتمال معتبر) نیاز به دریافت چند ماه تاریخچه واقعی از صرافی در بخش **دریافت و مدیریت داده‌ها** است.
- داده واقعی `Derivatives` (Funding Rate / Open Interest / Liquidations) در این نسخه دریافت نمی‌شود و اسلات‌های آن عمداً `null` می‌مانند.
- هیچ معاملات خودکار یا اتصال به حساب صرافی فعال نشده است.
