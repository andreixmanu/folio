import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { View } from 'react-native';

import {
  AppText,
  ErrorState,
  IslandCard,
  PressableScale,
  RowSeparator,
  Screen,
  ScreenHeader,
  SectionTitle,
  Skeleton,
} from '@/components/ui';
import { formatDayLabel } from '@/features/budget/analytics';
import {
  budgetSummary,
  budgetTone,
  CADENCE_LABEL,
  formatBudgetMoney,
  overLabel,
  recurringMonthlyTotal,
  sortByRatio,
  type BudgetProgressItem,
} from '@/features/budget/budgets-view';
import { CategoryBadge, MoneyText } from '@/features/budget/components';
import { BudgetLimitSheet } from '@/features/budget/components/budget-limit-sheet';
import { SubscriptionSheet } from '@/features/budget/components/subscription-sheet';
import { civilDate } from '@/features/budget/dates';
import { useBudgetProgress, useCategorizedTransactions, useCivilToday, useRecurring, useRefreshBudget } from '@/features/budget/hooks';
import { displayMerchant } from '@/features/budget/merchant';
import { type CategoryId, type ManualSubscription, type SubscriptionOverride } from '@/features/budget/model';
import { useAllCategories, useCategory } from '@/features/budget/use-categories';
import { useBudgetStore } from '@/features/budget/store';
import {
  buildSubscriptionOverride,
  createSubscriptionDefaults,
  subscriptionDefaultsFromManual,
  subscriptionDefaultsFromPayment,
  type ManagedSubscription,
  type SubscriptionDraft,
  type SubscriptionFormValues,
} from '@/features/budget/subscriptions';
import { MASK } from '@/lib/format';
import { useBalancesHidden } from '@/store/ui-store';
import { useTheme } from '@/theme';

function LoadingState() {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.spacing.md }} testID="budget-loading">
      <IslandCard>
        <View style={{ gap: theme.spacing.md }}>
          <Skeleton width={90} height={14} />
          <Skeleton width={80} height={14} />
          <Skeleton width={180} height={36} radius={12} />
          <Skeleton height={4} radius={theme.radii.pill} />
        </View>
      </IslandCard>
      <IslandCard>
        <View style={{ gap: theme.spacing.md }}>
          <Skeleton width={110} height={14} />
          <Skeleton height={56} radius={theme.radii.md} />
          <Skeleton height={56} radius={theme.radii.md} />
        </View>
      </IslandCard>
    </View>
  );
}

function BudgetProgressBar({
  ratio,
  tone,
  testID,
}: {
  ratio: number;
  tone: 'accent' | 'warning' | 'negative';
  testID: string;
}) {
  const theme = useTheme();
  const width = `${Math.min(1, Math.max(0, ratio)) * 100}%` as `${number}%`;
  return (
    <View
      style={{
        height: 4,
        borderRadius: theme.radii.pill,
        backgroundColor: theme.colors.surfaceMuted,
        overflow: 'hidden',
      }}>
      <View
        testID={testID}
        style={{
          height: 4,
          width,
          borderRadius: theme.radii.pill,
          backgroundColor: theme.colors[tone],
        }}
      />
    </View>
  );
}

function BudgetCategoryRow({
  row,
  masked,
  onPress,
}: {
  row: BudgetProgressItem;
  masked: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const category = useCategory(row.categoryId);
  const tone = budgetTone(row.state);
  const captionColor = tone === 'accent' ? 'textSecondary' : tone;
  return (
    <PressableScale
      haptic="selection"
      onPress={onPress}
      testID={`budget-row-${row.categoryId}`}
      accessibilityLabel={category.label}>
      <View style={{ gap: theme.spacing.sm, paddingVertical: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}>
          <CategoryBadge categoryId={row.categoryId} size={36} />
          <View style={{ flex: 1, gap: 2 }}>
            <AppText variant="bodyStrong" numberOfLines={1}>
              {category.label}
            </AppText>
            <AppText variant="caption" color="textSecondary">
              {masked ? MASK : `${formatBudgetMoney(row.spent)} / ${formatBudgetMoney(row.limit)}`}
            </AppText>
          </View>
          <AppText variant="caption" color={captionColor} style={{ maxWidth: 120, textAlign: 'right' }}>
            {masked ? MASK : overLabel(row)}
          </AppText>
        </View>
        <BudgetProgressBar ratio={row.ratio} tone={tone} testID={`budget-bar-${row.categoryId}-${tone}`} />
      </View>
    </PressableScale>
  );
}

type SubscriptionEditor =
  | { mode: 'create' }
  | { mode: 'manual'; id: string }
  | { mode: 'detected'; merchantKey: string };

function subscriptionInitial(
  editor: SubscriptionEditor,
  recurring: readonly ManagedSubscription[],
  manuals: readonly ManualSubscription[],
  overrides: Record<string, SubscriptionOverride>,
): SubscriptionFormValues {
  if (editor.mode === 'manual') {
    const manual = manuals.find((item) => item.id === editor.id);
    if (manual) return subscriptionDefaultsFromManual(manual);
  }
  if (editor.mode === 'detected') {
    const payment = recurring.find((item) => item.merchantKey === editor.merchantKey);
    if (payment) return subscriptionDefaultsFromPayment(payment, overrides[payment.merchantKey]);
  }
  return createSubscriptionDefaults();
}

function RecurringRow({
  payment,
  today,
  masked,
  armed,
  confirming,
  onPress,
  onLongPress,
  onEdit,
  onRemove,
}: {
  payment: ManagedSubscription;
  today: string;
  masked: boolean;
  armed: boolean;
  confirming: boolean;
  onPress: () => void;
  onLongPress: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const theme = useTheme();
  const removeLabel = payment.origin === 'manual' ? 'Elimina' : 'Nascondi';
  const confirmLabel =
    payment.origin === 'manual' ? 'Tocca di nuovo per eliminare' : 'Tocca di nuovo per nascondere';
  return (
    <View>
      <PressableScale
        haptic="selection"
        testID={`recurring-${payment.merchantKey}`}
        onPress={onPress}
        onLongPress={onLongPress}
        accessibilityLabel={payment.displayName}
        accessibilityHint="Tieni premuto per modificare o rimuovere">
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.spacing.sm,
            minHeight: 56,
            paddingVertical: 8,
          }}>
          <CategoryBadge categoryId={payment.categoryId} size={36} />
          <View style={{ flex: 1, gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}>
              <AppText variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
                {payment.displayName}
              </AppText>
              {payment.isSubscription ? (
                <View
                  style={{
                    paddingHorizontal: theme.spacing.sm,
                    paddingVertical: 2,
                    borderRadius: theme.radii.pill,
                    backgroundColor: theme.colors.surfaceMuted,
                  }}>
                  <AppText variant="micro" color="textSecondary">
                    Abbonamento
                  </AppText>
                </View>
              ) : null}
            </View>
            <AppText variant="caption" color="textSecondary" numberOfLines={1}>
              {`${CADENCE_LABEL[payment.cadence]} · prossimo ${formatDayLabel(payment.nextDate, today)}`}
            </AppText>
          </View>
          <MoneyText amount={payment.averageAmount} tone="balance" variant="bodyStrong" masked={masked} />
        </View>
      </PressableScale>
      {armed ? (
        <View
          testID={`subscription-actions-${payment.merchantKey}`}
          style={{ flexDirection: 'row', gap: theme.spacing.lg, paddingBottom: theme.spacing.sm }}>
          <PressableScale
            haptic="selection"
            testID={`subscription-edit-${payment.merchantKey}`}
            onPress={onEdit}
            accessibilityLabel="Modifica">
            <AppText variant="bodyStrong" color="accent">
              Modifica
            </AppText>
          </PressableScale>
          <PressableScale
            haptic="selection"
            testID={confirming ? `subscription-remove-confirm-${payment.merchantKey}` : `subscription-remove-${payment.merchantKey}`}
            onPress={onRemove}
            accessibilityLabel={confirming ? confirmLabel : removeLabel}>
            <AppText variant="bodyStrong" color="negative">
              {confirming ? confirmLabel : removeLabel}
            </AppText>
          </PressableScale>
        </View>
      ) : null}
    </View>
  );
}

export default function BudgetsScreen() {
  const theme = useTheme();
  const masked = useBalancesHidden();
  const budgets = useBudgetStore((state) => state.budgets);
  const setBudgetLimit = useBudgetStore((state) => state.setBudgetLimit);
  const removeBudget = useBudgetStore((state) => state.removeBudget);
  const allCategories = useAllCategories();
  const manualSubscriptions = useBudgetStore((state) => state.manualSubscriptions);
  const subscriptionOverrides = useBudgetStore((state) => state.subscriptionOverrides);
  const dismissedSubscriptions = useBudgetStore((state) => state.dismissedSubscriptions);
  const addSubscription = useBudgetStore((state) => state.addSubscription);
  const updateSubscription = useBudgetStore((state) => state.updateSubscription);
  const removeSubscription = useBudgetStore((state) => state.removeSubscription);
  const setSubscriptionOverride = useBudgetStore((state) => state.setSubscriptionOverride);
  const dismissSubscription = useBudgetStore((state) => state.dismissSubscription);
  const restoreSubscription = useBudgetStore((state) => state.restoreSubscription);
  const transactionsQuery = useCategorizedTransactions();
  const today = useCivilToday();
  const progress = useBudgetProgress(transactionsQuery.data, today);
  const recurring = useRecurring(transactionsQuery.data, today);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<CategoryId | null>(null);
  const [subscriptionEditor, setSubscriptionEditor] = useState<SubscriptionEditor | null>(null);
  const [armedKey, setArmedKey] = useState<string | null>(null);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);

  const bankRefresh = useRefreshBudget();
  const refreshing = bankRefresh.refreshing || transactionsQuery.isRefetching;
  const retry = () => {
    void bankRefresh.refresh();
  };

  const closeSheet = () => {
    setCreating(false);
    setEditingId(null);
  };

  const closeSubscription = () => setSubscriptionEditor(null);

  const openSubscription = (editor: SubscriptionEditor) => {
    closeSheet();
    setArmedKey(null);
    setConfirmKey(null);
    setSubscriptionEditor(editor);
  };

  const removeRecurring = (payment: ManagedSubscription) => {
    if (confirmKey !== payment.merchantKey) {
      setConfirmKey(payment.merchantKey);
      return;
    }
    if (payment.origin === 'manual' && payment.manualId) removeSubscription(payment.manualId);
    else dismissSubscription(payment.merchantKey);
    setArmedKey(null);
    setConfirmKey(null);
  };

  const saveSubscription = (draft: SubscriptionDraft) => {
    if (!subscriptionEditor) return;
    if (subscriptionEditor.mode === 'create') {
      addSubscription(draft);
    } else if (subscriptionEditor.mode === 'manual') {
      updateSubscription(subscriptionEditor.id, draft);
    } else {
      const payment = recurring?.find((item) => item.merchantKey === subscriptionEditor.merchantKey);
      const base = payment?.base ?? (payment
        ? {
            displayName: payment.displayName,
            averageAmount: payment.averageAmount,
            cadence: payment.cadence,
            categoryId: payment.categoryId,
            nextDate: payment.nextDate,
          }
        : null);
      if (base) {
        setSubscriptionOverride(subscriptionEditor.merchantKey, buildSubscriptionOverride(base, draft));
      }
    }
    closeSubscription();
  };

  const destroySubscription = () => {
    if (!subscriptionEditor || subscriptionEditor.mode === 'create') return;
    if (subscriptionEditor.mode === 'manual') removeSubscription(subscriptionEditor.id);
    else dismissSubscription(subscriptionEditor.merchantKey);
    closeSubscription();
  };

  const taken = new Set(budgets.map((budget) => budget.categoryId));
  const availableCategoryIds = allCategories
    .map((category) => category.id)
    .filter((id) => !taken.has(id));
  const sheetOpen = creating || editingId != null;
  const editingBudget = budgets.find((budget) => budget.categoryId === editingId);

  let body: ReactNode;
  if (transactionsQuery.isError && !progress) {
    body = (
      <ErrorState
        title="Budget non disponibili"
        message="Non riesco a leggere i movimenti. Riprova tra un momento."
        onRetry={retry}
        testID="budget-error"
      />
    );
  } else if (!progress || !recurring) {
    body = <LoadingState />;
  } else {
    const rows = sortByRatio(progress);
    const summary = budgetSummary(rows, civilDate(today));
    let totalRatio = 0;
    if (summary.limit <= 0) totalRatio = summary.spent > 0 ? 1 : 0;
    else totalRatio = summary.spent / summary.limit;
    let totalState: 'ok' | 'warning' | 'over' = 'ok';
    if (summary.spent > summary.limit) totalState = 'over';
    else if (totalRatio >= 0.8) totalState = 'warning';
    const totalTone = budgetTone(totalState);
    const monthly = recurringMonthlyTotal(recurring);

    body = (
      <>
        <IslandCard index={0} testID="budget-summary">
          <View style={{ gap: theme.spacing.sm }}>
            <AppText variant="caption" color="textSecondary">
              Questo mese
            </AppText>
            <AppText variant="caption" color="textTertiary">
              Restano
            </AppText>
            <MoneyText
              amount={summary.left}
              tone="balance"
              variant="display"
              masked={masked}
              testID="budget-left"
            />
            <AppText variant="caption" color="textSecondary">
              {masked
                ? `Spesi ${MASK} su ${MASK}`
                : `Spesi ${formatBudgetMoney(summary.spent)} su ${formatBudgetMoney(summary.limit)}`}
            </AppText>
            <BudgetProgressBar ratio={totalRatio} tone={totalTone} testID="budget-total-bar" />
            <AppText variant="caption" color="textTertiary" testID="budget-daily">
              {summary.left <= 0
                ? 'Budget del mese esaurito'
                : `Puoi spendere ~${masked ? MASK : formatBudgetMoney(summary.dailyAvailable)} al giorno fino a fine mese`}
            </AppText>
          </View>
        </IslandCard>

        <IslandCard index={1} testID="budget-categories">
          <SectionTitle
            title="Categorie"
            right={
              <PressableScale
                haptic="selection"
                testID="manage-categories"
                onPress={() => router.push('/categories')}
                accessibilityLabel="Gestisci categorie">
                <AppText variant="caption" color="accent">
                  Gestisci
                </AppText>
              </PressableScale>
            }
          />
          {rows.length === 0 ? (
            <AppText variant="caption" color="textSecondary" style={{ marginTop: theme.spacing.sm }}>
              Nessun budget impostato
            </AppText>
          ) : null}
          <View style={{ marginTop: theme.spacing.sm }}>
            {rows.map((row, index) => (
              <View key={row.categoryId}>
                {index > 0 ? <RowSeparator /> : null}
                <BudgetCategoryRow
                  row={row}
                  masked={masked}
                  onPress={() => {
                    setCreating(false);
                    setEditingId(row.categoryId);
                  }}
                />
              </View>
            ))}
            {availableCategoryIds.length > 0 ? (
              <View>
                {rows.length > 0 ? <RowSeparator /> : null}
                <PressableScale
                  haptic="selection"
                  testID="budget-add"
                  onPress={() => {
                    setCreating(true);
                    setEditingId(null);
                  }}
                  accessibilityLabel="Aggiungi budget">
                  <View
                    style={{
                      minHeight: 52,
                      justifyContent: 'center',
                      paddingVertical: theme.spacing.sm,
                    }}>
                    <AppText variant="bodyStrong" color="accent">
                      + Aggiungi budget
                    </AppText>
                  </View>
                </PressableScale>
              </View>
            ) : null}
          </View>
        </IslandCard>

        <IslandCard index={2} testID="budget-recurring">
          <SectionTitle
            title="Abbonamenti e ricorrenti"
            right={
              <AppText variant="caption" color="textSecondary" testID="recurring-total">
                {masked ? `~${MASK}/mese` : `~${formatBudgetMoney(monthly)}/mese`}
              </AppText>
            }
          />
          {recurring.length === 0 ? (
            <AppText variant="caption" color="textSecondary" style={{ marginTop: theme.spacing.sm }}>
              Nessun abbonamento o pagamento ricorrente
            </AppText>
          ) : (
            <View style={{ marginTop: theme.spacing.sm }}>
              {recurring.map((payment, index) => (
                <View key={payment.merchantKey}>
                  {index > 0 ? <RowSeparator /> : null}
                  <RecurringRow
                    payment={payment}
                    today={today}
                    masked={masked}
                    armed={armedKey === payment.merchantKey}
                    confirming={confirmKey === payment.merchantKey}
                    onPress={() => openSubscription(
                      payment.origin === 'manual' && payment.manualId
                        ? { mode: 'manual', id: payment.manualId }
                        : { mode: 'detected', merchantKey: payment.merchantKey },
                    )}
                    onLongPress={() => {
                      setArmedKey((current) => (current === payment.merchantKey ? null : payment.merchantKey));
                      setConfirmKey(null);
                    }}
                    onEdit={() =>
                      openSubscription(
                        payment.origin === 'manual' && payment.manualId
                          ? { mode: 'manual', id: payment.manualId }
                          : { mode: 'detected', merchantKey: payment.merchantKey },
                      )
                    }
                    onRemove={() => removeRecurring(payment)}
                  />
                </View>
              ))}
            </View>
          )}
          <View>
            {recurring.length > 0 ? <RowSeparator inset={0} /> : null}
            <PressableScale
              haptic="selection"
              testID="subscription-add"
              onPress={() => openSubscription({ mode: 'create' })}
              accessibilityLabel="Aggiungi abbonamento">
              <View style={{ minHeight: 52, justifyContent: 'center', paddingVertical: theme.spacing.sm }}>
                <AppText variant="bodyStrong" color="accent">
                  + Aggiungi abbonamento
                </AppText>
              </View>
            </PressableScale>
          </View>
          {dismissedSubscriptions.length > 0 ? (
            <View>
              <RowSeparator inset={0} />
              <PressableScale
                haptic="selection"
                testID="subscriptions-hidden-toggle"
                onPress={() => setShowHidden((open) => !open)}
                accessibilityLabel="Abbonamenti nascosti">
                <View style={{ minHeight: 44, justifyContent: 'center' }}>
                  <AppText variant="bodyStrong" color="textSecondary">
                    {`Nascosti (${dismissedSubscriptions.length})`}
                  </AppText>
                </View>
              </PressableScale>
              {showHidden
                ? dismissedSubscriptions.map((key) => {
                    const label = subscriptionOverrides[key]?.displayName || displayMerchant(key) || key;
                    return (
                      <View key={key}>
                        <RowSeparator />
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: theme.spacing.sm,
                            minHeight: 48,
                          }}>
                          <AppText variant="body" numberOfLines={1} style={{ flex: 1 }}>
                            {label}
                          </AppText>
                          <PressableScale
                            haptic="selection"
                            testID={`subscription-restore-${key}`}
                            onPress={() => restoreSubscription(key)}
                            accessibilityLabel={`Ripristina ${label}`}>
                            <AppText variant="bodyStrong" color="accent">
                              Ripristina
                            </AppText>
                          </PressableScale>
                        </View>
                      </View>
                    );
                  })
                : null}
            </View>
          ) : null}
        </IslandCard>
      </>
    );
  }

  return (
    <Screen testID="budget-budgets-screen" refreshing={refreshing} onRefresh={retry}>
      <ScreenHeader title="Budget" />
      {body}
      {sheetOpen ? (
        <BudgetLimitSheet
          key={creating ? 'create' : (editingId ?? 'edit')}
          categoryId={editingId}
          availableCategoryIds={availableCategoryIds}
          initialAmount={creating ? null : (editingBudget?.monthlyLimit ?? null)}
          hasBudget={!creating && editingBudget != null}
          onPickCategory={setEditingId}
          onSave={(amount) => {
            if (!editingId) return;
            setBudgetLimit(editingId, amount);
            closeSheet();
          }}
          onRemove={() => {
            if (!editingId) return;
            removeBudget(editingId);
            closeSheet();
          }}
          onClose={closeSheet}
        />
      ) : null}
      {subscriptionEditor ? (
        <SubscriptionSheet
          key={
            subscriptionEditor.mode === 'create'
              ? 'create'
              : subscriptionEditor.mode === 'manual'
                ? subscriptionEditor.id
                : subscriptionEditor.merchantKey
          }
          title={subscriptionEditor.mode === 'create' ? 'Nuovo abbonamento' : 'Modifica abbonamento'}
          initial={subscriptionInitial(
            subscriptionEditor,
            recurring ?? [],
            manualSubscriptions,
            subscriptionOverrides,
          )}
          showMatch={subscriptionEditor.mode !== 'detected'}
          destroyLabel={
            subscriptionEditor.mode === 'manual' ? 'Elimina' : subscriptionEditor.mode === 'detected' ? 'Nascondi' : undefined
          }
          onSubmit={saveSubscription}
          onDestroy={subscriptionEditor.mode === 'create' ? undefined : destroySubscription}
          onClose={closeSubscription}
        />
      ) : null}
    </Screen>
  );
}
