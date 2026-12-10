import { ScrollView, View } from 'react-native';

import { Icon, IconBadge, PressableScale } from '@/components/ui';
import { AppText } from '@/components/ui/text';
import { CreditCard, Landmark, Pencil, PiggyBank, type LucideIcon } from '@/components/ui/icons';
import { useTheme } from '@/theme';

import { ESTIMATED_DEPOSIT_ID } from '../account-labels';
import type { Account, AccountKind } from '../model';

import { MoneyText } from './money-text';

const KIND_ICON: Record<AccountKind, LucideIcon> = {
  current: Landmark,
  card: CreditCard,
  savings: PiggyBank,
};

/** Compact horizontal account chips: name, bank, balance. */
export function AccountStrip({
  accounts,
  masked = false,
  bleed = true,
  onEditDeposit,
}: {
  accounts: readonly Account[];
  masked?: boolean;
  /** Negative margin so chips can scroll to a parent island's edges. */
  bleed?: boolean;
  /** Opens the manual balance for the estimated Conto deposito. A linked savings account is not editable. */
  onEditDeposit?: () => void;
}) {
  const theme = useTheme();
  return (
    <ScrollView
      horizontal
      nestedScrollEnabled
      directionalLockEnabled
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: bleed ? -theme.spacing.lg : 0, flexGrow: 0, alignSelf: 'stretch' }}
      contentContainerStyle={{
        gap: theme.spacing.sm,
        paddingHorizontal: bleed ? theme.spacing.lg : 0,
      }}
      testID="budget-accounts">
      {accounts.map((account) => {
        const digits = account.iban?.replace(/[\s•]/g, '') ?? '';
        const bankLine = digits ? `•• ${digits.slice(-4)}` : account.institutionName;
        const editable = account.id === ESTIMATED_DEPOSIT_ID && onEditDeposit != null;
        const chipStyle = {
          width: editable ? 200 : 168,
          gap: 2,
          paddingVertical: theme.spacing.sm,
          paddingHorizontal: theme.spacing.md,
          borderRadius: theme.radii.md,
          backgroundColor: theme.scheme === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.45)',
          borderWidth: 1,
          borderColor: theme.colors.border,
        };
        const body = (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}>
              <IconBadge icon={KIND_ICON[account.kind]} color={theme.colors.accent} size={28} />
              <View style={{ flex: 1 }}>
                <AppText variant="label" numberOfLines={1}>
                  {account.name}
                </AppText>
                <AppText variant="micro" color="textTertiary" numberOfLines={1}>
                  {bankLine}
                </AppText>
              </View>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xs }}>
              <View style={{ flex: 1 }}>
                <MoneyText
                  amount={account.balance.amount}
                  currency={account.balance.currency}
                  masked={masked}
                  tone="balance"
                  variant="bodyStrong"
                />
              </View>
              {editable ? (
                <Icon icon={Pencil} size={13} color={theme.colors.textTertiary} testID="deposit-edit-icon" />
              ) : null}
            </View>
          </>
        );
        if (!editable) {
          return (
            <View
              key={account.id}
              testID={`budget-account-${account.id}`}
              accessibilityLabel={`${account.name}, ${account.institutionName}`}
              style={chipStyle}>
              {body}
            </View>
          );
        }
        return (
          <PressableScale
            key={account.id}
            testID={`budget-account-${account.id}`}
            accessibilityLabel={`Modifica saldo ${account.name}`}
            haptic="selection"
            onPress={onEditDeposit}
            style={chipStyle}>
            {body}
          </PressableScale>
        );
      })}
    </ScrollView>
  );
}
