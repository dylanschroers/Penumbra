import { BetsCompact, BetsView } from "./BetsView";
import { HoldingsCompact, HoldingsView } from "./HoldingsView";
import { SpendingCompact, SpendingView } from "./SpendingView";
import { type Tab, useFinancesState } from "./state";
import "./finances.css";

export { FinancesProvider } from "./state";

const TABS: { id: Tab; label: string }[] = [
  { id: "spending", label: "Spending" },
  { id: "stock", label: "Stocks" },
  { id: "crypto", label: "Crypto" },
  { id: "bets", label: "Bets" },
];

export function FinancesCompact() {
  const { tab } = useFinancesState();
  return (
    <div className="fin fin--compact">
      {tab === "spending" && <SpendingCompact />}
      {(tab === "stock" || tab === "crypto") && <HoldingsCompact kind={tab} />}
      {tab === "bets" && <BetsCompact />}
    </div>
  );
}

export function FinancesExpanded() {
  const { tab, setTab } = useFinancesState();
  return (
    <div className="fin">
      <div className="fin__tabs" role="tablist" aria-label="Finances">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className="fin__tab"
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="fin__panel" role="tabpanel">
        {tab === "spending" && <SpendingView />}
        {(tab === "stock" || tab === "crypto") && (
          <HoldingsView key={tab} kind={tab} />
        )}
        {tab === "bets" && <BetsView />}
      </div>
      {(tab === "stock" || tab === "bets") && (
        <p className="fin__sample">Sample data, changes are not saved.</p>
      )}
    </div>
  );
}
