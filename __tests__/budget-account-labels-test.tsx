import { screen } from '@testing-library/react-native';

import {
  ESTIMATED_DEPOSIT_ID,
  labelBudgetAccounts,
  splitEurBalances,
  sumEurBalances,
  withEstimatedDeposit,
} from '@/features/budget/account-labels';
import { BudgetHero } from '@/features/budget/components/budget-hero';
import type { Account } from '@/features/budget/model';
import { formatMoney } from '@/lib/format';

import { renderWithProviders } from '../test/test-utils';

function revolut(partial: Partial<Account> & Pick<Account, 'id' | 'kind' | 'balance'>): Account {
  return {
    provider: 'revolut',
    name: 'Andrei Rossi',
    institutionName: 'Revolut',
    currency: 'EUR',
    balanceUpdatedAt: '2026-11-17T00:00:00Z',
    ...partial,
  };
}

describe('Revolut account labels and euro totals', () => {
  const accounts = [
    revolut({ id: 'dep', kind: 'savings', balance: { amount: 8400.5, currency: 'EUR' } }),
    revolut({ id: 'main', kind: 'current', balance: { amount: 10.2, currency: 'EUR' } }),
    revolut({ id: 'extra', kind: 'current', balance: { amount: 0, currency: 'EUR' } }),
    revolut({ id: 'usd', kind: 'current', balance: { amount: 25, currency: 'USD' } }),
    revolut({ id: 'dep2', kind: 'savings', balance: { amount: 100, currency: 'EUR' } }),
  ];

  test('the deposit is labelled and the total includes it, apart from the USD pocket', () => {
    const labelled = labelBudgetAccounts(accounts);
    expect(labelled.map((account) => [account.id, account.name])).toEqual([
      ['dep', 'Conto deposito'],
      ['main', 'Revolut'],
      ['extra', 'Revolut 2'],
      ['usd', 'Revolut USD'],
      ['dep2', 'Conto deposito 2'],
    ]);
    expect(labelled[0]?.holderKey).toBeTruthy();
    const split = splitEurBalances(labelled);
    expect(split).toEqual({ liquidity: 10.2, deposit: 8500.5, total: 8510.7 });
    expect(sumEurBalances(labelled)).toBe(split.total);
  });

  test('an empty current account stays the main Revolut when the deposit holds the money', () => {
    const labelled = labelBudgetAccounts([
      revolut({ id: 'dep', kind: 'savings', balance: { amount: 8400, currency: 'EUR' } }),
      revolut({ id: 'main', kind: 'current', balance: { amount: 0, currency: 'EUR' } }),
    ]);
    expect(labelled.map((account) => account.name)).toEqual(['Conto deposito', 'Revolut']);
  });

  test('the overview split names liquidity and the deposit', async () => {
    const labelled = labelBudgetAccounts(accounts);
    const split = splitEurBalances(labelled);
    await renderWithProviders(<BudgetHero total={split.total} accounts={labelled} masked={false} />);
    expect(screen.getByText('Saldo totale')).toBeTruthy();
    expect(screen.getByTestId('budget-balance-split').props.children).toBe(
      `${formatMoney(split.liquidity)} liquidi · ${formatMoney(split.deposit)} in deposito`,
    );
    expect(screen.getByText('Conto deposito')).toBeTruthy();
  });

  test('without a linked savings account the estimate is a stimato card in the total', async () => {
    const current = revolut({ id: 'main', kind: 'current', name: 'Revolut', balance: { amount: 8.09, currency: 'EUR' } });
    const shown = withEstimatedDeposit([current], 563);
    expect(shown.map((account) => account.id)).toEqual(['main', ESTIMATED_DEPOSIT_ID]);
    expect(shown[1]).toMatchObject({ name: 'Conto deposito', institutionName: 'stimato', kind: 'savings' });
    const split = splitEurBalances(shown);
    expect(split).toEqual({ liquidity: 8.09, deposit: 563, total: 571.09 });
    expect(sumEurBalances(shown)).toBe(571.09);

    await renderWithProviders(<BudgetHero total={split.total} accounts={shown} masked={false} />);
    expect(screen.getByText('stimato')).toBeTruthy();
    expect(screen.getByTestId('budget-balance-split').props.children).toBe(
      `${formatMoney(split.liquidity)} liquidi · ${formatMoney(split.deposit)} in deposito`,
    );
  });

  test('a linked savings account keeps its balance and drops the estimate', () => {
    const current = revolut({ id: 'main', kind: 'current', balance: { amount: 8.09, currency: 'EUR' } });
    const savings = revolut({ id: 'dep', kind: 'savings', balance: { amount: 900, currency: 'EUR' } });
    const shown = withEstimatedDeposit([savings, current], 563, { amount: 12450.5, baselineEstimate: 563 });
    expect(shown.map((account) => account.id)).toEqual(['dep', 'main']);
    expect(sumEurBalances(shown)).toBe(908.09);
    expect(withEstimatedDeposit([current], 0).map((account) => account.id)).toEqual(['main']);
  });

  test('a manual anchor replaces the estimate and stays in the total, including zero', async () => {
    const current = revolut({ id: 'main', kind: 'current', balance: { amount: 8.09, currency: 'EUR' } });
    const saved = { amount: 12450.5, baselineEstimate: 563 };
    const shown = withEstimatedDeposit([current], 563, saved);
    expect(shown.map((account) => account.id)).toEqual(['main', ESTIMATED_DEPOSIT_ID]);
    expect(shown[1]).toMatchObject({
      name: 'Conto deposito',
      institutionName: 'aggiornato a mano',
      kind: 'savings',
      balance: { amount: 12450.5, currency: 'EUR' },
    });
    expect(sumEurBalances(shown)).toBe(8.09 + 12450.5);

    const afterTransfer = withEstimatedDeposit([current], 663, saved);
    expect(afterTransfer[1]?.balance.amount).toBe(12550.5);
    expect(sumEurBalances(afterTransfer)).toBe(8.09 + 12550.5);

    const zero = withEstimatedDeposit([current], 100, { amount: 0, baselineEstimate: 100 });
    expect(zero[1]).toMatchObject({ institutionName: 'aggiornato a mano', balance: { amount: 0 } });
    expect(sumEurBalances(zero)).toBe(8.09);

    await renderWithProviders(<BudgetHero total={sumEurBalances(zero)} accounts={zero} masked={false} />);
    expect(screen.getByText('aggiornato a mano')).toBeTruthy();
    expect(screen.getByTestId('budget-balance-split').props.children).toBe(
      `${formatMoney(8.09)} liquidi · ${formatMoney(0)} in deposito`,
    );
    expect(screen.getByText(formatMoney(0))).toBeTruthy();
  });
});
