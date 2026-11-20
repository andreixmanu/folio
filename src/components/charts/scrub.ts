import { valueChange } from '@/services/portfolio';
import type { ValuePoint } from '@/services/types';

/** Headroom so the stroke is not clipped against the top or bottom of the plot. */
const VALUE_PAD = 0.12;

export type ChartScrub = {
  index: number;
  value: number;
  timestamp: number;
  /** Euro move from the first point of the drawn series to this point. */
  change: number;
  changePct: number;
};

export type ScrubPhase = 'idle' | 'pending' | 'scrubbing';

export type ScrubState = {
  phase: ScrubPhase;
  index: number;
};

export const SCRUB_IDLE: ScrubState = { phase: 'idle', index: -1 };

/**
 * What the page is allowed to do.
 * `pending`: finger is down on the chart, direction not chosen yet — scroll still works,
 * pull-to-refresh does not, so a diagonal drag cannot open the refresh control.
 * `scrubbing`: horizontal pan won — neither scroll nor refresh.
 */
export type ParentScrollMode = 'free' | 'no-refresh' | 'locked';

export function parentScrollMode(phase: ScrubPhase): ParentScrollMode {
  if (phase === 'scrubbing') return 'locked';
  if (phase === 'pending') return 'no-refresh';
  return 'free';
}

/** Nearest series index for a finger x inside a plot of `width`. Clamped to the series. */
export function pointIndexFromX(x: number, width: number, count: number): number {
  'worklet';
  if (count <= 1 || !(width > 0) || !Number.isFinite(x)) return 0;
  const clamped = Math.min(width, Math.max(0, x));
  const index = Math.round((clamped / width) * (count - 1));
  return Math.min(count - 1, Math.max(0, index));
}

/** X of a series index when points are spaced evenly across `width`. */
export function pointXFromIndex(index: number, width: number, count: number): number {
  'worklet';
  if (count <= 1 || !(width > 0)) return 0;
  const at = Math.min(count - 1, Math.max(0, index));
  return (at / (count - 1)) * width;
}

/** Shifted max the area chart uses so a flat series still has a scale. */
export function chartValueScale(min: number, max: number): { pad: number; maxValue: number } {
  const pad = Math.max((max - min) * VALUE_PAD, 1);
  return { pad, maxValue: max - min + pad * 2 };
}

/**
 * Y of a shifted value inside the plot, 0 at the top.
 * shortcut: ignores gifted-charts' extra 10px plot padding, move the dot if it misses the stroke.
 */
export function chartPointY(shifted: number, maxValue: number, height: number): number {
  'worklet';
  if (!(height > 0) || !(maxValue > 0) || !Number.isFinite(shifted)) return 0;
  const y = height - (shifted / maxValue) * height;
  return Math.min(height, Math.max(0, y));
}

/** The point under the finger, and its move against the first point of the same series. */
export function scrubSelection(points: readonly ValuePoint[], index: number): ChartScrub | null {
  if (points.length === 0 || !Number.isFinite(index)) return null;
  const at = Math.min(points.length - 1, Math.max(0, index));
  const point = points[at]!;
  const move = valueChange(points, at);
  return {
    index: at,
    value: point.value,
    timestamp: point.timestamp,
    change: move.change,
    changePct: move.changePct,
  };
}

export type ScrubAction =
  | { type: 'down' }
  | { type: 'begin' | 'move'; x: number; width: number; count: number }
  | { type: 'end' };

/** Finger down, horizontal scrub, or release. Same index keeps the same state object. */
export function reduceScrub(state: ScrubState, action: ScrubAction): ScrubState {
  if (action.type === 'end') return state.phase === 'idle' ? state : SCRUB_IDLE;
  if (action.type === 'down') {
    if (state.phase !== 'idle') return state;
    return { phase: 'pending', index: -1 };
  }
  const index = pointIndexFromX(action.x, action.width, action.count);
  if (state.phase === 'scrubbing' && state.index === index) return state;
  return { phase: 'scrubbing', index };
}
