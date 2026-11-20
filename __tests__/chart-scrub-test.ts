import {
  SCRUB_ACTIVATE_X,
  SCRUB_FAIL_Y,
  SCRUB_HERO_MS,
  SCRUB_HOLD_MS,
  SCRUB_IDLE,
  chartPointY,
  chartValueScale,
  nextParentScrollMode,
  parentScrollMode,
  pointIndexFromX,
  pointXFromIndex,
  reduceScrub,
  scrubSelection,
  scrubTouchDecision,
  shouldEmitScrubHero,
} from '@/components/charts/scrub';

const series = [
  { timestamp: 1_000, value: 100 },
  { timestamp: 2_000, value: 140 },
  { timestamp: 3_000, value: 110 },
  { timestamp: 4_000, value: 150 },
];

describe('pointIndexFromX', () => {
  test('maps the ends and the nearest point, and clamps outside the plot', () => {
    // 4 points across 300px sit at 0, 100, 200, 300.
    expect(pointIndexFromX(0, 300, 4)).toBe(0);
    expect(pointIndexFromX(100, 300, 4)).toBe(1);
    expect(pointIndexFromX(149, 300, 4)).toBe(1);
    expect(pointIndexFromX(150, 300, 4)).toBe(2);
    expect(pointIndexFromX(300, 300, 4)).toBe(3);
    expect(pointIndexFromX(-40, 300, 4)).toBe(0);
    expect(pointIndexFromX(900, 300, 4)).toBe(3);
  });

  test('a single point, an empty series, or an unmeasured plot stays on the first index', () => {
    expect(pointIndexFromX(40, 300, 1)).toBe(0);
    expect(pointIndexFromX(40, 300, 0)).toBe(0);
    expect(pointIndexFromX(40, 0, 4)).toBe(0);
    expect(pointIndexFromX(Number.NaN, 300, 4)).toBe(0);
  });
});

describe('pointXFromIndex', () => {
  test('spaces indexes evenly and matches the inverse of pointIndexFromX at the nodes', () => {
    expect(pointXFromIndex(0, 300, 4)).toBe(0);
    expect(pointXFromIndex(1, 300, 4)).toBe(100);
    expect(pointXFromIndex(3, 300, 4)).toBe(300);
    expect(pointIndexFromX(pointXFromIndex(2, 300, 4), 300, 4)).toBe(2);
    expect(pointXFromIndex(5, 0, 4)).toBe(0);
  });
});

describe('chart point y', () => {
  test('pads the extremes so the stroke sits inside the plot', () => {
    const { pad, maxValue } = chartValueScale(0, 100);
    expect(pad).toBe(12);
    expect(maxValue).toBe(124);
    // shifted min is pad, shifted max is 100 + pad. Both land 12px in from the stroke box, which
    // gifted-charts places 10px below the plot top. 112 + 10 = 122, 12 + 10 = 22.
    expect(chartPointY(pad, maxValue, 124)).toBeCloseTo(122);
    expect(chartPointY(100 + pad, maxValue, 124)).toBeCloseTo(22);
  });

  test('a flat series sits on the midline of the stroke box', () => {
    const { pad, maxValue } = chartValueScale(40, 40);
    expect(chartPointY(pad, maxValue, 148)).toBeCloseTo(84);
  });
});

describe('scrub touch decision', () => {
  test('horizontal movement claims the touch, and wins when both axes cross together', () => {
    expect(scrubTouchDecision(SCRUB_ACTIVATE_X, 0, 0)).toBe('activate');
    expect(scrubTouchDecision(-SCRUB_ACTIVATE_X, SCRUB_FAIL_Y, 0)).toBe('activate');
    expect(scrubTouchDecision(SCRUB_ACTIVATE_X - 1, 0, 0)).toBe('wait');
  });

  test('vertical movement gives the touch back, and a still finger scrubs after the hold', () => {
    expect(scrubTouchDecision(0, SCRUB_FAIL_Y, 0)).toBe('fail');
    expect(scrubTouchDecision(0, -(SCRUB_FAIL_Y - 1), SCRUB_HOLD_MS - 1)).toBe('wait');
    expect(scrubTouchDecision(0, 0, SCRUB_HOLD_MS)).toBe('activate');
  });

  test('a late finger-down cannot unlock a scrub, and lifting always frees the page', () => {
    expect(nextParentScrollMode('locked', 'no-refresh')).toBe('locked');
    expect(nextParentScrollMode('locked', 'free')).toBe('free');
    expect(nextParentScrollMode('no-refresh', 'locked')).toBe('locked');
    expect(nextParentScrollMode('free', 'no-refresh')).toBe('no-refresh');
  });

  test('hero text waits out the gap, then the caller flushes whatever index is last', () => {
    expect(shouldEmitScrubHero(SCRUB_HERO_MS - 1)).toBe(false);
    expect(shouldEmitScrubHero(SCRUB_HERO_MS)).toBe(true);
  });
});

describe('scrub state', () => {
  test('finger down only blocks refresh, a horizontal move locks the page, release restores it', () => {
    expect(parentScrollMode('idle')).toBe('free');
    expect(parentScrollMode('pending')).toBe('no-refresh');
    expect(parentScrollMode('scrubbing')).toBe('locked');

    const pending = reduceScrub(SCRUB_IDLE, { type: 'down' });
    expect(pending).toEqual({ phase: 'pending', index: -1 });
    expect(parentScrollMode(pending.phase)).toBe('no-refresh');
    expect(reduceScrub(pending, { type: 'down' })).toBe(pending);

    const started = reduceScrub(pending, { type: 'begin', x: 0, width: 300, count: 4 });
    expect(started).toEqual({ phase: 'scrubbing', index: 0 });
    expect(parentScrollMode(started.phase)).toBe('locked');

    const same = reduceScrub(started, { type: 'move', x: 10, width: 300, count: 4 });
    expect(same).toBe(started);

    const moved = reduceScrub(started, { type: 'move', x: 300, width: 300, count: 4 });
    expect(moved).toEqual({ phase: 'scrubbing', index: 3 });

    expect(reduceScrub(moved, { type: 'end' })).toBe(SCRUB_IDLE);
    expect(reduceScrub(SCRUB_IDLE, { type: 'end' })).toBe(SCRUB_IDLE);
    expect(parentScrollMode(SCRUB_IDLE.phase)).toBe('free');
  });

  test('the selection is that point against the first value of the same series', () => {
    expect(scrubSelection(series, 1)).toEqual({
      index: 1,
      value: 140,
      timestamp: 2_000,
      change: 40,
      changePct: 40,
    });
    expect(scrubSelection(series, 2)).toMatchObject({ index: 2, value: 110, change: 10 });
    expect(scrubSelection(series, 99)?.index).toBe(3);
    expect(scrubSelection(series, -4)?.index).toBe(0);
    expect(scrubSelection([], 0)).toBeNull();
  });
});
