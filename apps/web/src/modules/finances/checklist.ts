/**
 * Plan 1 (docs/BETS_PLAN.md) as steps, in order. Progress syncs through the
 * `checks` table by step key, so a key never changes once shipped; reword
 * the text freely. Claude's steps are done when the release that builds
 * them ships, recorded here as `shipped`.
 */

export type StepStatus = "done" | "skipped";

export interface Step {
  key: string;
  who: "you" | "claude";
  title: string;
  detail: string;
  /** The release that built a Claude step. */
  shipped?: string;
}

export interface Section {
  key: string;
  title: string;
  /** A book's sign-up offer, which can be skipped as a whole. */
  book?: boolean;
  steps: Step[];
}

const TERMS =
  "Offer as of December 2026 from review sites: check the current terms first.";

const qualify = (book: string, stake = "", minOdds = "") => ({
  title: `Place the ${stake ? `${stake} ` : ""}qualifying bet and hedge it`,
  detail: `Promos → ${book} → Start${stake ? ` with ${stake}` : ""}${minOdds ? ` (odds of ${minOdds} or longer)` : ""}. It picks the game, tells you which team to back at ${book}, then sizes the Novig hedge from the odds you got.`,
});

const convertBonus = (book: string, what: string) => ({
  title: `Convert ${what}`,
  detail: `Promos → ${book} → Convert, once you've recorded the bonus bets. Back the team it names at ${book} first, then the Novig hedge it sizes, and tick Matched in full. Never leave a bonus bet unhedged.`,
});

export const CHECKLIST: Section[] = [
  {
    key: "ready",
    title: "Get ready",
    steps: [
      {
        key: "release-convert",
        who: "claude",
        title: "Ship the Convert view and this checklist",
        detail:
          "Hedges for bonus and qualifying bets, ranked after a tax estimate.",
        shipped: "v0.2.9",
      },
      {
        key: "taxes",
        who: "you",
        title: "Decide how you'll handle taxes",
        detail:
          "Winnings are taxed in full; losses count only if you itemize, and then 90% (docs/FINANCES.md → Tax). Talk to a tax pro before converting more than a few offers. Log every leg: the Bets log is your record.",
      },
      {
        key: "books-used",
        who: "you",
        title: "Skip the books you've already joined",
        detail:
          "Sign-up offers are for new accounts only. Press Skip book on each of those below.",
      },
      {
        key: "novig",
        who: "you",
        title: "Open Novig and fund it by bank transfer",
        detail:
          "Verify your ID and deposit about $1,500 by bank transfer (debit and Apple Pay reportedly cost about 3%). Every hedge goes here: a $100 bonus bet at +400 needs about $320.",
      },
    ],
  },
  {
    key: "fanduel",
    title: "FanDuel",
    book: true,
    steps: [
      {
        key: "fanduel-join",
        who: "you",
        title: "Join FanDuel and deposit at least $5",
        detail: `Bet $5, get $20 in bonus bets a day for 10 days. Start here: it has the longest clock. Set a deposit limit while you're in the account settings. ${TERMS}`,
      },
      { key: "fanduel-qualify", who: "you", ...qualify("FanDuel", "$5") },
      {
        key: "fanduel-convert",
        who: "you",
        ...convertBonus("FanDuel", "each day's $20 bonus bet, ten in all"),
        detail:
          "Each one expires 24 hours after it lands, so this is about two minutes a day for ten days. Promos → FanDuel → Record bonus bets, then Convert.",
      },
    ],
  },
  {
    key: "draftkings",
    title: "DraftKings",
    book: true,
    steps: [
      {
        key: "draftkings-join",
        who: "you",
        title: "Join DraftKings and deposit at least $5",
        detail: `Bet $5 at −500 or longer, get $150 in three $50 bonus bets over 14 days, each lasting 7 days. ${TERMS}`,
      },
      {
        key: "draftkings-qualify",
        who: "you",
        ...qualify("DraftKings", "$5", "-500"),
      },
      {
        key: "draftkings-convert",
        who: "you",
        ...convertBonus("DraftKings", "each $50 bonus bet as it lands"),
      },
    ],
  },
  {
    key: "caesars",
    title: "Caesars",
    book: true,
    steps: [
      {
        key: "caesars-join",
        who: "you",
        title: "Join Caesars and take the bonus-bet offer",
        detail: `Up to $250 in bonus bets; the other choice, ten profit boosts, is worth less. ${TERMS}`,
      },
      { key: "caesars-qualify", who: "you", ...qualify("Caesars") },
      {
        key: "caesars-convert",
        who: "you",
        ...convertBonus("Caesars", "the bonus bets"),
      },
    ],
  },
  {
    key: "fanatics",
    title: "Fanatics",
    book: true,
    steps: [
      {
        key: "fanatics-join",
        who: "you",
        title: "Join Fanatics and read how FanCash pays",
        detail: `$350 in FanCash over 7 days, or a bet match up to $1,000. If a bet placed with FanCash keeps only its winnings, convert it like a bonus bet. ${TERMS}`,
      },
      { key: "fanatics-qualify", who: "you", ...qualify("Fanatics") },
      {
        key: "fanatics-convert",
        who: "you",
        ...convertBonus("Fanatics", "the FanCash or bonus bets"),
      },
    ],
  },
  {
    key: "bet365",
    title: "bet365",
    book: true,
    steps: [
      {
        key: "manual-prices",
        who: "claude",
        title: "Let Convert take a price you type in",
        detail:
          "bet365 and Borgata aren't on the odds feed: Promos picks the game from the best other book's price, and you type what bet365 shows.",
        shipped: "v0.2.10",
      },
      {
        key: "bet365-join",
        who: "you",
        title: "Join bet365 and deposit at least $10",
        detail:
          "Bet $10, get $200 in bonus bets and 50 spins. Claim by Dec 30, 6:30 PM (seen in My Promos, Dec 16). Check the minimum odds for the bonus bets in its terms.",
      },
      { key: "bet365-qualify", who: "you", ...qualify("bet365", "$10") },
      {
        key: "bet365-convert",
        who: "you",
        ...convertBonus("bet365", "the bonus bets"),
      },
    ],
  },
  {
    key: "second-chance",
    title: "Second-chance offers",
    steps: [
      {
        key: "second-chance-convert",
        who: "claude",
        title: "Add second-chance offers to Convert",
        detail:
          "A first bet refunded as bonus bets if it loses is hedged differently: H = S(b − c) / h, with c about 0.7 for what the refund converts to.",
        shipped: "v0.2.10",
      },
    ],
  },
  {
    key: "betmgm",
    title: "BetMGM",
    book: true,
    steps: [
      {
        key: "betmgm-join",
        who: "you",
        title: "Join BetMGM and choose your first-bet size",
        detail: `First bet back as bonus bets if it loses, up to $1,500. The bigger the bet, the more it's worth, but the hedge needs Novig money too. ${TERMS}`,
      },
      {
        key: "betmgm-bet",
        who: "you",
        title: "Place the first bet at long odds and hedge it",
        detail:
          "Promos → BetMGM → Start. Book side first, then the Novig hedge it sizes.",
      },
      {
        key: "betmgm-convert",
        who: "you",
        ...convertBonus("BetMGM", "the refund if the first bet lost"),
      },
    ],
  },
  {
    key: "hardrock",
    title: "Hard Rock",
    book: true,
    steps: [
      {
        key: "hardrock-join",
        who: "you",
        title: "Join Hard Rock",
        detail: `Up to $500 in no-sweat bets over 10 days. ${TERMS}`,
      },
      {
        key: "hardrock-bet",
        who: "you",
        title: "Place each no-sweat bet at long odds and hedge it",
        detail: "Promos → Hard Rock → Start, once per no-sweat bet.",
      },
      {
        key: "hardrock-convert",
        who: "you",
        ...convertBonus("Hard Rock", "each refund"),
      },
    ],
  },
  {
    key: "betrivers",
    title: "BetRivers",
    book: true,
    steps: [
      {
        key: "betrivers-join",
        who: "you",
        title: "Join BetRivers",
        detail: `A second-chance first bet, $250 to $500. ${TERMS}`,
      },
      {
        key: "betrivers-bet",
        who: "you",
        title: "Place the first bet at long odds and hedge it",
        detail: "Promos → BetRivers → Start.",
      },
      {
        key: "betrivers-convert",
        who: "you",
        ...convertBonus("BetRivers", "the refund if the first bet lost"),
      },
    ],
  },
  {
    key: "smaller",
    title: "Smaller offers",
    steps: [
      ...(["theScore Bet", "Bally Bet", "betPARX", "Borgata"] as const).map(
        (book): Step => ({
          key: book.toLowerCase().replace(/[^a-z]/g, ""),
          who: "you",
          title: `Join ${book} and work its offer through Convert`,
          detail: `Worth about $50 to $150. Work it from Promos → ${book}. ${TERMS}`,
        }),
      ),
    ],
  },
  {
    key: "finish",
    title: "Finish",
    steps: [
      {
        key: "withdraw",
        who: "you",
        title: "Withdraw from each book once its offers are done",
        detail:
          "Leave nothing sitting at books, which limit accounts that only take promos. Record each withdrawal on the book's card in Promos.",
      },
      {
        key: "reconcile",
        who: "you",
        title: "Check the Log against what the books paid",
        detail:
          "From bonus bets and Profit in the Log should match each book's history within a few dollars. Settle every logged bet first.",
      },
      {
        key: "reloads",
        who: "you",
        title: "Check each book's promotions once a week",
        detail:
          "Bonus bets and second chances go through Promos; profit boosts through Convert.",
      },
    ],
  },
];

export const allSteps = (sections: Section[] = CHECKLIST) =>
  sections.flatMap((s) => s.steps);

export function stepStatus(
  step: Step,
  marks: Record<string, StepStatus>,
): StepStatus | null {
  if (step.who === "claude") return step.shipped ? "done" : null;
  return marks[step.key] ?? null;
}

/** Your first step neither done nor skipped; Claude's don't block it. */
export function nextStep(
  marks: Record<string, StepStatus>,
  sections: Section[] = CHECKLIST,
): Step | null {
  return (
    allSteps(sections).find(
      (s) => s.who === "you" && stepStatus(s, marks) === null,
    ) ?? null
  );
}

export function progress(
  marks: Record<string, StepStatus>,
  sections: Section[] = CHECKLIST,
): { finished: number; total: number } {
  const steps = allSteps(sections);
  return {
    finished: steps.filter((s) => stepStatus(s, marks) !== null).length,
    total: steps.length,
  };
}
