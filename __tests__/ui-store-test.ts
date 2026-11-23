import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, waitFor } from '@testing-library/react-native';

import { useUiStore } from '@/store/ui-store';

const KEY = 'folio-ui';

type StoredUi = { hideBalances?: boolean; timeRange?: string; themeMode?: string };

async function stored(): Promise<StoredUi | undefined> {
  const raw = await AsyncStorage.getItem(KEY);
  if (!raw) return undefined;
  return (JSON.parse(raw) as { state?: StoredUi }).state;
}

beforeEach(async () => {
  await AsyncStorage.clear();
  useUiStore.setState({ hideBalances: false, timeRange: '1W', balancesHydrated: true, themeMode: 'dark' });
  await waitFor(async () => {
    const saved = await stored();
    expect(saved?.hideBalances).toBe(false);
    expect(saved?.themeMode).toBe('dark');
  });
});

describe('ui store privacy flag', () => {
  test('persists hideBalances and leaves the chart range alone', async () => {
    useUiStore.getState().setTimeRange('1Y');
    useUiStore.getState().toggleHideBalances();

    await waitFor(async () => {
      expect(await stored()).toEqual({ hideBalances: true, themeMode: 'dark' });
    });
  });

  test('a cold start reads the saved flag back and keeps the dark theme default', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify({ state: { hideBalances: true }, version: 0 }));

    await act(async () => {
      await useUiStore.persist.rehydrate();
    });

    expect(useUiStore.getState().hideBalances).toBe(true);
    expect(useUiStore.getState().balancesHydrated).toBe(true);
    expect(useUiStore.getState().timeRange).toBe('1W');
    expect(useUiStore.getState().themeMode).toBe('dark');
  });
});

describe('ui store theme mode', () => {
  test('writes Sistema, Chiaro, and Scuro without touching the chart range', async () => {
    useUiStore.getState().setTimeRange('1M');
    useUiStore.getState().setThemeMode('light');
    await waitFor(async () => {
      expect((await stored())?.themeMode).toBe('light');
    });

    useUiStore.getState().setThemeMode('system');
    await waitFor(async () => {
      expect(await stored()).toEqual({ hideBalances: false, themeMode: 'system' });
    });

    useUiStore.getState().setThemeMode('dark');
    await waitFor(async () => {
      expect((await stored())?.themeMode).toBe('dark');
    });
  });

  test('a cold start restores Sistema over the dark default', async () => {
    expect(useUiStore.getState().themeMode).toBe('dark');
    await AsyncStorage.setItem(
      KEY,
      JSON.stringify({ state: { hideBalances: true, themeMode: 'system' }, version: 0 }),
    );

    await act(async () => {
      await useUiStore.persist.rehydrate();
    });

    expect(useUiStore.getState().themeMode).toBe('system');
    expect(useUiStore.getState().hideBalances).toBe(true);
    expect(useUiStore.getState().balancesHydrated).toBe(true);
    expect(useUiStore.getState().timeRange).toBe('1W');
  });

  test('a cold start restores Chiaro', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify({ state: { themeMode: 'light' }, version: 0 }));

    await act(async () => {
      await useUiStore.persist.rehydrate();
    });

    expect(useUiStore.getState().themeMode).toBe('light');
  });

  test('an unknown stored theme stays on the current mode', async () => {
    useUiStore.setState({ themeMode: 'light' });
    await waitFor(async () => {
      expect((await stored())?.themeMode).toBe('light');
    });
    await AsyncStorage.setItem(KEY, JSON.stringify({ state: { themeMode: 'sepia' }, version: 0 }));

    await act(async () => {
      await useUiStore.persist.rehydrate();
    });

    expect(useUiStore.getState().themeMode).toBe('light');
  });
});
