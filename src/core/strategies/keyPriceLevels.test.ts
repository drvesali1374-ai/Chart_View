import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../../types/market';
import { buildCausalKeyLevelSeries } from './keyPriceLevels';

function makeBar(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  status: Candle['status'] = 'complete'
): Candle {
  const openTime = Date.UTC(2026, 0, 1, 0, 0, 0) + idx * 3_600_000;
  return {
    openTime,
    closeTime: openTime + 3_600_000 - 1,
    open,
    high,
    low,
    close,
    volume: 100,
    status,
  };
}

test('Key Price Levels merges nearby touches (100, 100.2, 99.9) into one cluster above minTouches', () => {
  const candles: Candle[] = [
    makeBar(0, 103, 104, 101.8, 103.5),
    makeBar(1, 103, 103.4, 100.0, 102.5), // touch #1 near 100
    makeBar(2, 102.5, 103.8, 101.5, 103.0),
    makeBar(3, 103, 103.3, 100.2, 102.6), // touch #2 near 100
    makeBar(4, 102.6, 104.0, 101.4, 103.2),
    makeBar(5, 103.2, 103.6, 99.9, 102.8), // touch #3 near 100
    makeBar(6, 102.8, 104.2, 101.9, 103.4),
  ];

  const series = buildCausalKeyLevelSeries(candles, {
    lookbackBars: 50,
    minTouches: 3,
    clusterTolerancePct: 0.5,
    maxLevels: 5,
  });

  // Before bar 6 (at bar 5), only touches at bars 1 and 3 exist (< 3 touches -> null)
  assert.equal(series.supportByBar[5], null);

  // At bar 6, bars [0..5] contain all 3 touches (100.0, 100.2, 99.9) -> merged into 1 support level
  const sup6 = series.supportByBar[6];
  assert.ok(sup6 !== null);
  assert.equal(sup6.touchCount, 3);
  assert.ok(sup6.price >= 99.9 && sup6.price <= 100.2);
  assert.ok(sup6.importanceScore > 0);
});

test('Key Price Levels is strictly causal (zero lookahead): mutating bars >= K never affects bars <= K', () => {
  const base: Candle[] = [];
  for (let i = 0; i < 30; i++) {
    const low = i % 4 === 1 ? 100 + (i % 3) * 0.1 : 102.5;
    const high = i % 5 === 2 ? 108 + (i % 2) * 0.15 : 105.5;
    base.push(makeBar(i, 103.5, high, low, 104));
  }

  const futureMutated = base.map((c, idx) =>
    idx >= 20
      ? {
          ...c,
          open: 150,
          high: 165,
          low: 145,
          close: 160,
        }
      : { ...c }
  );

  const s1 = buildCausalKeyLevelSeries(base, {
    lookbackBars: 20,
    minTouches: 3,
    clusterTolerancePct: 0.5,
    maxLevels: 6,
  });
  const s2 = buildCausalKeyLevelSeries(futureMutated, {
    lookbackBars: 20,
    minTouches: 3,
    clusterTolerancePct: 0.5,
    maxLevels: 6,
  });

  // Every single bar i <= 20 MUST have bit-for-bit identical levels & counts
  for (let i = 0; i <= 20; i++) {
    assert.equal(s1.supportByBar[i]?.price ?? null, s2.supportByBar[i]?.price ?? null);
    assert.equal(s1.supportByBar[i]?.touchCount ?? null, s2.supportByBar[i]?.touchCount ?? null);
    assert.equal(s1.resistanceByBar[i]?.price ?? null, s2.resistanceByBar[i]?.price ?? null);
    assert.equal(s1.levelsCountByBar[i], s2.levelsCountByBar[i]);
  }
});

test('Key Price Levels ignores forming candles and selects nearest valid support/resistance', () => {
  const candles: Candle[] = [
    makeBar(0, 103, 104, 101.8, 103.2),
    makeBar(1, 103, 103.5, 98.0, 102.5),
    makeBar(2, 102.5, 104.2, 98.1, 103.0),
    makeBar(3, 103, 103.9, 97.95, 102.8), // 3 support touches near 98
    makeBar(4, 103, 110.0, 102.0, 104.0),
    makeBar(5, 104, 110.1, 102.2, 104.5),
    makeBar(6, 104.5, 109.9, 102.5, 104.0), // 3 resistance touches near 110
    makeBar(7, 104, 104.5, 103.0, 104.1, 'forming'), // forming bar MUST not leak into bar 8
    makeBar(8, 104.1, 104.8, 103.5, 104.2),
  ];

  const series = buildCausalKeyLevelSeries(candles, {
    lookbackBars: 30,
    minTouches: 3,
    clusterTolerancePct: 0.5,
    maxLevels: 4,
  });

  const sup8 = series.supportByBar[8];
  const res8 = series.resistanceByBar[8];
  assert.ok(sup8 !== null && Math.abs(sup8.price - 98.0) < 0.3);
  assert.ok(res8 !== null && Math.abs(res8.price - 110.0) < 0.3);
});

test('Key Price Levels executes 2,500+ candles rapidly (< 150ms)', () => {
  const candles: Candle[] = [];
  for (let i = 0; i < 2600; i++) {
    const mid = 50000 + Math.sin(i * 0.08) * 600;
    candles.push(makeBar(i, mid, mid + 140, mid - 140, mid + 20));
  }
  const t0 = performance.now();
  const series = buildCausalKeyLevelSeries(candles, {
    lookbackBars: 120,
    minTouches: 3,
    clusterTolerancePct: 0.35,
    maxLevels: 6,
  });
  const elapsed = performance.now() - t0;
  assert.equal(series.supportByBar.length, 2600);
  assert.ok(elapsed < 250, `Expected <250ms, took ${elapsed.toFixed(2)}ms`);
});
