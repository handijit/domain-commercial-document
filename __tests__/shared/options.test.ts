import { describe, expect, test } from "vitest";

import {
  BUILT_IN_DOCUMENT_TYPES,
  calculateCommercialDocument,
  compareRevisions,
  effectiveOption,
  remainingOf,
  resolveState,
  validateDocument,
} from "../../lib/index";
import type {
  CalculationInput,
  DocumentTypeDefinition,
  LineInput,
  StateFacts,
} from "../../lib/index";
import { p, pct, q, tl } from "../support/units";

// The wave 1 engines' requests on the pure side: a quote's options and the lines outside an
// offer's price (service and work order E5), the states of a draft given back to its preparer
// and of a document its receiver rejected (bookkeeping §3.3), a dispatch line not delivered.

const type = (id: string): DocumentTypeDefinition =>
  BUILT_IN_DOCUMENT_TYPES.find(
    (each) => each.id === id
  ) as DocumentTypeDefinition;

const line = (
  description: string,
  quantity: number,
  price: number,
  extra: Partial<LineInput> = {}
): LineInput => ({
  description,
  quantity: q(quantity),
  unitPrice: p(price),
  vatRate: pct(20),
  ...extra,
});

/** A PVC quote: shared fitting, two glazing options, a renovation listed outside the price. */
const quote = (extra: Partial<CalculationInput> = {}): CalculationInput => ({
  date: "2026-11-12",
  options: [
    { key: "A", name: "Isıcam" },
    { key: "B", name: "Konfor", discussed: true },
  ],
  lines: [
    line("Montaj", 1, 1000),
    line("Isıcam pencere", 2, 500, { option: "A" }),
    line("Konfor pencere", 2, 750, { option: "B" }),
    line("Tadilat", 1, 300, { inclusion: "excluded" }),
  ],
  ...extra,
});

describe("a quote's options", () => {
  test("the totals are the first option's when none is selected; each option is priced with the shared lines", () => {
    const result = calculateCommercialDocument(quote());
    expect(result.totals.subtotal).toBe(tl(2000));
    expect(result.totals.vatTotal).toBe(tl(400));
    expect(result.totals.grandTotal).toBe(tl(2400));
    expect(
      result.options.map((each) => [each.key, each.totals.grandTotal])
    ).toEqual([
      ["A", tl(2400)],
      ["B", tl(3000)],
    ]);
    expect(result.options[1]?.baseTotals?.grandTotal).toBe(tl(3000));
    expect(result.result.lines.map((each) => each.total)).toEqual([
      tl(1200),
      tl(1200),
      tl(1800),
      0,
    ]);
    expect(result.result.lines.map((each) => each.index)).toEqual([0, 1, 2, 3]);
    expect(result.result.taxes).toHaveLength(1);
  });

  test("the selected option's totals; another option's line has its own option's document discount share", () => {
    const result = calculateCommercialDocument(
      quote({ selectedOption: "B", documentDiscount: { amount: tl(100) } })
    );
    // B: 1.000 + 1.500 = 2.500 TL, 100 TL off by base: 40 and 60.
    expect(result.totals.subtotal).toBe(tl(2400));
    expect(result.result.lines[0]?.allocatedDiscount).toBe(tl(40));
    expect(result.result.lines[2]?.allocatedDiscount).toBe(tl(60));
    // A: 1.000 + 1.000 TL, 50 and 50.
    expect(result.result.lines[1]?.allocatedDiscount).toBe(tl(50));
    expect(result.options[0]?.totals.subtotal).toBe(tl(1900));
  });

  test("an unknown selection is the first option; a document without options has none", () => {
    expect(effectiveOption(quote().options, "Z")).toBe("A");
    expect(effectiveOption(quote().options, "B")).toBe("B");
    expect(effectiveOption(null, "A")).toBeNull();
    expect(effectiveOption(undefined, undefined)).toBeNull();
    expect(
      calculateCommercialDocument(quote({ selectedOption: "Z" })).totals
        .grandTotal
    ).toBe(tl(2400));
    expect(
      calculateCommercialDocument({
        date: "2026-11-12",
        lines: [line("Vida", 1, 10)],
      }).options
    ).toEqual([]);
  });

  test("an issue is reported once, at the line's place; a document's issue once, from the selected option", () => {
    const result = calculateCommercialDocument(
      quote({
        currency: "EUR",
        lines: [
          line("Montaj", 1, 1000, { vatRate: pct(0) }),
          line("Isıcam pencere", 2, 500, { option: "A" }),
          line("Konfor pencere", 2, 750, { option: "B", vatRate: pct(0) }),
        ],
      })
    );
    expect(
      result.result.issues.map((issue) => [issue.code, issue.line])
    ).toEqual([
      ["EXEMPTION_REQUIRED", 0],
      ["RATE_REQUIRED", null],
      ["EXEMPTION_REQUIRED", 2],
    ]);
    const issues = validateDocument(
      quote({
        lines: [
          line("Konfor pencere", 1, 10, { option: "B", vatRate: pct(0) }),
        ],
      }),
      type("quote")
    );
    // A quote is no tax document: an exemption does not stop it.
    expect(issues).toEqual([]);
  });

  test("lines outside the price without options: no amount, out of the totals", () => {
    const result = calculateCommercialDocument({
      date: "2026-11-12",
      lines: [
        line("Pencere", 1, 1000),
        line("Söküm", 1, 250, { inclusion: "excluded", vatRate: pct(10) }),
      ],
    });
    expect(result.totals.grandTotal).toBe(tl(1200));
    expect(result.result.lines[1]).toMatchObject({
      index: 1,
      gross: 0,
      vatRate: pct(10),
      total: 0,
      payable: 0,
    });
    expect(result.options).toEqual([]);
    const bare = calculateCommercialDocument({
      date: "2026-11-12",
      lines: [{ description: "Söküm", quantity: q(1), inclusion: "excluded" }],
    });
    expect(bare.result.lines[0]?.vatRate).toBe(0);
    expect(bare.totals.grandTotal).toBe(0);
  });

  test("a line naming an option the document does not have has no amount", () => {
    const result = calculateCommercialDocument({
      date: "2026-11-12",
      lines: [
        line("Pencere", 1, 1000),
        line("Kepenk", 1, 400, { option: "X" }),
      ],
    });
    expect(result.totals.grandTotal).toBe(tl(1200));
    expect(result.result.lines[1]?.total).toBe(0);
  });
});

describe("the states and the chain of wave 1", () => {
  const facts = (extra: Partial<StateFacts>): StateFacts => ({
    storedStatus: "final",
    role: "invoice",
    cancelled: false,
    manual: null,
    decision: null,
    superseded: false,
    converted: false,
    delivered: false,
    invoiced: false,
    openAmount: null,
    ...extra,
  });

  test("a draft given back to its preparer needs fixing; one approved does not show it", () => {
    expect(
      resolveState(facts({ storedStatus: "draft", needsFix: true })).status
    ).toBe("needs_fix");
    expect(resolveState(facts({ storedStatus: "draft" })).status).toBe("draft");
    expect(
      resolveState(facts({ storedStatus: "approved", needsFix: true })).status
    ).toBe("approved");
  });

  test("a document its receiver rejected; cancelled comes first; a quote's rejection is its outcome", () => {
    expect(resolveState(facts({ rejected: true }))).toEqual({
      status: "rejected",
      outcome: null,
      closedBy: null,
    });
    expect(
      resolveState(facts({ rejected: true, cancelled: true })).status
    ).toBe("cancelled");
    expect(
      resolveState(
        facts({ role: "quote", rejected: true, decision: "rejected" })
      )
    ).toEqual({ status: "closed", outcome: "rejected", closedBy: "outcome" });
  });

  test("a quote lost ends it; one still considered stays open", () => {
    expect(resolveState(facts({ role: "quote", decision: "lost" }))).toEqual({
      status: "closed",
      outcome: "lost",
      closedBy: "outcome",
    });
    expect(
      resolveState(facts({ role: "quote", decision: "considering" })).status
    ).toBe("final");
    expect(
      resolveState(
        facts({ role: "quote", decision: "considering", converted: true })
      ).outcome
    ).toBe("converted");
  });

  test("what the receiver did not take of a dispatch line is not left to invoice", () => {
    const progress = {
      lineId: "l",
      quantity: q(10),
      delivered: q(0),
      invoiced: q(4),
      returned: q(0),
    };
    expect(remainingOf(progress, "invoice", "dispatch")).toBe(q(6));
    expect(
      remainingOf({ ...progress, undelivered: q(3) }, "invoice", "dispatch")
    ).toBe(q(3));
    expect(
      remainingOf({ ...progress, undelivered: q(6) }, "invoice", "dispatch")
    ).toBe(0);
  });

  test("a revision's option lines are matched within their option", () => {
    const shape = (option: string | null, total: number) => ({
      item: null,
      description: "Pencere",
      quantity: q(1),
      unitPrice: p(total),
      lineTotal: tl(total),
      option,
    });
    const comparison = compareRevisions(
      { lines: [shape("A", 100), shape(null, 50)], grandTotal: tl(150) },
      { lines: [shape("B", 100), shape(null, 50)], grandTotal: tl(150) }
    );
    expect(comparison.lines.map((each) => [each.key, each.change])).toEqual([
      ["B|text:pencere", "added"],
      ["A|text:pencere", "removed"],
    ]);
  });
});
