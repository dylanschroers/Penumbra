import {
  syncBet,
  syncCheck,
  syncPrice,
  syncPromo,
  syncTrade,
} from "@penumbra/shared";
import { beforeAll, describe, expect, it } from "vitest";
import { startServer, type TestServer } from "./harness";

const EARLIER = "2026-03-01T00:00:00.000Z";
const LATER = "2026-03-02T00:00:00.000Z";

let server: TestServer;
let nextId = 0;

beforeAll(async () => {
  server = await startServer();
});

const owned = () => ({
  id: `row-${++nextId}`,
  userId: "local",
  notes: null,
  createdAt: EARLIER,
  updatedAt: EARLIER,
  deletedAt: null,
  rev: null,
});

interface Schema {
  parse(value: unknown): unknown;
  safeParse(value: unknown): { success: boolean };
}

interface Table {
  name: string;
  schema: Schema;
  row: () => Record<string, unknown>;
  accepts: [string, Record<string, unknown>][];
  rejects: [string, Record<string, unknown>][];
  required: string[];
}

const tables: Table[] = [
  {
    name: "trades",
    schema: syncTrade,
    row: () => ({
      ...owned(),
      kind: "stock",
      date: "2026-03-01",
      symbol: "VTI",
      side: "buy",
      qtyE8: 1_000_000_000,
      priceCents: 30_000,
      feeCents: 0,
      account: "Brokerage",
    }),
    accepts: [
      [
        "a crypto transfer in at no price",
        { kind: "crypto", side: "in", priceCents: 0 },
      ],
      ["a dotted symbol", { symbol: "BRK.B" }],
      ["the largest exact quantity", { qtyE8: Number.MAX_SAFE_INTEGER }],
      ["no fee or account", { feeCents: undefined, account: undefined }],
    ],
    rejects: [
      ["an unknown kind", { kind: "bond" }],
      ["an unknown side", { side: "short" }],
      ["a lowercase symbol", { symbol: "vti" }],
      ["a zero quantity", { qtyE8: 0 }],
      ["a fractional quantity", { qtyE8: 1.5 }],
      ["a negative price", { priceCents: -1 }],
      ["a negative fee", { feeCents: -1 }],
      ["a day that doesn't exist", { date: "2026-02-30" }],
      ["an account over the limit", { account: "a".repeat(101) }],
    ],
    required: ["kind", "date", "symbol", "side", "qtyE8", "priceCents"],
  },
  {
    name: "prices",
    schema: syncPrice,
    row: () => {
      const { notes: _notes, ...rest } = owned();
      return { ...rest, id: `SYM${nextId}`, priceCents: 30_148 };
    },
    accepts: [["a price under a dollar", { priceCents: 1 }]],
    rejects: [
      ["a zero price", { priceCents: 0 }],
      ["a lowercase symbol as id", { id: "vti" }],
      ["a fractional price", { priceCents: 1.5 }],
    ],
    required: ["id", "priceCents", "updatedAt"],
  },
  {
    name: "bets",
    schema: syncBet,
    row: () => ({
      ...owned(),
      date: "2026-03-01",
      sport: "NFL",
      event: "Chiefs at Bills",
      pick: "Chiefs -3.5",
      market: "Spread",
      book: "Book",
      odds: -110,
      stakeCents: 2_200,
      status: "pending",
      pair: null,
      startsAt: null,
    }),
    accepts: [
      ["plus odds", { odds: 150 }],
      ["a settled bet", { status: "won" }],
      ["a bonus bet", { kind: "bonus" }],
      ["no kind, from an older client", { kind: undefined }],
      [
        "a promo bet in a pair, with its start",
        { pair: "p1", startsAt: "2026-12-20T18:00:00.000Z" },
      ],
      ["no pair or start", { pair: null, startsAt: null }],
      [
        "no labels",
        {
          sport: undefined,
          event: undefined,
          market: undefined,
          book: undefined,
        },
      ],
    ],
    rejects: [
      ["odds under 100", { odds: 99 }],
      ["odds under -100", { odds: -99 }],
      ["fractional odds", { odds: -110.5 }],
      ["a zero stake", { stakeCents: 0 }],
      ["an unknown status", { status: "cashed" }],
      ["an unknown kind", { kind: "freeplay" }],
      ["an empty pair", { pair: "" }],
      ["a pair over 64", { pair: "p".repeat(65) }],
      ["a start that isn't a datetime", { startsAt: "tonight" }],
      ["an empty pick", { pick: "" }],
    ],
    required: ["date", "pick", "odds", "stakeCents", "status"],
  },
  {
    name: "checks",
    schema: syncCheck,
    row: () => {
      const { notes: _notes, ...rest } = owned();
      return { ...rest, id: `step-${nextId}`, status: "done" };
    },
    accepts: [
      ["a skipped step", { status: "skipped" }],
      ["a digit first", { id: `1-step-${nextId}` }],
    ],
    rejects: [
      ["an unknown status", { status: "started" }],
      ["an uppercase key", { id: "Step" }],
      ["a key with a space", { id: "two words" }],
      ["a key over 64", { id: "a".repeat(65) }],
      ["a key starting with a dash", { id: "-step" }],
    ],
    required: ["id", "status"],
  },
  {
    name: "promos",
    schema: syncPromo,
    row: () => ({
      ...owned(),
      id: `book${nextId}`,
      offer: "Bet $5, get $150",
      offerKind: "bet_and_get",
      stage: "fund",
      depositedCents: 0,
      withdrawnCents: 0,
      bonusCount: 0,
      bonusCents: 0,
      nextExpiry: null,
    }),
    accepts: [
      ["a second-chance offer", { offerKind: "second_chance" }],
      [
        "bonuses with an expiry",
        {
          stage: "bonus",
          bonusCount: 3,
          bonusCents: 15_000,
          nextExpiry: "2026-12-24T05:00:00.000Z",
        },
      ],
      [
        "only the required fields",
        {
          offer: undefined,
          offerKind: undefined,
          depositedCents: undefined,
          withdrawnCents: undefined,
          bonusCount: undefined,
          bonusCents: undefined,
          nextExpiry: undefined,
        },
      ],
    ],
    rejects: [
      ["an unknown stage", { stage: "pending" }],
      ["an unknown offer kind", { offerKind: "boost" }],
      ["a negative deposit", { depositedCents: -1 }],
      ["a fractional withdrawal", { withdrawnCents: 1.5 }],
      ["an expiry that isn't a datetime", { nextExpiry: "friday" }],
      ["an uppercase book", { id: "FanDuel" }],
    ],
    required: ["id", "stage"],
  },
];

describe.each(tables)("/sync/$name", (table) => {
  const pull = async (since = 0) => {
    const response = await server.request(
      "GET",
      `/sync/${table.name}?since=${since}`,
    );
    expect(response.status).toBe(200);
    return response.json<{
      rows: Record<string, unknown>[];
      cursor: number;
    }>();
  };
  const push = (rows: unknown[]) =>
    server.request("POST", `/sync/${table.name}`, { json: { rows } });
  const without = (row: Record<string, unknown>, change: object) =>
    Object.fromEntries(
      Object.entries({ ...row, ...change }).filter(([, v]) => v !== undefined),
    );

  it("round-trips a row in the shared schema", async () => {
    const row = table.row();
    const pushed = await push([row]);
    expect(pushed.status).toBe(200);
    const { cursor } = pushed.json<{ cursor: number }>();
    const found = (await pull()).rows.find((r) => r.id === row.id);
    expect(table.schema.parse(found)).toEqual(
      table.schema.parse({ ...row, rev: cursor }),
    );
  });

  it("keeps the newer write and propagates a delete", async () => {
    const row = table.row();
    await push([{ ...row, updatedAt: LATER }]);
    await push([{ ...row, updatedAt: EARLIER, deletedAt: EARLIER }]);
    const kept = (await pull()).rows.find((r) => r.id === row.id);
    expect(kept?.deletedAt).toBeNull();

    const { cursor } = await pull();
    await push([
      { ...row, updatedAt: "2026-03-03T00:00:00.000Z", deletedAt: LATER },
    ]);
    const { rows } = await pull(cursor);
    expect(rows.map((r) => [r.id, r.deletedAt])).toEqual([[row.id, LATER]]);
  });

  it.each(table.accepts)("accepts %s", async (_name, change) => {
    const row = without(table.row(), change);
    expect(table.schema.safeParse(row).success).toBe(true);
    expect((await push([row])).status).toBe(200);
  });

  it.each(table.rejects)("rejects %s with its batch", async (_name, change) => {
    const bad = without(table.row(), change);
    expect(table.schema.safeParse(bad).success).toBe(false);
    const { cursor } = await pull();
    expect((await push([table.row(), bad])).status).toBe(400);
    expect((await pull()).cursor).toBe(cursor);
  });

  it.each(table.required)("requires %s", async (field) => {
    const row = table.row();
    delete row[field];
    expect((await push([row])).status).toBe(400);
  });
});
