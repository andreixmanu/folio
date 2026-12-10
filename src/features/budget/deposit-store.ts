import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { normalizeCalibration, readDepositCalibration, type DepositCalibration } from './deposit';

type DepositState = {
  /** False until AsyncStorage has been read. Edits before that are ignored. */
  hasHydrated: boolean;
  calibration: DepositCalibration | null;
  /** Returns false when storage is not ready or the amount is not a balance. */
  setCalibration: (amount: number, baselineEstimate: number) => boolean;
  /** Drops the anchor so the giroconto estimate is shown again. */
  clearCalibration: () => boolean;
};

const STORAGE_KEY = 'folio-deposit';

/** One `setState` that must not write the slice (a failed read must not wipe the anchor). */
let skipWrite = false;

const createdStorage = createJSONStorage(() => AsyncStorage);
if (!createdStorage) throw new Error('Deposit storage unavailable');
const depositStorage = createdStorage;
const storage = {
  getItem: depositStorage.getItem.bind(depositStorage),
  removeItem: depositStorage.removeItem.bind(depositStorage),
  setItem: (...args: Parameters<typeof depositStorage.setItem>) => {
    if (skipWrite) {
      skipWrite = false;
      return;
    }
    return depositStorage.setItem(...args);
  },
};

function markHydrated(): void {
  if (useDepositStore.getState().hasHydrated) return;
  skipWrite = true;
  useDepositStore.setState({ hasHydrated: true });
  skipWrite = false;
}

/** Andrei's manual Conto deposito balance. Local only; the bank feed does not have it. */
export const useDepositStore = create<DepositState>()(
  persist(
    (set, get) => ({
      hasHydrated: false,
      calibration: null,
      setCalibration(amount, baselineEstimate) {
        if (!get().hasHydrated) return false;
        const calibration = normalizeCalibration(amount, baselineEstimate);
        if (!calibration) return false;
        set({ calibration });
        return true;
      },
      clearCalibration() {
        if (!get().hasHydrated) return false;
        if (get().calibration != null) set({ calibration: null });
        return true;
      },
    }),
    {
      name: STORAGE_KEY,
      storage,
      partialize: (state) => ({ calibration: state.calibration }),
      merge: (persisted, current) => {
        const stored = persisted as { calibration?: unknown } | null | undefined;
        return {
          ...current,
          calibration: readDepositCalibration(stored?.calibration),
          hasHydrated: true,
        };
      },
      onRehydrateStorage: () => () => {
        markHydrated();
      },
    },
  ),
);

useDepositStore.persist.onFinishHydration(markHydrated);

if (useDepositStore.persist.hasHydrated()) markHydrated();
