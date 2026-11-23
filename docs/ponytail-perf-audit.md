# Ponytail performance and lean audit

What this repo does: Folio is one person's finance app (Expo SDK 58, Android and web). The phone shows an investment book and a budget. A Cloudflare Worker fetches Kraken, Yahoo, Frankfurter, wallets, IBKR, news, and, when switched on, the bank.

Load assumed: one person. Budget math is judged at about 1,600 movements (the categoriser already says it is built for a 1.5k feed). The mock generator is only about four months, so these costs show up once `EXPO_PUBLIC_BUDGET_SOURCE=remote` is on, or if that history is imported. The portfolio is a few dozen holdings, not thousands of users.

React Compiler is on (`app.json` `experiments.reactCompiler`). Values with stable inputs are already cached. The items below still run because a new `Date`, a second hook call, or a cache write creates new work. Adding `useMemo` around an already-stable value does nothing.

Scrub, the movements list, and D1 list queries were read. The chart finger path is mostly on the UI thread. The movements list is a virtualized `SectionList`. Transaction list queries already have indexes on `(account_id, booking_date, id)` and `(booking_date, id)`.

## Findings

1. **Categorising runs once per mounted hook** (`src/features/budget/hooks.ts:27-41`, also `:80` and `:98`)
   - **Impact:** high. **Effort:** small. **Safe no-behaviour-change:** yes.
   - **Problem:** `useCategorizedTransactions` calls `applyCategories` on the whole book (`categorize.ts:562`). Each call copies every row, runs the keyword rules, then pairs internal transfers. Panoramica calls it, then `useRecurring` calls it again (`overview.tsx:84-86`). Budget does the same via `useBudgetProgress` and `useRecurring` (`budgets.tsx:279-280`). Visited tabs stay mounted, so one refetch can categorise the same 1,600 rows four to six times.
   - **Fix:** Keep one result for the pair `(raw rows, user rules, overrides, accounts)`. A module-level cache on those references is enough. `useRecurring` and `useBudgetProgress` should take that array, not call the hook again.

2. **A new `Date` on every paint redoes the budget sums** (`src/app/(budget)/overview.tsx:85-100`, `src/app/(budget)/analytics.tsx:131-144`)
   - **Impact:** high. **Effort:** small. **Safe no-behaviour-change:** yes for a session (same freeze the movements screen already uses at `transactions.tsx:101`).
   - **Problem:** Both screens do `const now = new Date()` in the body. The compiler cannot reuse work that closes over that object. `useRecurring(now)` lists `now` as a dependency (`hooks.ts:94`), so recurring detection runs on every Panoramica render, not only when rows change. Panoramica also builds the month curve twice (`monthSpendComparison` at `analytics.ts:198` calls `monthToDateCumulative`, then the screen calls it again at `overview.tsx:98`) and sorts every row to keep five (`recentTransactions`, `analytics.ts:359`). Analisi calls `monthlyTrend` (`analytics.ts:218`), which filters the full book twice per month for six months.
   - **Fix:** Freeze the civil day once, as Movimenti does. Walk the book once and return spent, the curve, the category split, the six-month trend, and the five recent rows.

3. **The saved portfolio cache blocks the splash and is rewritten on every quote** (`src/services/query-persister.ts:19-54`, `src/app/_layout.tsx:135-160`)
   - **Impact:** high. **Effort:** small. **Safe no-behaviour-change:** no. The first chart paint would wait on the network if history is left out.
   - **Problem:** Splash stays up until `JSON.parse` of the whole persisted cache finishes. The cache includes every `history` query. `ALL` is up to about ten years of daily Yahoo closes per holding (see finding 4). Any quote update (crypto every 30s) notifies the cache, and 500ms later the phone stringifies that blob again on the JS thread.
   - **Fix:** Persist the snapshot and the downsampled line (the chart keeps at most 160 points, `src/lib/downsample.ts:4`). Leave the raw Worker series out. Do not wait on the big parse before hiding the splash.

4. **The first stock chart downloads ten years of daily bars** (`worker/src/ibkr/history.ts:145-174`, pool at `:216`)
   - **Impact:** high on a cold Worker. **Effort:** small. **Safe no-behaviour-change:** yes for 1D, 1W, 1M, and 1Y. The drawn window does not use the extra years.
   - **Problem:** For any range except 1D, `rawBars` asks Yahoo for `now − 10 years` of daily closes, for every stock, four at a time. Each holding also reads its own KV symbol key (`symbolCandidates`, `:128`). A 1W open pays for `ALL`. KV then keeps it (`yraw:v1:<id>:1d`, 6h fresh). Frankfurter itself is one call and is KV-cached (`fxBook`, `:91`).
   - **Fix:** Ask Yahoo for the range window plus a few days, not ten years, unless the range is `ALL`.

5. **The hero line is rebuilt from scratch every live quote** (`src/services/portfolio.ts:260-296`, `src/services/hooks.ts:236-249`)
   - **Impact:** medium. **Effort:** small. **Safe no-behaviour-change:** yes if the prefix is unchanged.
   - **Problem:** `useValueHistory` rebuilds when `live.t` or `live.value` changes. That is every crypto quote (30s). `buildValueHistory` walks the densest series and binary-searches every other series at each timestamp. `ALL` can be thousands of daily points times the number of holdings. The chart then throws most of them away (`chartPointBudget` caps at 160).
   - **Fix:** If positions, series, and range are the same, replace only the last point with the live total.

6. **Every movements page scans pending rows before it returns** (`worker/src/banking/store.ts:247-248` and `:297-298`)
   - **Impact:** medium once the bank link is on. **Effort:** small. **Safe no-behaviour-change:** yes for this app. The phone already drops the same rows in `src/features/budget/pending-dedupe.ts`.
   - **Problem:** `listTransactions` calls `purgeSuperseded` on every page. That starts with `SELECT * FROM bank_transactions WHERE status = 'pending'`. The indexes in `worker/migrations/0001_banking.sql:53-54` are on booking date, not status, so this is a full table scan. The app then walks pages one after another (`remote-data-source.ts:87-103`): 1,600 rows is four scans of 500 before the screen can categorise. The `shortcut:` on `:295` allows one scan per sync, not one scan per page.
   - **Fix:** Purge only inside `upsertTransactions` (`:201`). Add `CREATE INDEX ... ON bank_transactions (status)` only if that write-path scan is still hot after history grows.

7. **A cold stock quote fans out one KV read per holding** (`worker/src/ibkr/quotes.ts:161-166`, `worker/src/ibkr/history.ts:128-142`)
   - **Impact:** medium on a cold isolate. **Effort:** medium. **Safe no-behaviour-change:** yes.
   - **Problem:** Before the one Yahoo spark batch, each stock does its own `ysym:v1` KV get, and a miss can call Yahoo search. The warm path is fine: the whole book is cached for 90s while the market is open and 15 minutes when it is closed (`quotes.ts:219-221`).
   - **Fix:** Store the symbol next to the quote book so a book miss does not re-read one KV key per holding. Leave Kraken OHLC sequential (`worker/src/app.ts:258-260`); that is the rate-limit guard, not an accident.

8. **The pending-payment matcher is copied** (`src/features/budget/pending-dedupe.ts:10-91`, `worker/src/banking/mapping.ts:243-335`)
   - **Impact:** medium (the two copies can drift). **Effort:** medium. **Safe no-behaviour-change:** yes only if the existing tests on both sides stay green. Not a delete.
   - **Problem:** Same 5-day window, same description key, same ranking, written twice. The file comment says they must match. A later edit to one side double-counts a card payment again.
   - **Fix:** One function, called from both. Do not fold it into the deposit matchers. Those are different rules and should stay: keyword savings (`isSavingsMove`, `categorize.ts:377`), the conto-deposito leg (`:350`), own-account text (`isOwnTransfer`, `:278`), then amount pairing (`matchInternalTransferIds`, `:474`).

9. **The movements list repaints every visible row on a keystroke** (`src/app/(budget)/transactions.tsx:163` and `:298-308`)
   - **Impact:** medium while filtering a long book. **Effort:** small. **Safe no-behaviour-change:** yes.
   - **Problem:** The list is virtualized (`initialNumToRender` 40, `windowSize` 11), so 1,600 rows are not all mounted. `updateCellsBatchingPeriod={0}` commits each cell immediately during a fling. `renderItem` is a new function every render and `TransactionRow` is not memoized, so each search character re-renders every on-screen row (each row also calls `useCategory`).
   - **Fix:** Memo the row on `tx`, `today`, and `masked`. Drop the `0` batching period and use the default.

10. **News mounts every article in a scroll view** (`src/app/(invest)/news.tsx:62-67`, cap `worker/src/news/normalize.ts:6`)
    - **Impact:** low. **Effort:** small. **Safe no-behaviour-change:** yes.
    - **Problem:** The screen maps up to 100 articles inside `Screen`'s `ScrollView`, each with an image. That is the whole feed, not a window.
    - **Fix:** Render the feed with a `FlatList` (or the existing `SectionList` pattern) when this scroll gets heavy. Not worth doing before the budget book.

11. **Scrub still formats the hero on the JS thread** (`src/components/charts/scrub.ts:75`, `src/components/ui/hero-balance.tsx:45-49`, `src/features/portfolio/portfolio-hero.tsx:57-63`)
    - **Impact:** low. **Effort:** tiny. **Safe no-behaviour-change:** yes.
    - **Problem:** The cursor and the line stay on the UI thread, and `ValueChart` is memoized so the gifted-charts series is not rebuilt while the finger moves. Every 32ms the hero still hops to JS (`scheduleOnRN`) to `setState` and format euros. That re-renders the hero text, not the plot.
    - **Fix:** Leave it unless the total stutters under the finger. If it does, raise `SCRUB_HERO_MS` and skip the update when the rounded cents did not change.

12. **Three dependencies are never imported** (`package.json:7`, `:14`, `:16`)
    - **Impact:** low for the JS bundle (Metro does not include them), medium for the Android binary if autolinking still compiles them. **Effort:** small. **Safe no-behaviour-change:** yes.
    - **Problem:** `@expo/ui`, `expo-device`, and `expo-glass-effect` have no import under `src/` and are not Expo plugins in `app.json`. `expo-updates` stays: `app.json` sets `updates.url`.
    - **Fix:** Remove those three packages. Confirm `expo-doctor` and an Android build still link.

13. **`categorize` accepts a clock it never reads** (`src/features/budget/categorize.ts:31-32`)
    - **Impact:** low. **Effort:** tiny. **Safe no-behaviour-change:** yes.
    - **Problem:** `CategorizeOptions.now` is documented as unused. No caller passes it. `builtinRules` is used by tests; keep that.
    - **Fix:** Delete the `now` field.

14. **The mock book is built twice per refresh** (`src/features/budget/data-source.ts:63-78`)
    - **Impact:** low. **Effort:** tiny. **Safe no-behaviour-change:** yes.
    - **Problem:** `getAccounts` and `getTransactions` each call `createMockBudgetData` and each wait 250ms. The queries run together, so the wait is one 250ms, but the generator still runs twice. This is the mock only. The remote source does not do it.
    - **Fix:** Build the mock once per civil day and share it.

15. **Two Italian cadence labels** (`src/features/budget/budgets-view.ts:84`, `src/features/budget/components/transaction-row.tsx:11`)
    - **Impact:** low. **Effort:** tiny. **Safe no-behaviour-change:** yes.
    - **Problem:** The same four strings ("Ogni settimana" and the rest) live in two files. The row does not import the exported one.
    - **Fix:** Import `CADENCE_LABEL` from `budgets-view.ts` in the row.

## Checked, not a finding

- Deposit and transfer rules are four different checks, not four copies. See finding 8.
- No React Query refetch loop. `retryOnMount: false` on wallets and crypto (`src/services/hooks.ts:42` and `:97`) is what stops the old "error clears, observer refetches" cycle. Focus refetch uses the stale times already set (budget 60s, crypto 30s, stocks 90s).
- Kraken candles stay sequential on purpose (`worker/src/app.ts:258`).
- Wallet balances are one batched `eth_call` (`worker/src/wallets/ethereum.ts:204`), with a sequential fallback only if the provider rejects the batch.
- News feeds are fetched together and cached in the isolate for 10 minutes (`worker/src/news/load.ts:49-57`).
- `formatRelativeTime` and the `HeroGlow` alias from the earlier audit are already gone.

## Shortcut ledger

`src/services/portfolio.ts:233`, 1D chart opens on the previous-close total. ceiling: not the price 24h earlier. upgrade: when the 1D window itself opens on those previous closes.

`src/services/auth/token.ts:9`, device token in AsyncStorage. ceiling: the 0.2.0 binary does not link SecureStore. upgrade: when the next APK includes that module.

`worker/src/ibkr/history.ts:16`, quantity is today's holding except where the Flex file has trades. ceiling: trades before `fromDate`, splits, and transfers are missing. upgrade: none named. `no-trigger`

`worker/src/ibkr/parse.ts:63`, Flex parse skips splits and transfers. ceiling: a split can look like a crash. upgrade: when a chart shows a split as a crash.

`worker/src/ibkr/quotes.ts:28`, a failed Yahoo refresh keeps the last book. ceiling: 36h, then the statement mark. upgrade: when a quote needs a tighter staleness bound.

`worker/src/banking/store.ts:295`, pending purge reads every pending row. ceiling: one account. upgrade: bound the scan if history grows. Finding 6 is the extra part: it runs on every read page, which the comment does not allow.

6 markers, 1 with no trigger.

## Recommended batch

Do these now. They are small, and the first three do not change what the user sees:

1. Share one categorised array (finding 1) and freeze the civil day, with one pass for the Panoramica and Analisi numbers (finding 2).
2. Stop asking Yahoo for ten years except on `ALL` (finding 4).
3. Stop purging pending rows on every movements page (finding 6).
4. Memo the movement row and restore list batching (finding 9). Remove the three unused packages and the unused `now` option (findings 12 and 13).

Do finding 3 (smaller persisted chart) in the same week if cold start still sits on the splash after that. Leave the pending-matcher merge (finding 8) until the next edit of either copy.

## Verdict

The phone redoes the 1,600-row book too often, and the first stock chart fetches far more history than the range needs. Fix those two before tuning scrub or news.

Lean: about −100 lines if the pending matcher is shared, about −15 from the cadence label, the dead `now` field, and a shared mock. −3 dependencies (`@expo/ui`, `expo-device`, `expo-glass-effect`).

Not checked: the app was not opened on a device. Live Kraken, Yahoo, Frankfurter, IBKR, and the bank were not called. No bundle analyzer was run, so native size of the unused packages is not measured. `worker/src/chat.ts` was not read line by line. Generated asset icons and the icon build script were skipped.
