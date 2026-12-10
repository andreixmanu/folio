import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, waitFor } from '@testing-library/react-native';

import {
  calibratedDepositBalance,
  formatEuroInput,
  parseEuroInput,
  type DepositCalibration,
} from '@/features/budget/deposit';
import { useDepositStore } from '@/features/budget/deposit-store';

const KEY = 'folio-deposit';

function anchor(amount: number, baselineEstimate: number): DepositCalibration {
  return { amount, baselineEstimate };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  useDepositStore.setState({ calibration: null, hasHydrated: false });
  await act(async () => {
    await useDepositStore.persist.rehydrate();
  });
  useDepositStore.setState({ calibration: null, hasHydrated: true });
});

describe('deposit calibration', () => {
  test('without an anchor the estimate is unchanged', () => {
    expect(calibratedDepositBalance(563.1, null)).toBe(563.1);
    expect(calibratedDepositBalance(563.1, undefined)).toBe(563.1);
  });

  test('the saved amount is shown exactly, then giroconti move it', () => {
    const saved = anchor(12450.5, 12000);
    expect(calibratedDepositBalance(12000, saved)).toBe(12450.5);
    expect(calibratedDepositBalance(12100, saved)).toBe(12550.5);
    expect(calibratedDepositBalance(11800, saved)).toBe(12250.5);
  });

  test('keeps cent arithmetic exact and never goes below zero', () => {
    expect(calibratedDepositBalance(0.3, anchor(0.1, 0.2))).toBe(0.2);
    expect(calibratedDepositBalance(10.4, anchor(10.3, 10.1))).toBe(10.6);
    expect(calibratedDepositBalance(20, anchor(5, 100))).toBe(0);
  });

  test('zero stays zero until a later giroconto adds to it', () => {
    const saved = anchor(0, 12000);
    expect(calibratedDepositBalance(12000, saved)).toBe(0);
    expect(calibratedDepositBalance(12025, saved)).toBe(25);
    expect(calibratedDepositBalance(11900, saved)).toBe(0);
  });
});

describe('euro input', () => {
  test('accepts an Italian comma, a dot, grouping, spaces and the euro sign', () => {
    expect(parseEuroInput('12450,50')).toBe(12450.5);
    expect(parseEuroInput('12450.50')).toBe(12450.5);
    expect(parseEuroInput('12.450,50')).toBe(12450.5);
    expect(parseEuroInput('€ 12 450,50')).toBe(12450.5);
    expect(parseEuroInput('12450,50 €')).toBe(12450.5);
    expect(parseEuroInput('EUR 10,5')).toBe(10.5);
    expect(parseEuroInput('0')).toBe(0);
    expect(parseEuroInput('0,00')).toBe(0);
  });

  test('rejects empty, negative, and more than two decimals', () => {
    expect(parseEuroInput('')).toBeNull();
    expect(parseEuroInput('   €  ')).toBeNull();
    expect(parseEuroInput('abc')).toBeNull();
    expect(parseEuroInput('-5')).toBeNull();
    expect(parseEuroInput('12,345')).toBeNull();
    expect(parseEuroInput('12.450.50')).toBeNull();
  });

  test('round-trips the field text', () => {
    expect(formatEuroInput(12450.5)).toBe('12450,50');
    expect(parseEuroInput(formatEuroInput(12450.5))).toBe(12450.5);
    expect(formatEuroInput(0)).toBe('0');
    expect(formatEuroInput(800)).toBe('800');
  });
});

async function storedCalibration(): Promise<DepositCalibration | null> {
  const raw = await AsyncStorage.getItem(KEY);
  if (!raw) return null;
  return (JSON.parse(raw) as { state?: { calibration?: DepositCalibration | null } }).state?.calibration ?? null;
}

describe('deposit store', () => {
  test('persists the anchor and restores it on the next launch', async () => {
    expect(useDepositStore.getState().setCalibration(12450.5, 12000)).toBe(true);
    expect(useDepositStore.getState().calibration).toEqual(anchor(12450.5, 12000));

    await waitFor(async () => {
      expect(await storedCalibration()).toEqual(anchor(12450.5, 12000));
    });

    useDepositStore.setState({ calibration: null, hasHydrated: false });
    await waitFor(async () => {
      expect(await storedCalibration()).toBeNull();
    });
    await AsyncStorage.setItem(KEY, JSON.stringify({ state: { calibration: anchor(12450.5, 12000) }, version: 0 }));
    await act(async () => {
      await useDepositStore.persist.rehydrate();
    });
    expect(useDepositStore.getState().calibration).toEqual(anchor(12450.5, 12000));
    expect(useDepositStore.getState().hasHydrated).toBe(true);
  });

  test('clearing the anchor goes back to the automatic estimate', async () => {
    useDepositStore.getState().setCalibration(10, 4);
    await waitFor(async () => {
      expect(await storedCalibration()).toEqual(anchor(10, 4));
    });
    expect(useDepositStore.getState().clearCalibration()).toBe(true);
    expect(useDepositStore.getState().calibration).toBeNull();

    await waitFor(async () => {
      expect(await storedCalibration()).toBeNull();
    });
  });

  test('ignores a bad payload, a negative amount, and edits before hydration', async () => {
    useDepositStore.getState().setCalibration(10, 4);
    await waitFor(async () => {
      expect(await storedCalibration()).toEqual(anchor(10, 4));
    });
    await AsyncStorage.setItem(
      KEY,
      JSON.stringify({ state: { calibration: { amount: 'x', baselineEstimate: 1 } }, version: 0 }),
    );
    await act(async () => {
      await useDepositStore.persist.rehydrate();
    });
    expect(useDepositStore.getState().calibration).toBeNull();

    useDepositStore.setState({ hasHydrated: true, calibration: null });
    expect(useDepositStore.getState().setCalibration(-1, 10)).toBe(false);
    expect(useDepositStore.getState().calibration).toBeNull();

    useDepositStore.setState({ hasHydrated: false });
    expect(useDepositStore.getState().setCalibration(10, 5)).toBe(false);
    expect(useDepositStore.getState().clearCalibration()).toBe(false);
    expect(useDepositStore.getState().calibration).toBeNull();
  });
});
