import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, GestureStateManager, usePanGesture } from 'react-native-gesture-handler';
import { LineChart, type lineDataItem } from 'react-native-gifted-charts';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import {
  chartPointY,
  chartValueScale,
  parentScrollMode,
  pointIndexFromX,
  pointXFromIndex,
  SCRUB_HERO_MS,
  SCRUB_HOLD_MS,
  scrubSelection,
  scrubTouchDecision,
  shouldEmitScrubHero,
  type ChartScrub,
} from '@/components/charts/scrub';
import { useParentScroll } from '@/components/ui/screen';
import { chartPointBudget, downsampleLttb } from '@/lib/downsample';
import { haptics } from '@/lib/haptics';
import type { TimeRange, ValuePoint } from '@/services/types';
import { timings, useTheme } from '@/theme';

export type { ChartScrub };

export type ValueChartProps = {
  points: ValuePoint[];
  range: TimeRange;
  height?: number;
  /** Positive trend uses the positive color, negative the negative color. */
  trend: 'up' | 'down';
  /** Fired with the point under the finger, or null when the finger lifts. */
  onScrub?: (scrub: ChartScrub | null) => void;
};

const DOT = 12;
/** 0 idle, 1 finger down, 2 scrubbing, 3 vertical — given back to the page, refresh still off. */
const PHASE_IDLE = 0;
const PHASE_DOWN = 1;
const PHASE_SCRUB = 2;
const PHASE_YIELD = 3;

/**
 * 220ms ease-out on first paint and when the range changes. Keyed by range so a live
 * quote (same range, new last point) does not replay it. Gifted-charts' own draw is
 * linear and restarts on data changes, so it stays off.
 */
function ChartFade({ range, children }: { range: string; children: ReactNode }) {
  const reduced = useReducedMotion() === true;
  const opacity = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    if (reduced) {
      opacity.set(1);
      return;
    }
    opacity.set(withTiming(1, timings.chart));
  }, [opacity, reduced]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  return (
    <Animated.View key={range} style={[{ flex: 1 }, style]}>
      {children}
    </Animated.View>
  );
}

/**
 * Area chart of portfolio value. A horizontal drag, or a still finger, scrubs.
 * A vertical drag scrolls the page. Pull-to-refresh stays off until the finger lifts,
 * because failing the pan early lets SwipeRefreshLayout take the rest of the drag.
 */
function ValueChartImpl({ points: rawPoints, range, height = 150, trend, onScrub }: ValueChartProps) {
  const theme = useTheme();
  const { gesture: scrollGesture, refreshGesture, setScrollEnabled, setRefreshEnabled, setMode } = useParentScroll();
  const [width, setWidth] = useState(0);
  const color = trend === 'up' ? theme.colors.positive : theme.colors.negative;

  const budget = chartPointBudget(width);
  const points = useMemo(() => downsampleLttb(rawPoints, budget), [rawPoints, budget]);

  const plot = useMemo(() => {
    if (points.length === 0) return { data: [] as lineDataItem[], maxValue: 1, ys: [] as number[] };
    let min = points[0]!.value;
    let max = min;
    for (const point of points) {
      if (point.value < min) min = point.value;
      if (point.value > max) max = point.value;
    }
    const { pad, maxValue } = chartValueScale(min, max);
    const data: lineDataItem[] = [];
    const ys: number[] = [];
    for (const point of points) {
      const shifted = point.value - min + pad;
      data.push({ value: shifted });
      ys.push(chartPointY(shifted, maxValue, height));
    }
    return { data, maxValue, ys };
  }, [points, height]);

  const widthSV = useSharedValue(0);
  const countSV = useSharedValue(0);
  const ysSV = useSharedValue<number[]>([]);
  const cursorX = useSharedValue(0);
  const cursorY = useSharedValue(0);
  const cursorOpacity = useSharedValue(0);
  const lastIndex = useSharedValue(-1);
  const phase = useSharedValue(PHASE_IDLE);
  const originX = useSharedValue(0);
  const originY = useSharedValue(0);
  const downAt = useSharedValue(0);
  const handlerTag = useSharedValue(0);
  const holdTimer = useSharedValue(0);
  const heroTimer = useSharedValue(0);
  const heroAt = useSharedValue(0);
  const heroPending = useSharedValue(-1);
  const heroEpoch = useSharedValue(0);

  const pointsRef = useRef(points);
  const onScrubRef = useRef(onScrub);
  const setModeRef = useRef(setMode);
  const heroEpochRef = useRef(0);
  useEffect(() => {
    pointsRef.current = points;
    onScrubRef.current = onScrub;
    setModeRef.current = setMode;
  }, [onScrub, points, setMode]);

  useEffect(() => {
    countSV.set(points.length);
    ysSV.set(plot.ys);
  }, [countSV, plot.ys, points.length, ysSV]);

  const touchStable = useCallback(() => {
    setModeRef.current(parentScrollMode('pending'));
  }, []);
  const beginStable = useCallback((index: number, epoch: number) => {
    if (epoch !== heroEpochRef.current) return;
    haptics.light();
    setModeRef.current(parentScrollMode('scrubbing'));
    onScrubRef.current?.(scrubSelection(pointsRef.current, index));
  }, []);
  const moveStable = useCallback((index: number, epoch: number) => {
    if (epoch !== heroEpochRef.current) return;
    onScrubRef.current?.(scrubSelection(pointsRef.current, index));
  }, []);
  const endStable = useCallback((wasScrubbing: boolean, epoch: number) => {
    heroEpochRef.current = epoch;
    setModeRef.current(parentScrollMode('idle'));
    if (wasScrubbing) onScrubRef.current?.(null);
  }, []);

  const pan = usePanGesture(
    useMemo(
      () => {
        const clearTimer = (timer: { get: () => number; set: (value: number) => void }) => {
          'worklet';
          const id = timer.get();
          if (id === 0) return;
          clearTimeout(id);
          timer.set(0);
        };
        const claimScrub = (tag: number) => {
          'worklet';
          if (phase.get() !== PHASE_DOWN) return;
          clearTimer(holdTimer);
          phase.set(PHASE_SCRUB);
          setScrollEnabled(false);
          GestureStateManager.activate(tag);
        };
        // Finger up, or a cancel that never delivered it. Refresh stays off until this runs.
        const lift = () => {
          'worklet';
          const current = phase.get();
          if (current === PHASE_IDLE) return;
          const wasScrubbing = current === PHASE_SCRUB;
          phase.set(PHASE_IDLE);
          clearTimer(holdTimer);
          clearTimer(heroTimer);
          heroPending.set(-1);
          const epoch = heroEpoch.get() + 1;
          heroEpoch.set(epoch);
          lastIndex.set(-1);
          cursorOpacity.set(0);
          setScrollEnabled(true);
          setRefreshEnabled(true);
          scheduleOnRN(endStable, wasScrubbing, epoch);
        };
        return {
        enabled: width > 0 && points.length > 1,
        // Native activeOffsetX cannot share a pan with activateAfterLongPress: on Android
        // the long-press flag fails the gesture as soon as the finger moves past touch slop.
        // manualActivation keeps the handler alive until the finger lifts, so refresh stays off.
        manualActivation: true,
        // Web: the browser may scroll vertically; horizontal stays with the pan.
        touchAction: 'pan-y' as const,
        ...(scrollGesture ? { simultaneousWith: scrollGesture } : {}),
        ...(refreshGesture ? { block: refreshGesture } : {}),
        onTouchesDown: (event) => {
          'worklet';
          if (phase.get() !== PHASE_IDLE) return;
          const touch = event.allTouches[0] ?? event.changedTouches[0];
          if (!touch) return;
          phase.set(PHASE_DOWN);
          originX.set(touch.x);
          originY.set(touch.y);
          downAt.set(Date.now());
          handlerTag.set(event.handlerTag);
          setRefreshEnabled(false);
          scheduleOnRN(touchStable);
          const id = setTimeout(() => {
            'worklet';
            holdTimer.set(0);
            claimScrub(handlerTag.get());
          }, SCRUB_HOLD_MS);
          holdTimer.set(id);
        },
        onTouchesMove: (event) => {
          'worklet';
          if (phase.get() !== PHASE_DOWN) return;
          const touch = event.allTouches[0];
          if (!touch) return;
          const decision = scrubTouchDecision(touch.x - originX.get(), touch.y - originY.get(), Date.now() - downAt.get());
          if (decision === 'wait') return;
          clearTimer(holdTimer);
          if (decision === 'fail') {
            phase.set(PHASE_YIELD);
            return;
          }
          claimScrub(event.handlerTag);
        },
        onActivate: (event) => {
          'worklet';
          const plotWidth = widthSV.get();
          const count = countSV.get();
          const index = pointIndexFromX(event.x, plotWidth, count);
          cursorX.set(pointXFromIndex(index, plotWidth, count));
          cursorY.set(ysSV.get()[index] ?? 0);
          cursorOpacity.set(1);
          lastIndex.set(index);
          heroAt.set(Date.now());
          scheduleOnRN(beginStable, index, heroEpoch.get());
        },
        onUpdate: (event) => {
          'worklet';
          const plotWidth = widthSV.get();
          const count = countSV.get();
          const index = pointIndexFromX(event.x, plotWidth, count);
          cursorX.set(pointXFromIndex(index, plotWidth, count));
          cursorY.set(ysSV.get()[index] ?? 0);
          if (index === lastIndex.get()) return;
          lastIndex.set(index);
          heroPending.set(index);
          const now = Date.now();
          const elapsed = now - heroAt.get();
          if (shouldEmitScrubHero(elapsed)) {
            clearTimer(heroTimer);
            heroAt.set(now);
            scheduleOnRN(moveStable, index, heroEpoch.get());
            return;
          }
          if (heroTimer.get() !== 0) return;
          const id = setTimeout(() => {
            'worklet';
            heroTimer.set(0);
            const latest = heroPending.get();
            if (latest < 0) return;
            heroAt.set(Date.now());
            scheduleOnRN(moveStable, latest, heroEpoch.get());
          }, SCRUB_HERO_MS - elapsed);
          heroTimer.set(id);
        },
        onTouchesUp: (event) => {
          'worklet';
          if (event.allTouches.length > 0) return;
          lift();
        },
        onTouchesCancel: () => {
          'worklet';
          lift();
        },
        onFinalize: () => {
          'worklet';
          lift();
        },
      };
      },
      [
        beginStable,
        countSV,
        cursorOpacity,
        cursorX,
        cursorY,
        downAt,
        endStable,
        handlerTag,
        heroAt,
        heroEpoch,
        heroPending,
        heroTimer,
        holdTimer,
        lastIndex,
        moveStable,
        originX,
        originY,
        phase,
        points.length,
        refreshGesture,
        scrollGesture,
        setRefreshEnabled,
        setScrollEnabled,
        touchStable,
        width,
        widthSV,
        ysSV,
      ],
    ),
  );

  useEffect(() => {
    return () => {
      setModeRef.current(parentScrollMode('idle'));
      onScrubRef.current?.(null);
    };
  }, []);

  const cursorStyle = useAnimatedStyle(() => ({ opacity: cursorOpacity.get() }));
  const lineStyle = useAnimatedStyle(() => ({ transform: [{ translateX: cursorX.get() }] }));
  const dotStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: cursorX.get() - DOT / 2 }, { translateY: cursorY.get() - DOT / 2 }],
  }));

  const onLayout = (event: LayoutChangeEvent) => {
    const next = Math.floor(event.nativeEvent.layout.width);
    widthSV.set(next);
    setWidth((current) => (current === next ? current : next));
  };
  const spacing = plot.data.length > 1 && width > 0 ? width / (plot.data.length - 1) : 0;

  return (
    <View
      onLayout={onLayout}
      style={{ height, marginHorizontal: -theme.spacing.lg }}
      testID="value-chart">
      <View pointerEvents="none" style={{ flex: 1 }}>
        {width > 0 && plot.data.length > 1 ? (
          <ChartFade key={range} range={range}>
            <LineChart
              data={plot.data}
              width={width}
              height={height}
              maxValue={plot.maxValue}
              noOfSections={4}
              spacing={spacing}
              initialSpacing={0}
              endSpacing={0}
              areaChart
              curved
              curvature={0.12}
              thickness={2.5}
              color={color}
              startFillColor={color}
              endFillColor={color}
              startOpacity={0.28}
              endOpacity={0}
              hideDataPoints
              hideRules
              hideYAxisText
              yAxisLabelWidth={0}
              yAxisThickness={0}
              xAxisThickness={0}
              disableScroll
              focusEnabled={false}
              isAnimated={false}
              animateOnDataChange={false}
            />
          </ChartFade>
        ) : null}
      </View>
      <GestureDetector gesture={pan}>
        <Animated.View
          collapsable={false}
          testID="value-chart-scrub"
          style={StyleSheet.absoluteFill}>
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, cursorStyle]}>
            <Animated.View
              style={[
                {
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  width: 1,
                  backgroundColor: theme.colors.textTertiary,
                },
                lineStyle,
              ]}
            />
            <Animated.View
              style={[
                {
                  position: 'absolute',
                  width: DOT,
                  height: DOT,
                  borderRadius: DOT / 2,
                  backgroundColor: color,
                  borderWidth: 2,
                  borderColor: theme.colors.background,
                },
                dotStyle,
              ]}
            />
          </Animated.View>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

export const ValueChart = memo(ValueChartImpl);
