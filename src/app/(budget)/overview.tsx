import { router } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { View } from 'react-native';

import { SpendCompareChart } from '@/components/charts/spend-compare-chart';
import {
  AnimatedNumber,
  AppText,
  ChangeChip,
  ErrorState,
  IslandCard,
  PressableScale,
  RowSeparator,
  Screen,
  ScreenHeader,
  SectionTitle,
  Skeleton,
} from '@/components/ui';
import { ESTIMATED_DEPOSIT_ID, sumEurBalances, withEstimatedDeposit } from '@/features/budget/account-labels';
import { estimatedDepositBalance } from '@/features/budget/categorize';
import { BudgetHero, CategorySpendRow, RecurringPaymentRow, TransactionRow } from '@/features/budget/components';
import { DepositBalanceSheet } from '@/features/budget/components/deposit-balance-sheet';
import { civilDate } from '@/features/budget/dates';
import { useDepositStore } from '@/features/budget/deposit-store';
import {
  useAccounts,
  useBudgetScreenNumbers,
  useCategorizedTransactions,
  useCivilToday,
  useRecurring,
  useRefreshBudget,
} from '@/features/budget/hooks';
import { upcomingPayments } from '@/features/budget/recurring';
import { formatMoney } from '@/lib/format';
import { useBalancesHidden } from '@/store/ui-store';
import { useTheme } from '@/theme';

const UPCOMING_DAYS = 14;

function LoadingState() {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.spacing.md }} testID="budget-overview-loading">
      <View
        style={{
          alignItems: 'center',
          paddingTop: theme.spacing.xl,
          gap: theme.spacing.md,
        }}>
        <Skeleton width={220} height={48} radius={14} />
        <Skeleton width={88} height={14} radius={6} />
        <Skeleton height={64} radius={theme.radii.md} />
      </View>
      <IslandCard>
        <View style={{ gap: theme.spacing.md }}>
          <Skeleton width={140} height={14} />
          <Skeleton width={160} height={28} radius={10} />
          <Skeleton height={132} radius={theme.radii.lg} />
        </View>
      </IslandCard>
    </View>
  );
}

function DetailsSkeleton() {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.spacing.md }} testID="budget-overview-details-loading">
      <IslandCard>
        <View style={{ gap: theme.spacing.md }}>
          <Skeleton width={140} height={14} />
          <Skeleton height={132} radius={theme.radii.lg} />
        </View>
      </IslandCard>
      <IslandCard>
        <Skeleton height={120} radius={theme.radii.lg} />
      </IslandCard>
    </View>
  );
}

export default function OverviewScreen() {
  const theme = useTheme();
  const masked = useBalancesHidden();
  const accountsQuery = useAccounts();
  const transactionsQuery = useCategorizedTransactions();
  const today = useCivilToday();
  const openTransaction = useCallback((id: string) => {
    router.push(`/transaction/${id}`);
  }, []);

  const accounts = accountsQuery.data;
  const transactions = transactionsQuery.data;
  const recurring = useRecurring(transactions, today);
  const numbers = useBudgetScreenNumbers(transactions, today);
  const depositReady = useDepositStore((state) => state.hasHydrated);
  const calibration = useDepositStore((state) => state.calibration);
  const [depositOpen, setDepositOpen] = useState(false);
  // The deposit account is not in the bank feed. Until its moves (and any saved
  // calibration) are loaded the card is omitted; Saldo totale then includes the
  // estimate, shifted by the manual anchor when Andrei has set one.
  const depositEstimate = useMemo(() => (transactions ? estimatedDepositBalance(transactions) : 0), [transactions]);
  const shownAccounts = useMemo(() => {
    if (!accounts) return [];
    const ready = transactions != null && depositReady;
    return withEstimatedDeposit(accounts, ready ? depositEstimate : 0, ready ? calibration : null);
  }, [accounts, transactions, depositReady, depositEstimate, calibration]);
  const depositCard = shownAccounts.find((account) => account.id === ESTIMATED_DEPOSIT_ID);
  const total = sumEurBalances(shownAccounts);
  const comparison = numbers?.comparison ?? null;
  const cumulative = numbers?.cumulative ?? null;
  const categories = numbers?.categories ?? [];
  const recent = numbers?.recent ?? [];
  const upcoming = useMemo(
    () => (recurring ? upcomingPayments(recurring, civilDate(today), UPCOMING_DAYS) : []),
    [recurring, today],
  );

  const bankRefresh = useRefreshBudget();
  const refreshing = bankRefresh.refreshing || accountsQuery.isRefetching || transactionsQuery.isRefetching;
  const retry = () => {
    void bankRefresh.refresh();
  };

  return (
    <Screen
      testID="budget-overview-screen"
      hero="summary"
      refreshing={refreshing}
      onRefresh={retry}>
      <ScreenHeader title="Panoramica" />
      {!accounts ? (
        accountsQuery.isError ? (
          <ErrorState
            title="Conti non disponibili"
            message="Non riesco a leggere i saldi. Riprova tra un momento."
            onRetry={retry}
            testID="budget-overview-error"
          />
        ) : (
          <LoadingState />
        )
      ) : (
        <>
          <BudgetHero
            total={total}
            accounts={shownAccounts}
            masked={masked}
            onEditDeposit={depositCard ? () => setDepositOpen(true) : undefined}
          />

          {!transactions || !comparison || !cumulative ? (
            transactionsQuery.isError ? (
              <ErrorState
                title="Movimenti non disponibili"
                message="Non riesco a leggere i movimenti. Riprova tra un momento."
                onRetry={retry}
                testID="budget-overview-error"
              />
            ) : (
              <DetailsSkeleton />
            )
          ) : (
            <>
              <IslandCard index={1} testID="budget-spent-card">
                <View style={{ gap: theme.spacing.sm }}>
                  <AppText variant="caption" color="textSecondary">
                    Speso questo mese
                  </AppText>
                  <AnimatedNumber
                    value={comparison.spent}
                    format={(value) => formatMoney(value)}
                    variant="title"
                    masked={masked}
                    testID="budget-spent"
                  />
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: theme.spacing.sm,
                    }}>
                    {comparison.changePct == null ? (
                      <AppText variant="caption" color="textTertiary">
                        Nessun confronto
                      </AppText>
                    ) : (
                      <ChangeChip
                        tone="spend"
                        percent={comparison.changePct}
                        amount={comparison.delta}
                        masked={masked}
                        size="sm"
                        testID="budget-spend-change"
                      />
                    )}
                    <AppText variant="caption" color="textSecondary">
                      allo stesso giorno del mese scorso
                    </AppText>
                  </View>
                  <SpendCompareChart points={cumulative.points} masked={masked} testID="budget-spend-chart" />
                </View>
              </IslandCard>

              <IslandCard index={2} testID="budget-categories">
                <SectionTitle title="Categorie" />
                {categories.length === 0 ? (
                  <AppText variant="caption" color="textSecondary" style={{ marginTop: theme.spacing.sm }}>
                    Nessuna spesa questo mese
                  </AppText>
                ) : (
                  categories.map((row, index) => (
                    <View key={row.categoryId}>
                      {index > 0 ? <RowSeparator /> : null}
                      <CategorySpendRow
                        categoryId={row.categoryId}
                        amount={row.total}
                        share={row.share}
                        masked={masked}
                        onPress={() =>
                          router.navigate({ pathname: '/analytics', params: { category: row.categoryId } })
                        }
                        testID={`budget-category-${row.categoryId}`}
                      />
                    </View>
                  ))
                )}
              </IslandCard>

              <IslandCard index={3} testID="budget-upcoming">
                <SectionTitle title="Prossimi pagamenti" />
                {upcoming.length === 0 ? (
                  <AppText variant="caption" color="textSecondary" style={{ marginTop: theme.spacing.sm }}>
                    {`Nessun pagamento nei prossimi ${UPCOMING_DAYS} giorni`}
                  </AppText>
                ) : (
                  upcoming.map((payment, index) => (
                    <View key={payment.merchantKey}>
                      {index > 0 ? <RowSeparator /> : null}
                      <RecurringPaymentRow
                        payment={payment}
                        today={today}
                        masked={masked}
                        testID={`budget-upcoming-${payment.merchantKey}`}
                      />
                    </View>
                  ))
                )}
              </IslandCard>

              <IslandCard index={4} testID="budget-recent">
                <SectionTitle
                  title="Movimenti recenti"
                  right={
                    <PressableScale
                      onPress={() => router.navigate('/transactions')}
                      haptic="selection"
                      accessibilityLabel="Vedi tutti i movimenti"
                      testID="budget-see-all">
                      <AppText variant="label" color="accent">
                        Vedi tutti
                      </AppText>
                    </PressableScale>
                  }
                />
                {recent.length === 0 ? (
                  <AppText variant="caption" color="textSecondary" style={{ marginTop: theme.spacing.sm }}>
                    Nessun movimento
                  </AppText>
                ) : (
                  recent.map((tx, index) => (
                    <View key={tx.id}>
                      {index > 0 ? <RowSeparator /> : null}
                      <TransactionRow
                        tx={tx}
                        today={today}
                        masked={masked}
                        onPress={openTransaction}
                        testID={`budget-tx-${tx.id}`}
                      />
                    </View>
                  ))
                )}
              </IslandCard>
            </>
          )}
        </>
      )}
      {depositOpen && depositCard ? (
        <DepositBalanceSheet
          amount={depositCard.balance.amount}
          estimate={depositEstimate}
          manual={calibration != null}
          onSave={(amount) => {
            if (useDepositStore.getState().setCalibration(amount, depositEstimate)) setDepositOpen(false);
          }}
          onRestore={() => {
            if (useDepositStore.getState().clearCalibration()) setDepositOpen(false);
          }}
          onClose={() => setDepositOpen(false)}
        />
      ) : null}
    </Screen>
  );
}
