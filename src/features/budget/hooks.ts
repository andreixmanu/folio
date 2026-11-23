import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { budgetProgress, budgetScreenNumbers, type BudgetScreenNumbers } from './analytics';
import { applyCategories } from './categorize';
import { budgetSource } from './data-source';
import { civilDate, msUntilNextRomeMidnight, toISODate } from './dates';
import { budgetKeys } from './keys';
import type { Account, CategoryId, Rule, Transaction } from './model';
import { detectRecurring } from './recurring';
import { useBudgetStore } from './store';
import { mergeSubscriptions } from './subscriptions';
import { useIncomeCategoryIds } from './use-categories';

const STALE_MS = 60_000;

export function useAccounts() {
  return useQuery({
    queryKey: budgetKeys.accounts,
    queryFn: () => budgetSource.getAccounts(),
    staleTime: STALE_MS,
  });
}

type CategoryCache = {
  raw: readonly Transaction[];
  rules: readonly Rule[];
  overrides: Readonly<Record<string, CategoryId>>;
  accounts: readonly Account[] | undefined;
  data: Transaction[];
};

let categoryCache: CategoryCache | undefined;

/**
 * One categorised book for every screen. The cache key is the input
 * references, so a second mounted screen does not categorise again.
 */
export function categorizedTransactions(
  raw: readonly Transaction[],
  rules: readonly Rule[],
  overrides: Readonly<Record<string, CategoryId>>,
  accounts: readonly Account[] | undefined,
): Transaction[] {
  const hit = categoryCache;
  if (hit && hit.raw === raw && hit.rules === rules && hit.overrides === overrides && hit.accounts === accounts) {
    return hit.data;
  }
  const data = applyCategories(raw, rules, overrides, { accounts });
  categoryCache = { raw, rules, overrides, accounts, data };
  return data;
}

/**
 * Raw query plus client-side categories. Overrides win over merchant rules.
 * Own-account names come from the loaded accounts (re-run when they arrive).
 * Amount pairing only needs the transactions.
 */
export function useCategorizedTransactions() {
  const userRules = useBudgetStore((state) => state.userRules);
  const overrides = useBudgetStore((state) => state.categoryOverrides);
  const accountsQuery = useAccounts();
  const query = useQuery({
    queryKey: budgetKeys.transactions,
    queryFn: () => budgetSource.getTransactions(),
    staleTime: STALE_MS,
  });
  const accounts = accountsQuery.data;
  const data = query.data ? categorizedTransactions(query.data, userRules, overrides, accounts) : undefined;
  return { ...query, data };
}

/** Civil today in Europe/Rome. The string is stable until midnight, then it rolls. */
export function useCivilToday(): string {
  const [today, setToday] = useState(() => toISODate(new Date()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const now = new Date();
      const next = toISODate(now);
      setToday((current) => (current === next ? current : next));
      timer = setTimeout(arm, msUntilNextRomeMidnight(now));
    };
    timer = setTimeout(arm, msUntilNextRomeMidnight(new Date()));
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, []);
  return today;
}

/**
 * Sync every linked account, refresh balances, then reload accounts and transactions.
 * A failed sync still reloads whatever is already stored.
 */
export function useRefreshBudget() {
  const client = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const pending = useRef(0);

  const refresh = useCallback(async () => {
    pending.current += 1;
    setRefreshing(true);
    try {
      try {
        await budgetSource.refreshFromBank();
      } catch {
        // Stored rows are still shown after the refetch below.
      }
      try {
        await Promise.all([
          client.refetchQueries({ queryKey: budgetKeys.accounts }),
          client.refetchQueries({ queryKey: budgetKeys.transactions }),
        ]);
      } catch {
        // The query keeps the error; screens render ErrorState.
      }
    } finally {
      pending.current -= 1;
      if (pending.current === 0) setRefreshing(false);
    }
  }, [client]);

  return { refresh, refreshing };
}

/** Detected series plus manual subscriptions, with overrides applied and dismissed rows removed. */
export function useRecurring(transactions: readonly Transaction[] | undefined, today: string) {
  const manual = useBudgetStore((state) => state.manualSubscriptions);
  const overrides = useBudgetStore((state) => state.subscriptionOverrides);
  const dismissed = useBudgetStore((state) => state.dismissedSubscriptions);
  return useMemo(() => {
    if (!transactions) return undefined;
    const when = civilDate(today);
    return mergeSubscriptions(detectRecurring(transactions, when), { manual, overrides, dismissed }, when, transactions);
  }, [transactions, manual, overrides, dismissed, today]);
}

export function useBudgetProgress(transactions: readonly Transaction[] | undefined, today: string) {
  const budgets = useBudgetStore((state) => state.budgets);
  const incomeIds = useIncomeCategoryIds();
  return useMemo(
    () => (transactions ? budgetProgress(budgets, transactions, civilDate(today), incomeIds) : undefined),
    [transactions, budgets, today, incomeIds],
  );
}

/** Panoramica and Analisi figures. Custom income categories are included. */
export function useBudgetScreenNumbers(
  transactions: readonly Transaction[] | undefined,
  today: string,
): BudgetScreenNumbers | null {
  const incomeIds = useIncomeCategoryIds();
  return useMemo(
    () => (transactions ? budgetScreenNumbers(transactions, today, incomeIds) : null),
    [transactions, today, incomeIds],
  );
}
