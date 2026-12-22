import { renderDocument } from "@handijitcom/doc-template";
import { describe, expect, test } from "vitest";

import {
  breakdownRows,
  COMMERCIAL_DOCUMENT_TEXTS as TEXTS,
  calculateCommercialDocument,
  commercialDocumentPrintData,
  commercialDocumentTemplates,
  layoutOf,
} from "../../lib/index";
import type {
  BreakdownRow,
  CommercialDocument,
  DraftInput,
  LineInput,
} from "../../lib/index";
import { documentTotals } from "../../lib/react";
import { documentRecordService } from "../../lib/sqlite";
import { generator } from "../support/random";
import type { Rng } from "../support/random";
import { p, pct, q, tl } from "../support/units";
import { setup } from "../support/world";

// Every list of a document's amounts adds up to its total, whatever is on the document: discounts
// on lines and below them, prices with VAT and without, ÖTV, accommodation and other taxes,
// withheld VAT, stopaj, a special base, a quote's options, a foreign currency.

const TYPES = [
  "sales_invoice",
  "purchase_invoice",
  "sales_return",
  "quote",
] as const;

const one = <T>(rng: Rng, items: readonly T[]): T =>
  items[rng.int(0, items.length - 1)] as T;

const lineOf = (rng: Rng, options: readonly string[]): LineInput => {
  const has = (share: number): boolean => rng.next() < share;
  const quantity = rng.int(1, 40) / 4;
  const price = rng.int(200, 90_000) / 100;
  const base: LineInput = {
    description: "Kalem",
    quantity: q(quantity),
    unitCode: "C62",
    unitPrice: p(price),
    vatRate: pct(one(rng, [1, 10, 20])),
    ...(has(0.4) ? { discountRates: [pct(rng.int(1, 30))] } : {}),
    ...(has(0.2) ? { discountAmount: tl(rng.int(1, 20) / 100) } : {}),
    ...(options.length > 0 && has(0.6) ? { option: one(rng, options) } : {}),
    ...(options.length > 0 && has(0.1) ? { inclusion: "excluded" } : {}),
  };
  if (has(0.1))
    return {
      ...base,
      discountRates: [],
      discountAmount: tl(0),
      exemptionCode: "805",
      specialVatBase: tl(Math.floor(quantity * price * 60) / 100),
    };
  if (has(0.1)) return { ...base, vatRate: pct(0), exemptionCode: "301" };
  return {
    ...base,
    ...(has(0.3)
      ? { otv: { kind: "percent", rate: pct(rng.int(1, 25)), code: "0074" } }
      : {}),
    otherTaxes: [
      ...(has(0.4)
        ? [{ kind: "percent", rate: pct(2), code: "0059" } as const]
        : []),
      ...(has(0.2)
        ? [
            {
              kind: "fixed",
              perUnit: p(rng.int(1, 90) / 100),
              code: one(rng, ["4080", "8004", "kendi_vergim"]),
              inVatBase: has(0.5),
            } as const,
          ]
        : []),
    ],
    ...(has(0.3) ? { withholding: { code: "616" } } : {}),
    ...(has(0.2)
      ? { stopajRate: pct(20), stopajCode: one(rng, ["0003", "0011"]) }
      : {}),
  };
};

/** The rows above each total add up to it, and the last is what is paid. */
const checkRows = (
  rows: readonly BreakdownRow[],
  document: Pick<CommercialDocument, "totals">
): void => {
  let sum = 0;
  for (const { amount, kind } of rows)
    if (kind === "total") expect(amount).toBe(sum);
    else sum += amount;
  expect(rows.at(-1)).toMatchObject({
    kind: "total",
    amount: document.totals.payable,
  });
  expect(sum).toBe(document.totals.payable);
};

/** "1.234,56 TL" as kuruş. */
const readAmount = (text: string): number =>
  Number(text.replace(/[^\d,-]/g, "").replace(",", ""));

const scenario = (seed: number): void => {
  const rng = generator(seed);
  const { service, ali, supplier } = setup();
  const type = one(rng, TYPES);
  const options =
    type === "quote" && rng.next() < 0.6
      ? ["A", "B"].map((key) => ({ key, name: `Seçenek ${key}` }))
      : [];
  const input: DraftInput = {
    type,
    date: "2026-11-10",
    accountId: type === "purchase_invoice" ? supplier : ali,
    pricesIncludeVat: rng.next() < 0.5,
    vatRounding: one(rng, ["line", "rateTotal"] as const),
    documentDiscount: one(rng, [
      null,
      { rate: pct(rng.int(1, 15)) },
      { amount: tl(rng.int(1, 100) / 100) },
    ]),
    ...(options.length > 0 ? { options } : {}),
    lines: Array.from({ length: rng.int(1, 5) }, () =>
      lineOf(
        rng,
        options.map(({ key }) => key)
      )
    ),
  };
  const calculation = calculateCommercialDocument(input);
  const listed = documentTotals(input, calculation, TEXTS);
  expect(readAmount(String(listed.at(-1)?.value))).toBe(
    calculation.totals.payable
  );
  const draft = service.createDraft(input);
  checkRows(breakdownRows(draft), draft);
  const record = documentRecordService(service, { types: [type] });
  const rowsOf = () => [
    record.get(draft.id),
    record.list({
      search: "",
      filters: {},
      sort: { field: "date", direction: "asc" },
      offset: 0,
      limit: 5,
    }).rows[0],
  ];
  const checkRow = (document: CommercialDocument): void => {
    for (const row of rowsOf()) {
      const { other_taxes: taxes = [], ...is } = row ?? fail();
      const others = taxes.reduce((sum, { amount }) => sum + amount, 0);
      expect(is.other_tax_total).toBe(others);
      expect(is.other_tax_text === null).toBe(taxes.length === 0);
      expect(is.subtotal + is.vat_total + others - is.withholding_total).toBe(
        document.totals.payable
      );
    }
  };
  checkRow(draft);
  const final = service.finalize(draft.id, draft.version);
  checkRow(final);
  const print = commercialDocumentPrintData(final, { company: { name: "X" } });
  checkRows(print.breakdown, final);
  const { html } = renderDocument(
    commercialDocumentTemplates()[layoutOf(final.role)].source,
    print,
    { title: "Belge", stylesheet: "" }
  );
  const block = html.slice(html.indexOf('class="hd-totals"'));
  const printed = [...block.matchAll(/<tr><td>[^<]*<\/td><td>([^<]*)</g)];
  expect(printed.map(([, amount]) => readAmount(amount as string))).toEqual(
    print.breakdown.map(({ amount }) => amount)
  );
};

const fail = (): never => {
  throw new Error("the record has no row");
};

describe("a document's listed amounts", () => {
  test.each(Array.from({ length: 12 }, (_, n) => n))(
    "add up on every surface, seeds %i × 25",
    (block) => {
      for (let n = 0; n < 25; n += 1) scenario(block * 1000 + n);
    }
  );
});
