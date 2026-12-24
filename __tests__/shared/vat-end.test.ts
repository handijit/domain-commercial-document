import { describe, expect, test } from "vitest";

import {
  calculateCommercialDocument,
  cardlessVat,
  hasCard,
  liveVatCorrections,
  takesSupplierVat,
  vatChoiceOf,
  vatRatesOn,
  withCardlessRate,
  withExemption,
  withVatAmount,
  withVatRate,
  withWithholding,
  withSupplierVat,
} from "../../lib/index";
import type { CalculationInput, LineInput } from "../../lib/index";
import { p, pct, q, tl } from "../support/units";

const card = (id: string, extra: Partial<LineInput> = {}): LineInput => ({
  item: { type: "product.item", id },
  quantity: q(1),
  unitPrice: p(100),
  vatRate: pct(20),
  ...extra,
});
const free = (extra: Partial<LineInput> = {}): LineInput => ({
  description: "Nakliye",
  quantity: q(1),
  unitPrice: p(100),
  vatRate: pct(20),
  ...extra,
});
const draft = (
  lines: LineInput[],
  extra: Partial<CalculationInput> = {}
): CalculationInput => ({ date: "2026-12-24", lines, ...extra });
const ratesOf = ({ lines }: CalculationInput) =>
  lines.map(({ vatRate }) => vatRate);

/** Every amount of a result that has to add up, checked against its own lines. */
const expectConsistent = (input: CalculationInput) => {
  const { result } = calculateCommercialDocument(input);
  const total = (pick: (line: (typeof result.lines)[number]) => number) =>
    result.lines.reduce((all, line) => all + pick(line), 0);
  expect(result.base).toBe(total((line) => line.base));
  expect(result.vatTotal).toBe(total((line) => line.vat));
  expect(result.grandTotal).toBe(total((line) => line.total));
  expect(result.payable).toBe(total((line) => line.payable));
  const vat = result.taxes.filter(({ type }) => type === "kdv");
  expect(vat.reduce((all, { amount }) => all + amount, 0)).toBe(
    result.vatTotal
  );
  return result;
};

describe("the supplier's own VAT", () => {
  test("of what a supplier wrote only", () => {
    expect(takesSupplierVat({ direction: "purchase", role: "invoice" })).toBe(
      true
    );
    expect(takesSupplierVat({ direction: "purchase", role: "return" })).toBe(
      false
    );
    expect(takesSupplierVat({ direction: "sales", role: "invoice" })).toBe(
      false
    );
  });

  test("prices without VAT: the bases stay, the total moves with the VAT", () => {
    const lines = [card("a"), card("b", { unitPrice: p(300) })];
    const next = withVatAmount(draft(lines), pct(20), tl(80.02));
    expect(next.vatCorrections).toEqual([
      { rate: pct(20), difference: 2, base: tl(400) },
    ]);
    const result = expectConsistent(next);
    expect(result).toMatchObject({
      base: tl(400),
      vatTotal: tl(80.02),
      grandTotal: tl(480.02),
      payable: tl(480.02),
    });
    // On the line with the most VAT.
    expect(result.lines.map(({ vat }) => vat)).toEqual([tl(20), tl(60.02)]);
  });

  test("prices with VAT: the total stays as the supplier wrote it, the base moves", () => {
    const next = withVatAmount(
      draft([card("a", { unitPrice: p(120) })], { pricesIncludeVat: true }),
      pct(20),
      tl(19.99)
    );
    expect(expectConsistent(next)).toMatchObject({
      base: tl(100.01),
      vatTotal: tl(19.99),
      grandTotal: tl(120),
    });
  });

  test("withholding, stopaj and the lira totals follow", () => {
    const withheld = withWithholding(draft([free()]), "616");
    const result = expectConsistent(withVatAmount(withheld, pct(20), tl(20.1)));
    expect(result.withholdingTotal).toBe(tl(10.05));
    expect(result.payable).toBe(tl(110.05));
    expect(result.taxes.find(({ type }) => type === "tevkifat")).toMatchObject({
      base: tl(20.1),
      amount: tl(10.05),
    });
    const abroad = expectConsistent(
      withVatAmount(
        draft([free({ stopajRate: pct(10) })], {
          currency: "USD",
          rate: 40_000_000 as never,
        }),
        pct(20),
        tl(20.01)
      )
    );
    expect(abroad.inBase).toMatchObject({
      base: tl(4000),
      vatTotal: tl(800.4),
      grandTotal: tl(4800.4),
      stopajTotal: tl(400),
      payable: tl(4400.4),
    });
  });

  test("less than there is stops at none, over the lines in turn; the same amount is no correction", () => {
    const start = draft([card("a"), card("b")]);
    const none = withVatAmount(start, pct(20), tl(0));
    expect(expectConsistent(none).vatTotal).toBe(0);
    expect(withVatAmount(none, pct(20), tl(40)).vatCorrections).toEqual([]);
    // A rate no line has, and one that is 0 %, change nothing.
    expect(withVatAmount(start, pct(1), tl(5)).vatCorrections).toEqual([]);
    const idle = {
      ...start,
      vatCorrections: [{ rate: pct(1), difference: tl(1), base: tl(0) }],
    };
    expect(expectConsistent(idle).vatTotal).toBe(tl(40));
    // More VAT than the price has in it takes no base below zero.
    const inside = draft([card("a", { unitPrice: p(1.2) })], {
      pricesIncludeVat: true,
      vatCorrections: [{ rate: pct(20), difference: tl(5), base: tl(1) }],
    });
    expect(expectConsistent(inside)).toMatchObject({
      base: 0,
      vatTotal: tl(1.2),
    });
  });

  test("a rate's row alone: another rate and a special base stay", () => {
    const start = draft([
      card("a"),
      card("b", { vatRate: pct(10) }),
      card("c", { specialVatBase: tl(50), exemptionCode: "805" }),
    ]);
    const before = calculateCommercialDocument(start).result;
    const after = expectConsistent(withVatAmount(start, pct(20), tl(20.03)));
    expect(after.lines[0]?.vat).toBe(tl(20.03));
    expect(after.lines.slice(1)).toEqual(before.lines.slice(1));
  });
});

describe("the VAT chosen for the lines together", () => {
  test("a day's rates, the general one first", () => {
    expect(vatRatesOn("2026-12-24")).toEqual([pct(20), pct(10), pct(1), 0]);
    // Before VAT there was none.
    expect(vatRatesOn("1980-01-01")).toEqual([0]);
  });

  test("what the lines say alike", () => {
    const read = (line: LineInput) => line.vatRate;
    expect(vatChoiceOf([], read)).toEqual({ value: null, isMixed: false });
    expect(vatChoiceOf([free(), free()], read)).toEqual({
      value: pct(20),
      isMixed: false,
    });
    expect(vatChoiceOf([free(), free({ vatRate: pct(1) })], read)).toEqual({
      value: null,
      isMixed: true,
    });
    expect([hasCard(card("a")), hasCard(free())]).toEqual([true, false]);
  });

  test("a rate at another takes its lines and drops the corrections of both", () => {
    const start = draft(
      [
        card("a"),
        card("b", { vatRate: pct(10) }),
        card("c", { vatRate: pct(1) }),
      ],
      {
        vatCorrections: [
          { rate: pct(20), difference: tl(0.01), base: tl(100) },
          { rate: pct(1), difference: tl(0.01), base: tl(100) },
        ],
      }
    );
    const next = withVatRate(start, pct(20), pct(10));
    expect(ratesOf(next)).toEqual([pct(10), pct(10), pct(1)]);
    expect(next.vatCorrections).toEqual([
      { rate: pct(1), difference: 1, base: tl(100) },
    ]);
  });

  test("one rate for the lines without a card, whatever a program calls a card", () => {
    const start = draft([card("a"), free(), free({ vatRate: pct(1) })]);
    expect(ratesOf(withCardlessRate(start, pct(10)))).toEqual([
      pct(20),
      pct(10),
      pct(10),
    ]);
    expect(
      ratesOf(withCardlessRate(start, pct(10), { isCarded: () => false }))
    ).toEqual([pct(10), pct(10), pct(10)]);
  });

  test("a line added without a card has what the others without one have", () => {
    expect(cardlessVat([], pct(20))).toEqual({
      vatRate: pct(20),
      exemptionCode: null,
      withholding: null,
    });
    expect(
      cardlessVat(
        [
          card("a", { vatRate: pct(1) }),
          free({ withholding: { code: "616" } }),
        ],
        pct(10)
      )
    ).toEqual({
      vatRate: pct(20),
      exemptionCode: null,
      withholding: { code: "616" },
    });
    expect(
      cardlessVat([free({ vatRate: pct(0), exemptionCode: "301" })], pct(20))
    ).toEqual({ vatRate: 0, exemptionCode: "301", withholding: null });
    expect(
      cardlessVat([free(), free({ vatRate: pct(1) })], pct(10)).vatRate
    ).toBe(pct(10));
  });

  test("exempt as a whole and back: a card's own rate, the default without one", () => {
    const start = draft([
      card("a", { vatRate: pct(10), withholding: { code: "616" } }),
      free(),
      card("c", { specialVatBase: tl(50), exemptionCode: "805" }),
    ]);
    const cardlessRate = pct(20);
    const exempt = withExemption(start, "301", { cardlessRate });
    expect(exempt.lines.slice(0, 2)).toEqual([
      expect.objectContaining({
        vatRate: 0,
        exemptionCode: "301",
        withholding: null,
      }),
      expect.objectContaining({ vatRate: 0, exemptionCode: "301" }),
    ]);
    expect(exempt.lines[2]).toBe(start.lines[2]);
    const back = withExemption(exempt, null, {
      cardlessRate,
      rateOf: () => pct(10),
    });
    expect(ratesOf(back)).toEqual([pct(10), pct(20), pct(20)]);
    expect(back.lines[0]?.exemptionCode).toBeNull();
    // A card whose rate nobody knows stays at 0 %.
    expect(ratesOf(withExemption(exempt, null, { cardlessRate }))).toEqual([
      0,
      pct(20),
      pct(20),
    ]);
  });

  test("the withholding on the lines that have VAT", () => {
    const start = draft([
      free(),
      free({ vatRate: pct(0) }),
      { quantity: q(1) },
    ]);
    const withheld = withWithholding(start, "616");
    expect(withheld.lines.map((line) => line.withholding ?? null)).toEqual([
      { code: "616" },
      null,
      null,
    ]);
    expect(withWithholding(withheld, null).lines[0]?.withholding).toBeNull();
  });

  test("a withholding and an exemption on some of the lines only", () => {
    const start = draft([free(), free(), card("a", { vatRate: pct(10) })]);
    const first = (_line: LineInput, index: number) => index === 0;
    const withheld = withWithholding(start, "616", first);
    expect(withheld.lines.map((line) => line.withholding ?? null)).toEqual([
      { code: "616" },
      null,
      null,
    ]);
    // 5/10 of the VAT of 100 TL, not of the document's.
    expect(expectConsistent(withheld).withholdingTotal).toBe(tl(10));
    const exempt = withExemption(start, "301", {
      cardlessRate: pct(20),
      isChosen: first,
    });
    expect(ratesOf(exempt)).toEqual([0, pct(20), pct(10)]);
    expect(expectConsistent(exempt).vatTotal).toBe(tl(30));
    expect(
      ratesOf(
        withExemption(exempt, null, { cardlessRate: pct(20), isChosen: first })
      )
    ).toEqual([pct(20), pct(20), pct(10)]);
  });
});

describe("a supplier's VAT that is far off", () => {
  const goods = (price: number, extra: Partial<LineInput> = {}) =>
    free({ unitPrice: p(price), ...extra });

  test("one of two goods of 1.000 TL is at 10 %: 300 TL is right to the kuruş", () => {
    const start = draft([goods(1000), goods(1000)]);
    const asked = withSupplierVat(start, pct(20), tl(300));
    expect(asked.calculated).toBe(tl(400));
    const { calculated, draft: next } = withSupplierVat(
      start,
      pct(20),
      tl(300),
      { rate: pct(10), isChosen: (_line, index) => index === 1 }
    );
    expect(calculated).toBe(tl(300));
    expect(next.vatCorrections).toEqual([]);
    expect(ratesOf(next)).toEqual([pct(20), pct(10)]);
    expect(expectConsistent(next)).toMatchObject({
      vatTotal: tl(300),
      grandTotal: tl(2300),
    });
  });

  test("what is left of the difference stays the supplier's, beside the lines that keep the rate", () => {
    const start = draft([
      goods(1000),
      goods(1000),
      goods(50, { vatRate: pct(10) }),
    ]);
    const isSecond = (_line: LineInput, index: number) => index === 1;
    const some = withSupplierVat(start, pct(20), tl(300.02), {
      rate: pct(10),
      isChosen: isSecond,
    });
    expect(some.draft.vatCorrections).toEqual([
      { rate: pct(20), difference: 2, base: tl(1000) },
    ]);
    expect(expectConsistent(some.draft).vatTotal).toBe(tl(305.02));
    // All of them at the other rate: the difference is that rate's.
    const all = withSupplierVat(start, pct(20), tl(200.03), {
      rate: pct(10),
      isChosen: () => true,
    });
    expect(all.draft.vatCorrections).toEqual([
      { rate: pct(10), difference: 3, base: tl(2050) },
    ]);
    // Nor of a rate no line has.
    expect(withSupplierVat(start, pct(1), tl(5)).draft.vatCorrections).toEqual(
      []
    );
    // Without VAT there is nothing to be off by.
    const none = withSupplierVat(start, pct(20), tl(0), {
      rate: pct(0),
      isChosen: () => true,
    });
    expect(none.draft.vatCorrections).toEqual([]);
    expect(expectConsistent(none.draft).vatTotal).toBe(tl(5));
  });

  test("said of the lines as they were: 180 for 1.000 TL is no 280 once 500 TL is added", () => {
    const said = withVatAmount(draft([goods(1000)]), pct(20), tl(180));
    expect(expectConsistent(said).vatTotal).toBe(tl(180));
    expect(liveVatCorrections(said)).toEqual(said.vatCorrections);
    const added = { ...said, lines: [...said.lines, goods(500)] };
    expect(expectConsistent(added).vatTotal).toBe(tl(300));
    expect(liveVatCorrections(added)).toEqual([]);
    // A line of another rate changes nothing of it.
    const beside = {
      ...said,
      lines: [...said.lines, goods(500, { vatRate: pct(10) })],
    };
    expect(expectConsistent(beside).vatTotal).toBe(tl(230));
    expect(liveVatCorrections(draft([goods(1)]))).toEqual([]);
  });
});
