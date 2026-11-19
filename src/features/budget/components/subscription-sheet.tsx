import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { Modal, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, PressableScale, SegmentedControl } from '@/components/ui';
import { useKeyboardInset } from '@/lib/use-keyboard-visible';
import { useTheme } from '@/theme';

import type { RecurringCadence } from '../model';
import {
  MATCH_TEXT_MAX,
  SUBSCRIPTION_NAME_MAX,
  subscriptionFormSchema,
  toSubscriptionDraft,
  type SubscriptionDraft,
  type SubscriptionFormValues,
} from '../subscriptions';
import { useAllCategories } from '../use-categories';

import { CategoryBadge } from './category-badge';

const CADENCE_OPTIONS: { value: RecurringCadence; label: string }[] = [
  { value: 'monthly', label: 'Mensile' },
  { value: 'yearly', label: 'Annuale' },
  { value: 'weekly', label: 'Settimanale' },
];

function FieldError({ message, testID }: { message: string | undefined; testID: string }) {
  if (!message) return null;
  return (
    <AppText variant="caption" color="negative" testID={testID}>
      {message}
    </AppText>
  );
}

function SheetButton({
  label,
  onPress,
  tone,
  disabled = false,
  testID,
}: {
  label: string;
  onPress: () => void;
  tone: 'accent' | 'muted' | 'danger';
  disabled?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <PressableScale
      haptic="selection"
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      accessibilityLabel={label}
      style={{
        flex: 1,
        height: 44,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: theme.radii.pill,
        backgroundColor: tone === 'accent' ? theme.colors.accent : theme.colors.surfaceMuted,
        opacity: disabled ? 0.4 : 1,
      }}>
      <AppText variant="bodyStrong" color={tone === 'accent' ? 'onAccent' : tone === 'danger' ? 'negative' : 'text'}>
        {label}
      </AppText>
    </PressableScale>
  );
}

/**
 * Add or edit one subscription. Same sheet as a custom category:
 * hairline top, muted fields, confirm before the destructive action.
 */
export function SubscriptionSheet({
  title,
  initial,
  showMatch,
  destroyLabel,
  onSubmit,
  onDestroy,
  onClose,
}: {
  title: string;
  initial: SubscriptionFormValues;
  /** Manual items can carry a description rule. Detected series are already linked. */
  showMatch: boolean;
  destroyLabel?: 'Elimina' | 'Nascondi';
  onSubmit: (draft: SubscriptionDraft) => void;
  onDestroy?: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const categories = useAllCategories();
  const categoryIds = categories.map((category) => category.id);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [confirmDestroy, setConfirmDestroy] = useState(false);
  const schema = subscriptionFormSchema(categoryIds);
  const { control, handleSubmit, setValue, getValues, formState } = useForm<SubscriptionFormValues>({
    defaultValues: initial,
    resolver: zodResolver(schema) as never,
    mode: 'onChange',
  });
  const watched = useWatch({ control });
  const cadence = watched.cadence ?? initial.cadence;
  const schedule = watched.schedule ?? initial.schedule;
  const categoryId = watched.categoryId ?? initial.categoryId;
  const saveDisabled = !schema.safeParse({
    name: watched.name ?? '',
    amount: watched.amount ?? '',
    cadence,
    schedule,
    nextDate: watched.nextDate ?? '',
    dayOfMonth: watched.dayOfMonth ?? '',
    categoryId,
    matchText: watched.matchText ?? '',
  }).success;
  const selected = categories.find((category) => category.id === categoryId) ?? categories[0];
  const cadenceOptions =
    cadence === 'quarterly'
      ? [...CADENCE_OPTIONS, { value: 'quarterly' as const, label: 'Trimestrale' }]
      : CADENCE_OPTIONS;
  const destroyConfirm = destroyLabel === 'Nascondi' ? 'Tocca di nuovo per nascondere' : 'Tocca di nuovo per eliminare';
  const destroyHint =
    destroyLabel === 'Nascondi'
      ? 'Non ricompare al prossimo aggiornamento'
      : "L'abbonamento viene eliminato";

  const submit = handleSubmit((values) => {
    onSubmit(toSubscriptionDraft(values));
  });

  const inputStyle = {
    minHeight: 48,
    paddingHorizontal: theme.spacing.md,
    borderRadius: theme.radii.lg,
    backgroundColor: theme.colors.surfaceMuted,
    color: theme.colors.text,
    fontSize: 16,
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable
          accessibilityLabel="Chiudi"
          onPress={onClose}
          style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.5)' }}
        />
        <View
          testID="subscription-sheet"
          style={[
            {
              maxHeight: '92%',
              backgroundColor: theme.colors.surface,
              borderTopLeftRadius: theme.radii.xl,
              borderTopRightRadius: theme.radii.xl,
              borderWidth: 1,
              borderColor: theme.colors.border,
              paddingHorizontal: theme.spacing.lg,
              paddingTop: theme.spacing.sm,
              paddingBottom: (keyboard.visible ? keyboard.height : insets.bottom) + theme.spacing.lg,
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
              marginBottom: theme.spacing.md,
            }}
          />
          <AppText variant="headline" accessibilityRole="header">
            {title}
          </AppText>
          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <View style={{ gap: theme.spacing.md, paddingTop: theme.spacing.md }}>
              <View style={{ gap: 4 }}>
                <AppText variant="caption" color="textSecondary">
                  Nome
                </AppText>
                <Controller
                  control={control}
                  name="name"
                  render={({ field }) => (
                    <TextInput
                      testID="subscription-name"
                      value={field.value}
                      onChangeText={field.onChange}
                      onBlur={field.onBlur}
                      placeholder="Per esempio Netflix"
                      placeholderTextColor={theme.colors.textTertiary}
                      maxLength={SUBSCRIPTION_NAME_MAX + 8}
                      autoFocus={!initial.name}
                      returnKeyType="next"
                      accessibilityLabel="Nome abbonamento"
                      style={inputStyle}
                    />
                  )}
                />
                <FieldError message={formState.errors.name?.message} testID="subscription-name-error" />
              </View>

              <View style={{ gap: 4 }}>
                <AppText variant="caption" color="textSecondary">
                  Importo
                </AppText>
                <Controller
                  control={control}
                  name="amount"
                  render={({ field }) => (
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        minHeight: 48,
                        paddingHorizontal: theme.spacing.md,
                        borderRadius: theme.radii.lg,
                        backgroundColor: theme.colors.surfaceMuted,
                      }}>
                      <TextInput
                        testID="subscription-amount"
                        value={field.value}
                        onChangeText={field.onChange}
                        onBlur={field.onBlur}
                        keyboardType="decimal-pad"
                        placeholder="0,00"
                        placeholderTextColor={theme.colors.textTertiary}
                        accessibilityLabel="Importo in euro"
                        style={{ flex: 1, fontSize: 16, color: theme.colors.text, paddingVertical: theme.spacing.sm }}
                      />
                      <AppText variant="bodyStrong" color="textSecondary">
                        €
                      </AppText>
                    </View>
                  )}
                />
                <FieldError message={formState.errors.amount?.message} testID="subscription-amount-error" />
              </View>

              <View style={{ gap: theme.spacing.sm }}>
                <AppText variant="caption" color="textSecondary">
                  Frequenza
                </AppText>
                <Controller
                  control={control}
                  name="cadence"
                  render={({ field }) => (
                    <SegmentedControl
                      size="sm"
                      testID="subscription-cadence"
                      options={cadenceOptions}
                      value={field.value}
                      onChange={(value) => {
                        field.onChange(value);
                        if (value !== 'monthly' && getValues('schedule') === 'day') {
                          setValue('schedule', 'date', { shouldValidate: true });
                        }
                      }}
                    />
                  )}
                />
              </View>

              <View style={{ gap: theme.spacing.sm }}>
                <AppText variant="caption" color="textSecondary">
                  Prossimo addebito
                </AppText>
                {cadence === 'monthly' ? (
                  <Controller
                    control={control}
                    name="schedule"
                    render={({ field }) => (
                      <SegmentedControl
                        size="sm"
                        testID="subscription-schedule"
                        options={[
                          { value: 'date', label: 'Data' },
                          { value: 'day', label: 'Giorno' },
                        ]}
                        value={field.value}
                        onChange={field.onChange}
                      />
                    )}
                  />
                ) : null}
                {schedule === 'day' && cadence === 'monthly' ? (
                  <View style={{ gap: 4 }}>
                    <Controller
                      control={control}
                      name="dayOfMonth"
                      render={({ field }) => (
                        <TextInput
                          testID="subscription-day"
                          value={field.value}
                          onChangeText={field.onChange}
                          onBlur={field.onBlur}
                          keyboardType="number-pad"
                          placeholder="15"
                          placeholderTextColor={theme.colors.textTertiary}
                          maxLength={2}
                          accessibilityLabel="Giorno del mese"
                          style={inputStyle}
                        />
                      )}
                    />
                    <AppText variant="caption" color="textTertiary">
                      Ogni mese, in questo giorno
                    </AppText>
                  </View>
                ) : (
                  <Controller
                    control={control}
                    name="nextDate"
                    render={({ field }) => (
                      <TextInput
                        testID="subscription-date"
                        value={field.value}
                        onChangeText={field.onChange}
                        onBlur={field.onBlur}
                        placeholder="gg/mm/aaaa"
                        placeholderTextColor={theme.colors.textTertiary}
                        maxLength={10}
                        accessibilityLabel="Data del prossimo addebito"
                        style={inputStyle}
                      />
                    )}
                  />
                )}
                <FieldError
                  message={schedule === 'day' ? formState.errors.dayOfMonth?.message : formState.errors.nextDate?.message}
                  testID={schedule === 'day' ? 'subscription-day-error' : 'subscription-date-error'}
                />
              </View>

              <View style={{ gap: theme.spacing.sm }}>
                <AppText variant="caption" color="textSecondary">
                  Categoria
                </AppText>
                <PressableScale
                  haptic="selection"
                  testID="subscription-category-toggle"
                  onPress={() => setCategoriesOpen((open) => !open)}
                  accessibilityLabel="Cambia categoria">
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, minHeight: 48 }}>
                    {selected ? <CategoryBadge categoryId={selected.id} size={32} /> : null}
                    <AppText variant="body" style={{ flex: 1 }} numberOfLines={1}>
                      {selected?.label ?? 'Scegli'}
                    </AppText>
                    <AppText variant="caption" color="accent">
                      {categoriesOpen ? 'Chiudi' : 'Cambia'}
                    </AppText>
                  </View>
                </PressableScale>
                {categoriesOpen ? (
                  <Controller
                    control={control}
                    name="categoryId"
                    render={({ field }) => (
                      <ScrollView style={{ maxHeight: 220 }} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
                        {categories.map((category) => {
                          const on = field.value === category.id;
                          return (
                            <PressableScale
                              key={category.id}
                              haptic="selection"
                              testID={`subscription-cat-${category.id}`}
                              onPress={() => {
                                field.onChange(category.id);
                                setCategoriesOpen(false);
                              }}
                              accessibilityLabel={category.label}
                              accessibilityState={{ selected: on }}>
                              <View
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  gap: theme.spacing.sm,
                                  minHeight: 44,
                                  paddingVertical: 4,
                                }}>
                                <CategoryBadge categoryId={category.id} size={28} />
                                <AppText variant="body" color={on ? 'accent' : 'text'} style={{ flex: 1 }}>
                                  {category.label}
                                </AppText>
                              </View>
                            </PressableScale>
                          );
                        })}
                      </ScrollView>
                    )}
                  />
                ) : null}
                <FieldError message={formState.errors.categoryId?.message} testID="subscription-category-error" />
              </View>

              {showMatch ? (
                <View style={{ gap: 4 }}>
                  <AppText variant="caption" color="textSecondary">
                    Testo nella descrizione (facoltativo)
                  </AppText>
                  <Controller
                    control={control}
                    name="matchText"
                    render={({ field }) => (
                      <TextInput
                        testID="subscription-match"
                        value={field.value}
                        onChangeText={field.onChange}
                        onBlur={field.onBlur}
                        placeholder="es. Netflix"
                        placeholderTextColor={theme.colors.textTertiary}
                        maxLength={MATCH_TEXT_MAX}
                        autoCapitalize="none"
                        accessibilityLabel="Testo per collegare i movimenti"
                        style={inputStyle}
                      />
                    )}
                  />
                  <AppText variant="caption" color="textTertiary">
                    Collega i movimenti della banca che contengono questo testo
                  </AppText>
                  <FieldError message={formState.errors.matchText?.message} testID="subscription-match-error" />
                </View>
              ) : null}

              {onDestroy && destroyLabel ? (
                <PressableScale
                  haptic="selection"
                  testID={confirmDestroy ? 'subscription-destroy-confirm' : 'subscription-destroy'}
                  onPress={() => (confirmDestroy ? onDestroy() : setConfirmDestroy(true))}
                  accessibilityLabel={confirmDestroy ? destroyConfirm : destroyLabel}>
                  <View style={{ minHeight: 40, justifyContent: 'center', gap: 2 }}>
                    <AppText variant="bodyStrong" color="negative">
                      {confirmDestroy ? destroyConfirm : destroyLabel}
                    </AppText>
                    {confirmDestroy ? (
                      <AppText variant="caption" color="textSecondary">
                        {destroyHint}
                      </AppText>
                    ) : null}
                  </View>
                </PressableScale>
              ) : null}

              <View style={{ flexDirection: 'row', gap: theme.spacing.sm, paddingBottom: theme.spacing.sm }}>
                <SheetButton label="Annulla" tone="muted" onPress={onClose} testID="subscription-cancel" />
                <SheetButton
                  label="Salva"
                  tone="accent"
                  disabled={saveDisabled}
                  onPress={() => void submit()}
                  testID="subscription-save"
                />
              </View>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
