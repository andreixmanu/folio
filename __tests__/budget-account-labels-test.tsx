import { screen } from '@testing-library/react-native';

import { labelBudgetAccounts, splitEurBalances, sumEurBalances } from '@/features/budget/account-labels';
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
});
