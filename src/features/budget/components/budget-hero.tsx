import Animated from 'react-native-reanimated';

import { AppText, HeroBalance } from '@/components/ui';
import { ESTIMATED_DEPOSIT_ID, splitEurBalances } from '@/features/budget/account-labels';
import { formatMoney, MASK } from '@/lib/format';
import { enterFade, useTheme } from '@/theme';

import type { Account } from '../model';

import { AccountStrip } from './account-strip';

/** Wallet-home balance block for Budget: centred total on the mode-accent glow. */
export function BudgetHero({
  total,
  accounts,
  masked,
  onEditDeposit,
}: {
  total: number;
  accounts: readonly Account[];
  masked: boolean;
  /** Present when the estimated Conto deposito can be corrected by hand. */
  onEditDeposit?: () => void;
}) {
  const theme = useTheme();
  const split = splitEurBalances(accounts);
  const showSplit = split.deposit !== 0 || accounts.some((account) => account.id === ESTIMATED_DEPOSIT_ID);
  return (
    <Animated.View
      entering={enterFade()}
      testID="budget-balance"
      style={{
        alignItems: 'center',
        paddingTop: theme.spacing.xl,
        paddingBottom: theme.spacing.sm,
        gap: theme.spacing.md,
      }}>
      <HeroBalance value={total} masked={masked} testID="budget-total" />
      <AppText variant="caption" color="textSecondary">
        Saldo totale
      </AppText>
      {showSplit ? (
        <AppText variant="caption" color="textTertiary" testID="budget-balance-split">
          {masked
            ? `${MASK} liquidi · ${MASK} in deposito`
            : `${formatMoney(split.liquidity)} liquidi · ${formatMoney(split.deposit)} in deposito`}
        </AppText>
      ) : null}
      <AccountStrip accounts={accounts} masked={masked} bleed={false} onEditDeposit={onEditDeposit} />
    </Animated.View>
  );
}
