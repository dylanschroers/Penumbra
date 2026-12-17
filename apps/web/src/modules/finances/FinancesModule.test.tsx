// The Finances module against a real in-memory database: what is entered in
// the Stocks and Bets tabs is stored, queued for sync, and still there after
// a remount (a reload).

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbApi } from "../../db/api";
import { createTestDb } from "../../db/testing";
import { FinancesExpanded, FinancesProvider } from "./FinancesModule";

let api: DbApi;
vi.mock("../../db/client", () => ({ getDb: () => api }));
vi.mock("../../sync/SyncClient", () => ({
  requestSync: vi.fn(),
  SYNC_EVENT: "penumbra:synced",
}));

let container: HTMLDivElement;
let root: Root;

const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));

async function mount(ui: ReactNode) {
  await act(async () => root.render(ui));
  await settle();
}

async function remount() {
  act(() => root.unmount());
  root = createRoot(container);
  await mount(
    <FinancesProvider>
      <FinancesExpanded />
    </FinancesProvider>,
  );
}

function button(name: string | RegExp): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((b) => {
    const text = b.getAttribute("aria-label") ?? b.textContent ?? "";
    return typeof name === "string" ? text.trim() === name : name.test(text);
  });
  if (!found) throw new Error(`no button ${name}`);
  return found;
}

async function click(name: string | RegExp) {
  await act(async () => button(name).click());
  await settle();
}

function field(label: string): HTMLInputElement | HTMLSelectElement {
  const found = [...container.querySelectorAll("label")].find((l) =>
    l.textContent?.trim().startsWith(label),
  );
  const input = found?.querySelector("input, select");
  if (!input) throw new Error(`no field ${label}`);
  return input as HTMLInputElement;
}

async function fill(label: string, value: string) {
  const input = field(label);
  const proto = Object.getPrototypeOf(input);
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function submit() {
  const form = container.querySelector("form");
  await act(async () => form?.requestSubmit());
  await settle();
}

beforeEach(async () => {
  api = createTestDb().api;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 404 })),
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await mount(
    <FinancesProvider>
      <FinancesExpanded />
    </FinancesProvider>,
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("Finances module", () => {
  it("stores a stock trade and its price, and keeps them after a reload", async () => {
    await click("Stocks");
    await click(/^\+ /);
    await fill("Symbol", "vti");
    await fill("Shares", "10");
    await fill("Price each", "300");
    await submit();

    const trades = await api.listTrades();
    expect(trades).toMatchObject([
      { symbol: "VTI", side: "buy", qtyE8: 1_000_000_000, priceCents: 30_000 },
    ]);
    expect((await api.collectOutbox("trades")).rows).toHaveLength(1);

    const row = container.querySelector<HTMLButtonElement>(
      "button[aria-expanded]",
    );
    await act(async () => row?.click());
    await settle();
    const price = container.querySelector<HTMLInputElement>(
      '[aria-label="Current price of VTI"]',
    );
    expect(price).not.toBeNull();
    if (price) {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      await act(async () => {
        setter?.call(price, "312.50");
        price.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        price.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
      });
      await settle();
    }
    expect(await api.listPrices()).toMatchObject([
      { id: "VTI", priceCents: 31_250 },
    ]);

    await remount();
    await click("Stocks");
    expect(container.textContent).toContain("VTI");
    expect(container.textContent).not.toContain("Sample data");
  });

  it("refuses a trade the schema would reject", async () => {
    await click("Stocks");
    await click(/^\+ /);
    await fill("Symbol", "V T I");
    await fill("Shares", "10");
    await fill("Price each", "300");
    await submit();
    expect(await api.listTrades()).toEqual([]);
  });

  it("stores a bet, settles it, and keeps it after a reload", async () => {
    await click("Bets");
    await click(/^\+ /);
    await fill("Pick", "Chiefs -3.5");
    await fill("Odds", "-110");
    await fill("Stake", "22");
    await submit();
    expect(await api.listBets()).toMatchObject([
      { pick: "Chiefs -3.5", odds: -110, stakeCents: 2_200, status: "pending" },
    ]);

    await remount();
    await click("Bets");
    expect(container.textContent).toContain("Chiefs -3.5");
  });

  it("lists arbs from the server and logs each leg as a pending bet", async () => {
    const commence = new Date(Date.now() + 3_600_000).toISOString();
    const snapshot = {
      asOf: new Date().toISOString(),
      sports: ["basketball_nba"],
      books: ["fanduel", "kalshi"],
      markets: ["h2h"],
      events: 1,
      quota: { remaining: 480, used: 20 },
      skipped: [],
      lines: [],
      arbs: [
        {
          id: "e1:h2h:",
          eventId: "e1",
          sport: "NBA",
          event: "Celtics at Knicks",
          commence,
          market: "h2h",
          margin: 0.0482,
          legs: [
            {
              book: "kalshi",
              bookTitle: "Kalshi",
              outcome: "Celtics",
              point: null,
              price: 2.05,
              effective: 2.05,
              weight: 0.5176,
              updated: null,
            },
            {
              book: "fanduel",
              bookTitle: "FanDuel",
              outcome: "Knicks",
              point: null,
              price: 2.2,
              effective: 2.2,
              weight: 0.4824,
              updated: null,
            },
          ],
        },
      ],
    };
    vi.mocked(fetch).mockImplementation(async (input) =>
      String(input).includes("/finances/odds")
        ? new Response(JSON.stringify(snapshot), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        : new Response("{}", { status: 404 }),
    );
    await click("Bets");
    await click("Arbs");
    expect(container.textContent).toContain("Celtics at Knicks");
    expect(container.textContent).toContain("480 feed credits left");

    await click("Log as placed");
    const logged = await api.listBets();
    expect(logged).toHaveLength(2);
    expect(logged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          book: "Kalshi",
          pick: "Celtics",
          odds: 105,
          stakeCents: 5_200,
          status: "pending",
          market: "Moneyline",
        }),
        expect.objectContaining({
          book: "FanDuel",
          pick: "Knicks",
          odds: 120,
          stakeCents: 4_800,
          status: "pending",
        }),
      ]),
    );
    expect(container.textContent).toContain("Logged");
  });

  it("ranks bonus bet hedges and logs the bonus bet with its hedge", async () => {
    const at = (book: string, bookTitle: string, price: number) => ({
      book,
      bookTitle,
      price,
      effective: price,
      updated: null,
    });
    const snapshot = {
      asOf: new Date().toISOString(),
      sports: ["basketball_nba"],
      books: ["draftkings", "novig"],
      markets: ["h2h"],
      events: 1,
      quota: { remaining: 480, used: 20 },
      skipped: [],
      arbs: [],
      lines: [
        {
          id: "e1:h2h:",
          eventId: "e1",
          sport: "NBA",
          event: "Celtics at Knicks",
          commence: new Date(Date.now() + 3 * 3_600_000).toISOString(),
          market: "h2h",
          outcomes: [
            {
              name: "Celtics",
              point: null,
              prices: [at("draftkings", "DraftKings", 5)],
            },
            {
              name: "Knicks",
              point: null,
              prices: [at("novig", "Novig", 1.25)],
            },
          ],
        },
      ],
    };
    vi.mocked(fetch).mockImplementation(async (input) =>
      String(input).includes("/finances/odds")
        ? new Response(JSON.stringify(snapshot), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        : new Response("{}", { status: 404 }),
    );
    await click("Bets");
    await click("Convert");
    expect(container.textContent).toContain("Celtics at Knicks");
    expect(container.textContent).toContain("Locks in +$80.00 before tax");

    await click("Log both");
    const logged = await api.listBets();
    expect(logged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          book: "DraftKings",
          pick: "Celtics",
          odds: 400,
          stakeCents: 10_000,
          kind: "bonus",
        }),
        expect.objectContaining({
          book: "Novig",
          pick: "Knicks",
          odds: -400,
          stakeCents: 32_000,
          kind: "cash",
        }),
      ]),
    );
  });

  it("ticks and skips checklist steps and moves the next marker", async () => {
    await click("Bets");
    await click("Checklist");
    expect(container.textContent).toContain(
      "Next: Decide how you'll handle taxes.",
    );
    const box = container.querySelector<HTMLInputElement>(
      'input[aria-label="Decide how you\'ll handle taxes"]',
    );
    if (!box) throw new Error("no checkbox");
    await act(async () => {
      box.click();
    });
    await vi.waitFor(async () =>
      expect((await api.listChecks()).map((r) => r.id)).toEqual(["taxes"]),
    );
    expect(container.textContent).toContain(
      "Next: Skip the books you've already joined.",
    );
    const fanduel = container.querySelector('section[aria-label="FanDuel"]');
    const skip = [...(fanduel?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent === "Skip book",
    );
    if (!skip) throw new Error("no skip book");
    await act(async () => {
      skip.click();
    });
    await vi.waitFor(async () =>
      expect(
        (await api.listChecks()).filter((r) => r.status === "skipped"),
      ).toHaveLength(3),
    );
  });

  it("walks a promo from deposit through a hedged qualifying bet", async () => {
    const at = (
      book: string,
      bookTitle: string,
      price: number,
      limit: number | null = null,
    ) => ({ book, bookTitle, price, effective: price, updated: null, limit });
    const snapshot = {
      asOf: new Date().toISOString(),
      sports: ["basketball_nba"],
      books: ["draftkings", "novig"],
      markets: ["h2h"],
      events: 1,
      quota: { remaining: 480, used: 20 },
      skipped: [],
      arbs: [],
      lines: [
        {
          id: "e1:h2h:",
          eventId: "e1",
          sport: "NBA",
          event: "Kings at Thunder",
          commence: new Date(Date.now() + 5 * 3_600_000).toISOString(),
          market: "h2h",
          outcomes: [
            {
              name: "Kings",
              point: null,
              prices: [at("draftkings", "DraftKings", 2.1)],
            },
            {
              name: "Thunder",
              point: null,
              prices: [at("novig", "Novig", 1.9, 3_000)],
            },
          ],
        },
      ],
    };
    vi.mocked(fetch).mockImplementation(async (input) =>
      String(input).includes("/finances/odds")
        ? new Response(JSON.stringify(snapshot), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        : new Response("{}", { status: 404 }),
    );
    const inCard = async (book: string, name: string) => {
      const card = container.querySelector(`li[aria-label="${book}"]`);
      const found = [...(card?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent?.trim() === name,
      );
      if (!found) throw new Error(`no ${name} on ${book}`);
      await act(async () => found.click());
      await settle();
    };

    await click("Bets");
    await click("Promos");
    await inCard("DraftKings", "Record deposit");
    await fill("Deposited at DraftKings", "25");
    await click("Save");
    expect((await api.listPromos())[0]).toMatchObject({
      id: "draftkings",
      stage: "qualify",
      depositedCents: 2_500,
    });

    await inCard("DraftKings", "Start");
    expect(container.textContent).toContain("Kings at Thunder");
    await click("Use this");
    expect(container.textContent).toContain("Bet ON Kings to win");
    await click("Placed at DraftKings");
    await click("Cancel");
    expect(container.textContent).toContain("Unhedged:");

    await click("Hedge now");
    expect(container.textContent).toContain("Bet ON Thunder to win");
    await act(async () => {
      container.querySelector<HTMLInputElement>(".fin__check input")?.click();
    });
    await click("Hedged");
    expect(container.textContent).toContain("Both bets are logged");

    const logged = await api.listBets();
    expect(logged).toHaveLength(2);
    const [a, b] = logged;
    expect(a?.pair).toBeTruthy();
    expect(a?.pair).toBe(b?.pair);
    expect(logged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          book: "DraftKings",
          pick: "Kings",
          odds: 110,
          stakeCents: 500,
          kind: "cash",
        }),
        expect.objectContaining({
          book: "Novig",
          pick: "Thunder",
          odds: -111,
          stakeCents: 552,
        }),
      ]),
    );
    expect((await api.listPromos())[0]?.stage).toBe("bonus");
    await click("Close");
    expect(container.textContent).not.toContain("Unhedged:");
  });

  it("says when the server has no odds feed", async () => {
    await click("Bets");
    await click("Arbs");
    expect(container.textContent).toContain("No odds feed on this server");
  });
});
