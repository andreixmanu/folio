import { useState } from 'react';
import { Modal, Pressable, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, PressableScale } from '@/components/ui';
import { formatMoney } from '@/lib/format';
import { useKeyboardInset } from '@/lib/use-keyboard-visible';
import { useTheme } from '@/theme';

import { formatEuroInput, parseEuroInput } from '../deposit';

/**
 * Set the Conto deposito balance by hand. Same sheet as a budget limit:
 * hairline top, muted field, primary action on the right.
 */
export function DepositBalanceSheet({
  amount,
  estimate,
  manual,
  onSave,
  onRestore,
  onClose,
}: {
  /** Currently shown balance, pre-filled in the field. */
  amount: number;
  /** Automatic giroconto estimate, shown so the drift is visible. */
  estimate: number;
  manual: boolean;
  onSave: (amount: number) => void;
  onRestore: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const [raw, setRaw] = useState(formatEuroInput(amount));
  const parsed = parseEuroInput(raw);
  const saveDisabled = parsed == null;
  const helper = `Stima dai giroconti: ${formatMoney(estimate)}. I prossimi giroconti aggiornano questo saldo.`;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable
          accessibilityLabel="Chiudi"
          onPress={onClose}
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            backgroundColor: 'rgba(0,0,0,0.5)',
          }}
        />
        <View
          testID="deposit-sheet"
          style={[
            {
              backgroundColor: theme.colors.surface,
              borderTopLeftRadius: theme.radii.xl,
              borderTopRightRadius: theme.radii.xl,
              borderWidth: 1,
              borderColor: theme.colors.border,
              paddingHorizontal: theme.spacing.lg,
              paddingTop: theme.spacing.sm,
              paddingBottom: (keyboard.visible ? keyboard.height : insets.bottom) + theme.spacing.lg,
              gap: theme.spacing.md,
            },
            theme.elevation(3),
          ]}>
          <View
            style={{
              alignSelf: 'center',
              width: 36,
              height: 4,
              borderRadius: theme.radii.pill,
              backgroundColor: theme.colors.border,
            }}
          />
          <AppText variant="headline" accessibilityRole="header">
            Saldo conto deposito
          </AppText>
          <AppText variant="caption" color="textSecondary" testID="deposit-estimate">
            {helper}
          </AppText>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              minHeight: 56,
              paddingHorizontal: theme.spacing.md,
              borderRadius: theme.radii.lg,
              backgroundColor: theme.colors.surfaceMuted,
            }}>
            <TextInput
              testID="deposit-input"
              keyboardType="decimal-pad"
              value={raw}
              onChangeText={setRaw}
              placeholder="0,00"
              placeholderTextColor={theme.colors.textTertiary}
              accessibilityLabel="Saldo conto deposito"
              style={{
                flex: 1,
                fontSize: 28,
                fontWeight: '600',
                color: theme.colors.text,
                paddingVertical: theme.spacing.sm,
              }}
            />
            <AppText variant="bodyStrong" color="textSecondary">
              €
            </AppText>
          </View>
          {manual ? (
            <PressableScale
              haptic="selection"
              testID="deposit-reset"
              onPress={onRestore}
              accessibilityLabel="Ripristina stima"
              style={{
                height: 44,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: theme.radii.pill,
                backgroundColor: theme.colors.surfaceMuted,
              }}>
              <AppText variant="bodyStrong" color="textSecondary">
                Ripristina stima
              </AppText>
            </PressableScale>
          ) : null}
          <View style={{ flexDirection: 'row', gap: theme.spacing.sm }}>
            <PressableScale
              haptic="selection"
              testID="deposit-cancel"
              onPress={onClose}
              accessibilityLabel="Annulla"
              style={{
                flex: 1,
                height: 44,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: theme.radii.pill,
                backgroundColor: theme.colors.surfaceMuted,
              }}>
              <AppText variant="bodyStrong">Annulla</AppText>
            </PressableScale>
            <PressableScale
              haptic="selection"
              testID="deposit-save"
              disabled={saveDisabled}
              onPress={() => {
                if (parsed == null) return;
                onSave(parsed);
              }}
              accessibilityLabel="Salva"
              style={{
                flex: 1,
                height: 44,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: theme.radii.pill,
                backgroundColor: theme.colors.accent,
                opacity: saveDisabled ? 0.4 : 1,
              }}>
              <AppText variant="bodyStrong" color="onAccent">
                Salva
              </AppText>
            </PressableScale>
          </View>
        </View>
      </View>
    </Modal>
  );
}
