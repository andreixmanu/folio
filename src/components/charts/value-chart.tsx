import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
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
  scrubSelection,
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

/** Horizontal travel that claims the touch for scrubbing. */
const ACTIVATE_X = 8;
/** Vertical travel that gives the touch back to the page. */
const FAIL_Y = 12;
const DOT = 12;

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
 * Area chart of portfolio value. A horizontal pan moves a cursor along the line and
 * reports that point; a vertical pan fails so the page can scroll. The page scroll
 * and pull-to-refresh are blocked only while the pan is active.
 */
function ValueChartImpl({ points: rawPoints, range, height = 150, trend, onScrub }: ValueChartProps) {
  const theme = useTheme();
  const { gesture: scrollGesture, setMode } = useParentScroll();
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

  const pointsRef = useRef(points);
  const onScrubRef = useRef(onScrub);
  const setModeRef = useRef(setMode);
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
  const beginStable = useCallback((index: number) => {
    haptics.light();
    setModeRef.current(parentScrollMode('scrubbing'));
    onScrubRef.current?.(scrubSelection(pointsRef.current, index));
  }, []);
  const moveStable = useCallback((index: number) => {
    onScrubRef.current?.(scrubSelection(pointsRef.current, index));
  }, []);
  const endStable = useCallback(() => {
    setModeRef.current(parentScrollMode('idle'));
    onScrubRef.current?.(null);
  }, []);

  const place = useCallback(
    (x: number, start: boolean) => {
      'worklet';
      const plotWidth = widthSV.get();
      const count = countSV.get();
      const index = pointIndexFromX(x, plotWidth, count);
      cursorX.set(pointXFromIndex(index, plotWidth, count));
      const ys = ysSV.get();
      cursorY.set(ys[index] ?? 0);
      if (start) {
        cursorOpacity.set(1);
        lastIndex.set(index);
        scheduleOnRN(beginStable, index);
        return;
      }
      if (index === lastIndex.get()) return;
      lastIndex.set(index);
      scheduleOnRN(moveStable, index);
    },
    [beginStable, countSV, cursorOpacity, cursorX, cursorY, lastIndex, moveStable, widthSV, ysSV],
  );

  const pan = usePanGesture(
    useMemo(
      () => ({
        enabled: width > 0 && points.length > 1,
        activeOffsetX: [-ACTIVATE_X, ACTIVATE_X] as [number, number],
        failOffsetY: [-FAIL_Y, FAIL_Y] as [number, number],
        // Web: the browser may scroll vertically; horizontal stays with the pan.
        touchAction: 'pan-y' as const,
        ...(scrollGesture ? { block: scrollGesture } : {}),
        onBegin: () => {
          'worklet';
          scheduleOnRN(touchStable);
        },
        onActivate: (event) => {
          'worklet';
          place(event.x, true);
        },
        onUpdate: (event) => {
          'worklet';
          place(event.x, false);
        },
        onFinalize: () => {
          'worklet';
          lastIndex.set(-1);
          cursorOpacity.set(0);
          scheduleOnRN(endStable);
        },
      }),
      [cursorOpacity, endStable, lastIndex, place, points.length, scrollGesture, touchStable, width],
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
