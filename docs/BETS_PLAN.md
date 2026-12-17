# Bets: plan for promo conversion and +EV betting

Status: plan, nothing here is built yet beyond the Arbs view
([FINANCES.md](FINANCES.md#arbitrage)). Written 2026-12-16 for New Jersey.
Numbers from review sites are marked as such; check each book's own terms.

Order: **Plan 1** (promo conversion) starts now and pays first. **Plan 2**
(+EV) starts once Plan 1's tools exist, because it reuses them and needs a
paid feed plan. **Plan 3** (boost arbs) rides on Plan 1's calculator once both
are running.

Ground rules for all three:

- Bets at sportsbooks are placed by hand. Their terms ban automation, and the
  repo forbids any key that can trade until docs/FINANCES.md "Before any key
  can trade" is built.
- One account per person per book, real identity, physically in NJ (books
  check location with GeoComply). Multi-accounting is what gets winnings
  voided; matched betting on your own accounts is allowed.
- Hedge on **Novig** first: no fee on pregame straight trades (per review
  sites). ProphetX next (2% of net winnings). Kalshi and Polymarket US cost
  about 1.75% per contract at even odds, so they are the last resort.

---

## Plan 1: convert sign-up and reload promos to cash

### Why the numbers favor it

A bonus bet's stake is not returned ("SNR"): a $100 bonus bet at +400 pays
$400 if it wins and nothing if it loses. Back it at a long price, hedge the
other side on an exchange, and you keep about 70 to 80% of its face value
whichever side wins. Review-site figures for NJ offers in December 2026:

| Book | Offer (check terms) | Type | Rough cash value |
|---|---|---|---|
| bet365 | bet $10, get $200 to $365 bonus bets | SNR | $150 to $270 |
| Fanatics | $350 FanCash over 7 days, or up to $1,000 bet match | FanCash | ~$250 |
| Caesars | up to $250 bonus bets, or 10 profit boosts | SNR / boost | ~$100 to $175 |
| FanDuel | bet $5, $20 bonus bet a day for 10 days | SNR, each expires 24 h | ~$140 |
| DraftKings | bet $5 (odds −500 or longer), $150 in three $50 drops over 14 days | SNR, 7-day expiry | ~$105 |
| BetMGM | first bet back as bonus bets if it loses, up to $1,500 | second chance | $300 to $500 hedged |
| Hard Rock | up to $500 in no-sweat bets over 10 days | second chance | ~$150 to $200 |
| BetRivers | second-chance bet up to $250 to $500 | second chance | ~$100 to $175 |
| theScore, Bally, betPARX, Borgata | smaller first-bet offers | mixed | ~$50 to $150 each |

Expected total: **$1,500 to $2,500 one time**, for the books you have not
used. Afterward, reloads (profit boosts, odds boosts, bet-and-get) are worth
roughly $100 to $300 a month if you hedge every one.

### The math (what the tool will compute)

Decimal odds throughout. `b` = book's odds, `h` = exchange's odds after its
fee (`after_fee` in odds.rs).

- **Bonus bet (SNR), stake B.** Hedge stake `H = B(b − 1) / h`. Locked
  profit `B(b − 1)(1 − 1/h)`. Conversion `(b − 1)(1 − 1/h)`: best between
  about +300 and +600; it falls off fast below +250 (review-site consensus).
  Example: B = $100, b = 5.0, h = 1.25 → H = $320, profit $80 (80%).
- **Qualifying cash bet, stake S** (the $5 or $10 that unlocks a bonus).
  Hedge `H = S·b / h`; the small loss `S + H − S·b` is the cost of the offer.
  Use odds near even so the loss is cents.
- **Second chance / no sweat, stake S, refund as bonus bets converting at
  `c` (about 0.7).** Hedge `H = S(b − c) / h` equalizes both outcomes:
  profit ≈ `S(b − 1) − H`. Back a long price so the likely outcome is the
  refund.
- **Profit boost of `k` (0.25, 0.5, 1.0) on a cash bet.** Boosted odds
  `b' = 1 + (b − 1)(1 + k)`, then it is an ordinary cash arb against `h`;
  capped by the boost's max stake.

### Steps, in order

**Week 0: setup (you)**

1. Fund Novig by bank transfer, not debit card (review sites report a 3% fee
   on debit and Apple Pay). Keep about $1,000 there for hedges; a $100 bonus
   at +400 needs a $320 hedge.
2. Write down which NJ books you already have accounts at. Those offers are
   gone; start with the biggest remaining ones in the table.
3. Set a deposit limit at each book in its responsible-gaming settings.
4. Taxes, before the first conversion (see Risks). Decide with a tax
   professional how hedge legs will be reported.

**Week 0: tools (me, two slices)**

5. **Slice P1a: "kind" on bets.** Add `kind` (`cash`, `bonus`, `refund`) to
   the `bets` table so a lost bonus bet costs $0 in profit and ROI, and so
   promo profit can be shown apart from betting profit. It is a sync schema
   change: `packages/shared` validation, the server's `SyncBet`, a client
   migration, conformance. Done when a logged bonus bet that loses shows $0
   lost and the Bets stats split cash, promo and total.
   *Built on `feat/bets-convert` as `cash` and `bonus`: a second-chance
   refund arrives as a bonus bet, so `refund` was not needed.*
6. **Slice P1b: Convert view.** Next to Log and Arbs. Pick a book, an offer
   type (bonus bet, qualifying bet, second chance, profit boost) and an
   amount; it scans the current snapshot for every game at that book against
   Novig, ProphetX and the rest after fees, and ranks by conversion. Each row
   shows both stakes and the locked profit; **Log both** records the book leg
   with its kind and the hedge leg. Uses the snapshot already cached, so no
   extra credits. Done when, against live odds, a $100 bonus bet at a chosen
   book shows the best few conversions above 70% and logging adds both legs.
   *Built on `feat/bets-convert` for bonus and qualifying bets, ranked after a
   tax estimate; live, a $100 DraftKings bonus bet converts at 70 to 76% on
   Novig. Second chance and profit boost are still to do: a boost applies to
   one game the book picks, so it needs the game chosen, not a scan.*
7. **Slice P1c: offer tracker** (optional, after P1b). A small synced table:
   book, offer, amount, kind, expiry, status (todo, qualifying, converting,
   done), cash locked. The tab shows what is left and what expires soon.
   FanDuel's 24-hour bonus bets are the reason to have it.

**Weeks 1 to 4: run it (you, with the tools)**

8. Per book: register, deposit the minimum, place the qualifying bet near
   even odds and hedge it, wait for the bonus to arrive.
9. Convert each bonus bet within its expiry: open Convert, pick the top row
   whose book price you can see at the book right now, place the book leg
   first (that price moves), then the hedge on Novig, then Log both.
10. Every hedge leg on the exchange must be fully matched before the game
    starts. If the hedge price has moved, re-run Convert and hedge at the new
    price; never leave a bonus bet unhedged.
11. Withdraw profit from the books once each offer is done, so balances don't
    sit at books that may limit you.

**Ongoing: reloads.** Check each book's promotions page once a week; anything
with a bonus bet, second chance or profit boost goes through Convert.

### Risks

- **Tax can eat most of it.** Since 2026, gambling losses are deductible only
  up to 90%, only against winnings, and only if you itemize (One Big Beautiful
  Bill Act, IRC 165(d)); a repeal had not passed as of December 2026. A
  converted $100 bonus bet that wins makes $400 of winnings at the book while
  the $320 hedge loses on Novig. If those losses aren't deductible (standard
  deduction) the $80 profit can be taxed as $400 of income. Whether exchange
  contracts count as gambling, capital gains or something else is unsettled;
  Novig reportedly sends a 1099-MISC above $2,000 of redemptions, Kalshi sends
  only a statement. Talk to a tax professional before scaling past the first
  few offers, and keep every bet logged (the Bets table is that record).
- **Wrong side placed, or hedge not matched.** Place the book leg, then the
  hedge, and check both confirmations before logging. An unhedged long shot is
  a straight gamble.
- **Bonus terms.** Minimum odds, expiry, excluded markets, FanCash usable only
  on some bets. Read each offer's terms; the tracker records expiry.
- **Limits.** Books limit accounts that only take promos and hedge. It costs
  future reloads, not the sign-up value. Mixing in normal-looking bets is
  common practice; it does not change the math.
- **Venue risk.** Novig is subject to the same state-versus-CFTC fight as
  Kalshi. Keep only the working balance there.

### Done when

All open sign-up offers are converted, each logged with its kind, and the Bets
tab shows promo profit within a few dollars of what the books paid out.

---

## Plan 2: +EV betting against exchange prices

### Why the numbers favor it

Exchanges price close to fair because traders with money on both sides move
them fast; retail books trail them and post soft lines on smaller markets.
When a book pays more than the exchange's fair price, the bet has positive
expected value. Typical edges are 2 to 5%, ten times an arb's margin, but each
bet can lose; only the average is positive.

Rough expectation: 1,000 bets of $50 at a 3% average edge → +$1,500 expected,
one standard deviation about ±$1,600, so about an 83% chance of being up after
1,000 bets. Twenty bets a day at $100 and 3% → about $60 a day, $20k a year,
**until the books limit you**, which for a pure +EV bettor is typically weeks
to months per book. Plan 1's accounts are the same accounts.

### Method

1. **Fair price.** For each game and market, take an exchange's two prices
   (Novig, then Kalshi, then Polymarket US) and remove the margin
   multiplicatively: `p_i = (1/d_i) / Σ(1/d_j)`. Only trust it when the
   exchange shows at least $200 matched on each side (`bet_limit` from the
   feed's `includeBetLimits`) and the price is under 5 minutes old. When two
   exchanges qualify, average their fair probabilities.
2. **Edge.** `EV = p · d_book − 1`. Show bets at 2% or more. Under 2%, the
   uncertainty in the fair price is about as big as the edge.
3. **Size.** Quarter Kelly, capped: `stake = bankroll × 0.25 × (p·d − 1)/(d − 1)`,
   at most 2% of bankroll. On a $2,000 bankroll that is mostly $10 to $40 a
   bet. Full Kelly is too volatile when the fair price is itself an estimate.
4. **Proof: closing line value (CLV).** For every +EV bet, record the
   exchange's fair price just before the game starts. `CLV = d_taken · p_close − 1`.
   Results take thousands of bets to mean anything; CLV shows within a few
   hundred whether the edge is real. Rule: after 300 bets, average CLV above
   +1% → keep going and raise stakes; around 0 → stop, the fair price isn't
   good enough.

### Steps, in order

**Before starting (you):** move to The Odds API's $30 plan (20,000 credits a
month; historical odds included). Budget: the default 14 books are two
"regions", so one refresh of 5 sports, 1 market costs 10 credits. Every 15
minutes from 10:00 to 24:00 is 56 refreshes a day, about 16,800 a month, plus
CLV snapshots. Set a bankroll for +EV separate from the hedge float.

**Tools (me, three slices):**

1. **Slice P2a: fair prices on the server.** Request `includeBetLimits=true`,
   compute the fair probability per outcome from qualifying exchanges, and
   return `edges`: every book price at or above the threshold with its EV,
   fair odds, exchange used and depth. Done when unit tests cover the margin
   removal, the depth and staleness gates, and two-exchange averaging, and a
   live call lists edges with their sources.
2. **Slice P2b: +EV view.** A list sorted by EV with the Kelly stake for a
   bankroll set in the view, the book price to look for, and **Log**, which
   records the bet with its fair probability at placement. Done when logging
   an edge stores the fair price and the view hides edges whose game started.
3. **Slice P2c: CLV capture and results.** A server job that, for each pending
   logged +EV bet, fetches its sport a few minutes before start (one live
   call per sport, shared across bets) and stores the closing fair price. The
   Bets tab gains CLV per bet, average CLV, and ROI by book and by sport.
   Done when a bet logged in the afternoon shows its CLV after kickoff without
   anyone opening the app.
4. **Polling.** Move the odds fetch to a server schedule within the credit
   budget above, so the view is warm when opened; manual Refresh stays rate
   limited.

**Running it (you):** check the +EV view a few times a day, place what it
shows at the book if the price is still there, log it. Review CLV weekly. Cut
stakes in half if CLV drops under +0.5% for two weeks.

### Risks

- **The fair price is wrong.** Exchange lines are fast but thin on small
  games; that is why the depth gate exists and why CLV, not results, decides
  whether to continue.
- **Variance.** Losing streaks of 15 to 20% of bankroll are normal at quarter
  Kelly. Don't raise stakes after wins or chase after losses.
- **Limits.** Expected. Each book's limit ends its share of the edge; Plan 1
  promos still work there for a while.
- **Taxes.** Same 90% rule as Plan 1. With +EV the losses are real bets, so
  itemizing matters even more.
- **Feed cost.** $30 a month needs about $1,000 a month of action at a 3%
  edge to break even. Below that, stay on the free plan and check by hand.

### Done when

300 logged +EV bets with CLV recorded, and a decision from the CLV rule above.

---

## Plan 3 (after 1 and 2 are running): boosted-odds arbs

Books post daily odds boosts and profit-boost tokens, usually capped at $25 to
$50. Many are priced above fair, so hedged on Novig they lock 5 to 15%: about
$2 to $7 per boost, a few a week across 13 books. The feed doesn't carry
boosts, so the input is by hand: in Convert (Plan 1), choose "Profit boost" or
type the boosted odds; it finds the best hedge after fees and logs both legs.
No new server work. Start once Plan 1's Convert view exists and Plan 2's
polling keeps the snapshot fresh, since boosts often expire within hours.

---

## Sources

Promo amounts: [Covers](https://www.covers.com/betting/bonuses/new-jersey-best-bonuses-and-promo-codes),
[RotoWire](https://www.rotowire.com/betting/promos/new-jersey),
[Legal Sports Report](https://www.legalsportsreport.com/sports-betting/promos/nj/),
[SI](https://www.si.com/betting/usa/new-jersey/sportsbook-promos),
[Sportsbook Review](https://www.sportsbookreview.com/bonuses-new-jersey/).
Bonus terms: [Covers](https://www.covers.com/betting/bonuses),
[Sportsbook Review](https://www.sportsbookreview.com/bonuses/).
Conversion rates and formulas: [Bettor Stack](https://bettorstack.com/bonus-bet-calculator/),
[Matched Income](https://matchedincome.com/tools/matched-betting-calculator/),
[DarkHorse Odds](https://about.darkhorseodds.com/calculators/bonus-bet),
[Odds Matched](https://www.oddsmatched.com/matched-betting-guide/betrivers-matched-betting-guide-2026-how-to-turn-the-betrivers-bonus-into-guaranteed-profit).
Exchange fees: [lines.com](https://www.lines.com/prediction-market/best-apps),
[OddsAssist on Novig](https://oddsassist.com/prediction-markets/novig-fees/),
[lines.com on ProphetX](https://www.lines.com/prediction-market/prophetx-review),
[rivo.markets on Kalshi](https://rivo.markets/learn/kalshi-fees).
Taxes: [Womble Bond Dickinson](https://fedgov.womblebonddickinson.com/post/102l1aj/client-alert-changes-to-gambling-loss-deductions-under-the-one-big-beautiful-bil),
[KPMG](https://kpmg.com/kpmg-us/content/dam/kpmg/pdf/2025/gambling-losses-under-one-big-beautiful-bill.pdf),
[US Poker on the stopgap](https://www.uspoker.com/blog/senate-stopgap-omits-gambling-loss-fix-leaving-90-cap-in-place-for-2026-returns/47189/),
[NATP](https://www.natptax.com/news-insights/blog/prediction-market-contracts-are-showing-up-on-client-returns/),
[MarketMath](https://marketmath.io/blog/how-prediction-markets-taxed).
+EV method: [XCLSV on devigging](https://xclsvmedia.com/how-to-devig-betting-lines-in-2026-the-complete-guide-to-finding-true-odds/),
[Outlier on Kelly](https://help.outlier.bet/en/articles/12581126-how-to-use-the-ev-badges-on-outlier),
[OddsShopper](https://www.oddsshopper.com/articles/betting-101/positive-ev-betting-strategy).
Feed: [The Odds API historical odds](https://the-odds-api.com/historical-odds-data/),
[The Odds API v4 docs](https://the-odds-api.com/liveapi/guides/v4/),
[OddsPapi pricing comparison](https://oddspapi.io/blog/odds-api-pricing-2026-comparison/).
