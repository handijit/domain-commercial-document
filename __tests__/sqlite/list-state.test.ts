import { compareTr } from "@handijitcom/tr";
import { describe, expect, test } from "vitest";

import type {
  DocumentQuery,
  DocumentStatus,
  DocumentSummary,
} from "../../lib/index";
import { documentRecordService } from "../../lib/sqlite";
import type { RecordFilterValue } from "../../lib/sqlite/record-list";
import { multiply } from "../support/many-documents";
import { fillRandomly } from "../support/random-documents";
import { product, refusal, setup } from "../support/world";

// A list works the state out in SQL and reads its page's facts together; a document opened alone
// is worked out by `resolveState` from its own. Over random documents in every state, each
// filter, order and page of the list is held against the documents read one by one.

const STATUSES: readonly DocumentStatus[] = [
  "draft",
  "needs_fix",
  "pending_approval",
  "approved",
  "final",
  "closed",
  "cancelled",
  "rejected",
];
const SALES = ["sales_invoice", "sales_return"];
const AS_OF = "2026-12-02";

const filled = (seed: number, count: number) => {
  const world = setup();
  fillRandomly(world, seed, count);
  const { service } = world;
  const newest = service.list({ limit: Infinity }).rows;
  const alone = newest.map(({ id }): DocumentSummary => {
    const document = service.get(id);
    if (document === null) throw new Error("a listed document is there");
    const { lines, taxes, ...summary } = document;
    void lines;
    void taxes;
    return summary;
  });
  return { ...world, newest, alone };
};

const world = filled(7, 700);
const { service, alone } = world;

/** The page a query asks for, from the documents read one by one. */
const expected = (
  passes: (document: DocumentSummary) => boolean,
  { sort, offset = 0, limit = 200 }: DocumentQuery
) => {
  const sign = sort?.direction === "desc" ? -1 : 1;
  const rows = alone.filter(passes).sort((a, b) => {
    if (sort?.by === "status")
      return sign * (STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status));
    if (sort?.by !== "party") return 0;
    if (a.party === null || b.party === null)
      return Number(a.party === null) - Number(b.party === null);
    return sign * compareTr(a.party.name, b.party.name);
  });
  return { rows: rows.slice(offset, offset + limit), total: rows.length };
};

const ORDERS: readonly DocumentQuery["sort"][] = [
  undefined,
  { by: "party", direction: "asc" },
  { by: "party", direction: "desc" },
  { by: "status", direction: "asc" },
  { by: "status", direction: "desc" },
];
const PAGES = [
  { offset: 0, limit: 7 },
  { offset: 13, limit: 20 },
  { offset: 150, limit: 40 },
  { offset: 0, limit: Infinity },
  { offset: 5_000, limit: 5 },
];

const check = (
  query: DocumentQuery,
  passes: (document: DocumentSummary) => boolean
): void => {
  for (const sort of ORDERS)
    for (const page of PAGES) {
      const asked = { ...query, ...page, ...(sort && { sort }) };
      expect(service.list(asked)).toEqual(expected(passes, asked));
    }
};

const lacks = ({ eDocumentNumber, finalizedAt, status }: DocumentSummary) =>
  finalizedAt !== null && status !== "cancelled" && eDocumentNumber === null;

describe("the state of a list", () => {
  test("the file holds every state, outcome and way to be closed", () => {
    const seen = (of: (document: DocumentSummary) => unknown) =>
      new Set(alone.map(of));
    expect([...seen(({ status }) => status)].sort()).toEqual(
      STATUSES.filter((status) => status !== "approved").sort()
    );
    expect([...seen(({ outcome }) => outcome)].sort()).toEqual([
      "accepted",
      "converted",
      "lost",
      null,
      "rejected",
      "superseded",
    ]);
    expect([...seen(({ closedBy }) => closedBy)].sort()).toEqual([
      "delivered",
      "invoiced",
      "manual",
      null,
      "outcome",
      "paid",
    ]);
    expect(
      alone.some(({ openAmount, totals }) => {
        const open = openAmount ?? 0;
        return open > 0 && open < totals.payable;
      })
    ).toBe(true);
  });

  test("a row of the list is the document read alone", () => {
    expect(world.newest).toEqual(alone);
  });

  test.each(STATUSES)("filter: %s", (status) => {
    check({ status: [status] }, (document) => document.status === status);
  });

  test("filters: several states, with types, days, an account and words", () => {
    check({}, () => true);
    check({ status: ["cancelled", "draft"] }, ({ status }) =>
      ["cancelled", "draft"].includes(status)
    );
    check(
      {
        types: SALES,
        status: ["closed"],
        accountId: world.ali,
        dateFrom: "2026-11-05",
      },
      ({ accountId, date, status, type }) =>
        SALES.includes(type) &&
        status === "closed" &&
        accountId === world.ali &&
        date >= "2026-11-05"
    );
    check(
      { search: "cem", status: ["final"] },
      ({ party, status }) => status === "final" && party?.name === "Cem"
    );
  });

  test("a quote's outcome, and the days it is valid until", () => {
    const isQuote = ({ role }: DocumentSummary) => role === "quote";
    const quotes = { types: ["quote"] };
    for (const outcome of [
      "accepted",
      "rejected",
      "lost",
      "superseded",
      "converted",
    ] as const)
      check(
        { ...quotes, outcome: [outcome] },
        (document) => document.outcome === outcome
      );
    const isPast = ({ validUntil }: DocumentSummary) =>
      validUntil !== null && validUntil < AS_OF;
    check(
      { ...quotes, outcome: ["expired", "accepted"], asOf: AS_OF },
      (document) =>
        isQuote(document) &&
        (document.outcome === "accepted" ||
          (document.outcome === null && isPast(document)))
    );
    check(
      { ...quotes, outcome: ["waiting"], asOf: AS_OF },
      (document) =>
        isQuote(document) && document.outcome === null && !isPast(document)
    );
    // Without a day nothing is expired.
    check(
      { ...quotes, outcome: ["waiting"] },
      (document) => isQuote(document) && document.outcome === null
    );
    check(
      { validUntilFrom: "2026-12-01", validUntilTo: "2026-12-01" },
      ({ validUntil }) => validUntil === "2026-12-01"
    );
    check({ validUntilFrom: "2026-12-02" }, () => false);
  });

  test("a final document without an e-document's number", () => {
    check({ lacksEDocument: true }, lacks);
    check({ lacksEDocument: false }, (document) => !lacks(document));
    check(
      { lacksEDocument: true, rejectedNeedsEDocument: false },
      (document) => lacks(document) && document.status !== "rejected"
    );
    check(
      { lacksEDocument: false, rejectedNeedsEDocument: false },
      (document) => !lacks(document) || document.status === "rejected"
    );
  });

  test("an engine's filter answers the same as a row's test and as a question", () => {
    let made = 0;
    const row = (document: DocumentSummary) => {
      made += 1;
      return { lacks: lacks(document) };
    };
    const asked = documentRecordService(service, {
      types: SALES,
      row,
      filters: {
        "no-e-document": {
          query: (value: RecordFilterValue) => ({
            lacksEDocument: value === true,
          }),
        },
      },
    });
    const tested = documentRecordService(service, {
      types: SALES,
      row,
      filters: {
        "no-e-document": (each, value) =>
          (each as { lacks?: unknown }).lacks === value,
      },
    });
    for (const value of [true, false])
      for (const field of ["date", "party_name", "status", "lacks"]) {
        const query = {
          search: "",
          filters: { "no-e-document": value },
          sort: { field, direction: "desc" as const },
          offset: 3,
          limit: 10,
        };
        const rows = tested.list(query);
        expect(rows.rows).toHaveLength(10);
        made = 0;
        expect(asked.list(query)).toEqual(rows);
        // Only an order by the engine's own column needs every row.
        if (field !== "lacks") expect(made).toBe(10);
      }
  });

  test("without a ledger nothing is known to be paid", () => {
    const bare = world.make({ ledger: undefined });
    const { rows } = bare.list({ limit: Infinity });
    expect(rows.every(({ openAmount }) => openAmount === null)).toBe(true);
    for (const status of ["final", "closed"] as const)
      expect(bare.list({ status: [status], limit: Infinity }).rows).toEqual(
        rows.filter((row) => row.status === status)
      );
  });

  test("what is open of a long list is read together, and is the ledger's", () => {
    const many = filled(3, 120);
    multiply(many, 2_000);
    const { rows } = many.service.list({ limit: Infinity });
    const posted = rows.filter(({ movementId }) => movementId !== null);
    expect(posted.length).toBeGreaterThan(200);
    for (const { cancelledAt, movementId, openAmount, rejectedAt } of posted)
      expect(openAmount).toBe(
        cancelledAt !== null || rejectedAt !== null
          ? null
          : many.party.ledger.get(movementId as never)?.openAmount
      );
  });
});

describe("an invoice nobody paid", () => {
  const issued = () => {
    const world = setup();
    const draft = world.service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: world.ali,
      lines: [product("vida", 5)],
    });
    return {
      ...world,
      invoice: world.service.finalize(draft.id, draft.version),
    };
  };

  test("is not closed as paid because its debt was taken back", () => {
    const { invoice, party, service: own } = issued();
    party.ledger.reverse(invoice.movementId as never);
    expect(own.get(invoice.id)).toMatchObject({
      status: "final",
      openAmount: null,
    });
    expect(own.list({ status: ["closed"] }).total).toBe(0);
    expect(own.list({ status: ["final"] }).total).toBe(1);
  });

  test("says how much of it was given back, in a list too", () => {
    const { invoice, service: own } = issued();
    const states = () => [
      own.get(invoice.id)?.returnState,
      own.list({ types: ["sales_invoice"] }).rows[0]?.returnState,
    ];
    expect(states()).toEqual(["none", "none"]);
    const giveBack = (quantity: number) => {
      const draft = own.convert([invoice.id], "sales_return", {
        date: "2026-11-11",
        lines: [
          { line: invoice.lines[0]?.id as string, quantity: quantity as never },
        ],
      });
      return own.finalize(draft.id, draft.version);
    };
    expect(giveBack(20_000).returnState).toBeNull();
    expect(states()).toEqual(["partial", "partial"]);
    const rest = giveBack(30_000);
    expect(states()).toEqual(["full", "full"]);
    own.cancel(rest.id);
    expect(states()).toEqual(["partial", "partial"]);
  });
});

describe("more brought than was ordered", () => {
  test("is asked; the yes lets it in and closes the order", () => {
    const { service: own, supplier, ali } = setup();
    const order = (type: string, accountId: string) => {
      const draft = own.createDraft({
        type,
        date: "2026-11-10",
        accountId,
        lines: [product("vida", 5)],
      });
      return own.finalize(draft.id, draft.version);
    };
    const bought = order("purchase_order", supplier);
    const more = (from: typeof bought, accept?: string[]) =>
      own.convert([from.id], from.type.replace("order", "dispatch"), {
        date: "2026-11-11",
        lines: [
          { line: from.lines[0]?.id as string, quantity: 70_000 as never },
        ],
        ...(accept === undefined ? {} : { accept }),
      });
    const question = expect.objectContaining({
      message:
        "1. satırda siparişten kalan 5, siz 7 yazdınız. Fazlası da alınsın mı?",
      details: expect.objectContaining({
        reason: "MORE_THAN_ORDERED",
        accept: "over_quantity",
      }),
    });
    expect(() => more(bought)).toThrow(question);
    const receipt = more(bought, ["over_quantity"]);
    expect(() => own.finalize(receipt.id, receipt.version)).toThrow(question);
    own.finalize(receipt.id, receipt.version, { accept: ["over_quantity"] });
    expect(own.get(bought.id)).toMatchObject({
      status: "closed",
      closedBy: "delivered",
      progress: { delivered: 70_000 },
    });
    expect(own.remaining(bought.id, "purchase_dispatch")[0]?.remaining).toBe(0);
    // Goods that leave are never more than was agreed.
    expect(() => more(order("sales_order", ali), ["over_quantity"])).toThrow(
      refusal("QUANTITY_EXCEEDS_REMAINING")
    );
  });
});

describe("how far an order was carried on", () => {
  test("a part delivered, and none again once its receipt is cancelled", () => {
    const { service: own, supplier } = setup();
    const draft = own.createDraft({
      type: "purchase_order",
      date: "2026-11-10",
      accountId: supplier,
      lines: [product("vida", 5), product("boya", 3)],
    });
    const progress = () =>
      own.list({ types: ["purchase_order"] }).rows[0]?.progress;
    expect(progress()).toBeNull();
    const order = own.finalize(draft.id, draft.version);
    expect(progress()).toEqual({
      quantity: 80_000,
      delivered: 0,
      invoiced: 0,
      returned: 0,
      undelivered: 0,
    });
    const next = own.convert([order.id], "purchase_invoice", {
      date: "2026-11-11",
    });
    const part = own.updateDraft(next.id, next.version, {
      lines: [{ ...next.lines[0], quantity: 20_000 } as never],
    });
    const receipt = own.finalize(part.id, part.version);
    expect(progress()).toMatchObject({ delivered: 20_000, invoiced: 20_000 });
    expect(own.get(order.id)?.progress).toEqual(progress());
    own.cancel(receipt.id, { reason: "Yanlış", date: "2026-11-12" });
    expect(progress()).toMatchObject({ delivered: 0, invoiced: 0 });
  });
});
