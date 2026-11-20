import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { RefreshControl, ScrollView, type NativeGesture } from 'react-native-gesture-handler';
import Animated, {
  interpolate,
  setNativeProps,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { nextParentScrollMode, type ParentScrollMode } from '@/components/charts/scrub';
import { useTheme } from '@/theme';

import { AmbientBackground, heroWashHeight, type HeroWash } from './hero-glow';

const AnimatedScrollView = Animated.createAnimatedComponent(ScrollView);
const AnimatedRefreshControl = Animated.createAnimatedComponent(RefreshControl);

type HostLock = (enabled: boolean) => void;

function noopHostLock(_enabled: boolean) {
  'worklet';
}

type ParentScroll = {
  /** Scroll view gesture. The chart pan runs alongside it until a scrub wins. */
  gesture: NativeGesture | null;
  /** Pull-to-refresh gesture. The chart pan blocks it for the whole touch. */
  refreshGesture: NativeGesture | null;
  /** UI-thread. React `scrollEnabled` is a frame late, and Android has already intercepted by then. */
  setScrollEnabled: HostLock;
  /** UI-thread. `enabled={false}` is what makes SwipeRefreshLayout give the move to the chart. */
  setRefreshEnabled: HostLock;
  setMode: (mode: ParentScrollMode) => void;
};

const ParentScrollContext = createContext<ParentScroll>({
  gesture: null,
  refreshGesture: null,
  setScrollEnabled: noopHostLock,
  setRefreshEnabled: noopHostLock,
  setMode: () => {},
});

/** Lets a child chart disable scroll and pull-to-refresh while a finger is on it. */
export function useParentScroll(): ParentScroll {
  return useContext(ParentScrollContext);
}

export type ScreenProps = {
  children: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  testID?: string;
  /**
   * How tall the accent wash is. `chart` covers the portfolio balance and chart,
   * `summary` the budget balance, `title` only the large title. It scrolls away
   * with that block; everything under it is the plain theme background.
   */
  hero?: HeroWash;
};

/**
 * Scrollable screen on the Seamless canvas.
 * The accent wash sits only behind the top hero and scrolls away with it, so
 * the sections below rest on the plain theme background. A scrim fades in
 * behind the status bar once the title scrolls under it.
 */
export function Screen({ children, refreshing = false, onRefresh, testID, hero = 'title' }: ScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const scrollY = useSharedValue(0);
  const scrollRef = useAnimatedRef<ScrollView>();
  const refreshRef = useAnimatedRef<RefreshControl>();
  const [scrollGesture, setScrollGesture] = useState<NativeGesture | null>(null);
  const [refreshGesture, setRefreshGesture] = useState<NativeGesture | null>(null);
  const [scrollMode, setScrollMode] = useState<ParentScrollMode>('free');

  const onScrollGesture = useCallback((gesture: NativeGesture) => {
    setScrollGesture((current) => (current?.handlerTag === gesture.handlerTag ? current : gesture));
  }, []);
  const onRefreshGesture = useCallback((gesture: NativeGesture) => {
    setRefreshGesture((current) => (current?.handlerTag === gesture.handlerTag ? current : gesture));
  }, []);
  const setMode = useCallback((mode: ParentScrollMode) => {
    setScrollMode((current) => {
      const next = nextParentScrollMode(current, mode);
      return next === current ? current : next;
    });
  }, []);
  // Same component that owns the ref, so the worklet sees the real host.
  // A chart outside this screen gets the noop and skips the call.
  const setScrollEnabled = useCallback((enabled: boolean) => {
    'worklet';
    setNativeProps(scrollRef, { scrollEnabled: enabled });
  }, [scrollRef]);
  const setRefreshEnabled = useCallback((enabled: boolean) => {
    'worklet';
    setNativeProps(refreshRef, { enabled });
  }, [refreshRef]);
  const parentScroll = useMemo(
    () => ({ gesture: scrollGesture, refreshGesture, setScrollEnabled, setRefreshEnabled, setMode }),
    [refreshGesture, scrollGesture, setMode, setRefreshEnabled, setScrollEnabled],
  );

  const onScroll = useAnimatedScrollHandler((e) => {
    scrollY.set(e.contentOffset.y);
  });

  const scrimStyle = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.get(), [0, 24], [0, 1], 'clamp'),
  }));

  const topPad = insets.top + theme.spacing.xs;
  const bottomPad =
    theme.layout.tabBarHeight + theme.layout.tabBarBottomGap + insets.bottom + theme.spacing.lg;
  const washHeight = heroWashHeight(topPad, hero);

  return (
    <ParentScrollContext.Provider value={parentScroll}>
      <View style={{ flex: 1, backgroundColor: theme.colors.background }} testID={testID}>
        <AnimatedScrollView
          ref={scrollRef}
          testID="screen-scroll"
          onScroll={onScroll}
          scrollEventThrottle={16}
          // Locked only while a chart scrub is active. A vertical swipe never takes this path.
          scrollEnabled={scrollMode !== 'locked'}
          showsVerticalScrollIndicator={false}
          onGestureUpdate_CAN_CAUSE_INFINITE_RERENDER={onScrollGesture}
          contentContainerStyle={{
            minHeight: windowHeight,
            paddingTop: topPad,
            paddingBottom: bottomPad,
            paddingHorizontal: theme.layout.screenPadding,
            width: '100%',
            maxWidth: theme.layout.maxContentWidth,
            alignSelf: 'center',
          }}
          refreshControl={
            onRefresh ? (
              <AnimatedRefreshControl
                ref={refreshRef}
                refreshing={refreshing}
                onRefresh={onRefresh}
                enabled={scrollMode === 'free'}
                onGestureUpdate_CAN_CAUSE_INFINITE_RERENDER={onRefreshGesture}
                tintColor={theme.colors.textSecondary}
                colors={[theme.colors.accent]}
                progressBackgroundColor={theme.colors.surfaceElevated}
                progressViewOffset={insets.top}
              />
            ) : undefined
          }>
          {/* Bleed through the scroll padding so the hero wash reaches the screen edges. */}
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: -topPad,
              left: -theme.layout.screenPadding,
              right: -theme.layout.screenPadding,
              height: washHeight,
              overflow: 'hidden',
            }}>
            <AmbientBackground />
          </View>
          <View style={{ gap: theme.spacing.xl }}>{children}</View>
        </AnimatedScrollView>
        <Animated.View
          pointerEvents="none"
          style={[
            {
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: insets.top,
              backgroundColor: theme.colors.background,
              borderBottomWidth: 1,
              borderBottomColor: theme.colors.border,
            },
            scrimStyle,
          ]}
        />
      </View>
    </ParentScrollContext.Provider>
  );
}
