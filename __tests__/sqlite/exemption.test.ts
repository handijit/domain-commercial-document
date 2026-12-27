// A sale without VAT is invoiced once the company says why (GİB's code): on its card, on the draft,
// or once as the invoice is issued, for every line that does not say it.
import { describe, expect, test } from "vitest";

import {
  EXEMPTION_FIELD,
  EXEMPTION_OPTIONS,
  SALES_INVOICE_TYPES,
  untaxedLines,
} from "../../lib/index";
import type { CommercialDocument, LineInput } from "../../lib/index";
import { createSalesInvoices, documentRecordService } from "../../lib/sqlite";
import { p, pct, q } from "../support/units";
import { refusal, setup } from "../support/world";

const [FIRST, SECOND] = EXEMPTION_OPTIONS.map(({ value }) => value) as [
  string,
  string,
];
const line = (
  description: string,
  rate: number,
  exemptionCode: string | null = null
): LineInput => ({
  description,
  quantity: q(1),
  unitCode: "C62",
  unitPrice: p(100),
  vatRate: pct(rate),
  exemptionCode,
});

const open = () => {
  const { service, ali } = setup();
  const invoices = createSalesInvoices(service, {
    contactOf: () => null,
    company: () => null,
    eInvoice: false,
  });
  invoices.ensureSeries();
  return {
    service,
    invoices,
    draft: (...lines: LineInput[]) =>
      service.createDraft({
        type: "sales_invoice",
        date: "2026-12-18",
        accountId: ali,
        lines,
      }),
    quote: (...lines: LineInput[]) =>
      service.createDraft({
        type: "quote",
        date: "2026-12-18",
        accountId: ali,
        lines,
      }),
  };
};
const codes = ({ lines }: CommercialDocument) =>
  lines.map(({ exemptionCode }) => exemptionCode);
const caught = (run: () => unknown): unknown => {
  try {
    return run();
  } catch (error) {
    return error;
  }
};

test("the list is GİB's exemptions of VAT, and suggests none", () => {
  expect(EXEMPTION_OPTIONS.length).toBeGreaterThan(50);
  const values = EXEMPTION_OPTIONS.map(({ value }) => value);
  expect(values).toContain("351");
  expect(values).not.toContain("801");
  expect(values).toEqual(values.toSorted());
  expect(EXEMPTION_FIELD).not.toHaveProperty("default");
});

test("lines not kept yet, and those on a base of their own, are told apart", () => {
  expect(untaxedLines([])).toEqual({
    count: 0,
    unsaid: 0,
    code: null,
    lines: [],
  });
  expect(
    untaxedLines([
      {},
      { vatRate: pct(0), exemptionCode: FIRST },
      { vatRate: pct(20) },
      { vatRate: pct(0), exemptionCode: "801", specialVatBase: 5 as never },
    ])
  ).toEqual({
    count: 2,
    unsaid: 1,
    code: null,
    lines: [
      { id: null, description: "", code: null },
      { id: null, description: "", code: FIRST },
    ],
  });
});

describe("issuing", () => {
  test("a code asked once goes on every line without one, and on no other", () => {
    const { draft, invoices } = open();
    const { id, version } = draft(
      line("Muayene", 0),
      line("Rapor", 20),
      line("Kontrol", 0),
      line("Seans", 0, SECOND)
    );
    const issued = invoices.issue(id, version, { exemption: FIRST });
    expect(issued.number).not.toBeNull();
    expect(codes(issued)).toEqual([FIRST, null, FIRST, SECOND]);
    expect(
      issued.taxes.flatMap(({ exemptionCode }) => exemptionCode ?? []).sort()
    ).toEqual([FIRST, SECOND].sort());
  });

  test("is refused by its field while a line does not say it, and writes nothing", () => {
    const { draft, invoices, service } = open();
    const { id, version } = draft(line("Muayene", 0), line("Kontrol", 0));
    expect(
      caught(() => invoices.issue(id, version, { exemption: null }))
    ).toMatchObject({
      code: "INVALID",
      details: { reason: "EXEMPTION_MISSING" },
      fields: [
        {
          field: "exemption",
          message:
            "Bu belgede 2 satır KDV'siz ve nedeni yazılmamış: “KDV istisna kodu”nu seçin.",
        },
      ],
    });
    // A code that is no exemption of VAT; and an old version, whose lines stay as they were.
    expect(() => invoices.issue(id, version, { exemption: "801" })).toThrow(
      refusal("EXEMPTION_INVALID") as Error
    );
    expect(() => invoices.issue(id, version + 9, { exemption: FIRST })).toThrow(
      refusal("VERSION_CONFLICT") as Error
    );
    expect(service.get(id)).toMatchObject({ status: "draft", version });
    expect(codes(service.get(id) as CommercialDocument)).toEqual([null, null]);
  });

  test("a host that does not ask is refused as before", () => {
    const { draft, invoices } = open();
    const { id, version } = draft(line("Muayene", 0));
    expect(caught(() => invoices.issue(id, version))).toMatchObject({
      details: { reason: "DOCUMENT_INVALID" },
      fields: [],
    });
  });

  test("asks nothing of an invoice whose lines say it, nor of a quote", () => {
    const { draft, invoices, quote, service } = open();
    const paper = draft(line("Muayene", 0, FIRST), line("Rapor", 20));
    expect(
      codes(invoices.issue(paper.id, paper.version, { exemption: null }))
    ).toEqual([FIRST, null]);
    const offer = quote(line("Muayene", 0));
    expect(
      service.finalize(offer.id, offer.version, { exemption: null }).number
    ).not.toBeNull();
  });

  test("several together are asked once", () => {
    const { draft, invoices } = open();
    const papers = [
      draft(line("Muayene", 0)),
      draft(line("Rapor", 20)),
      draft(line("Seans", 0, SECOND), line("Kontrol", 0)),
    ];
    expect(invoices.untaxed(papers.map(({ id }) => id))).toMatchObject({
      count: 3,
      unsaid: 2,
      code: null,
    });
    expect(
      papers.map(({ id, version }) =>
        codes(invoices.issue(id, version, { exemption: FIRST }))
      )
    ).toEqual([[FIRST], [null], [SECOND, FIRST]]);
  });
});

describe("the draft's own code", () => {
  test("goes on the lines without one, then on all, or on those chosen", () => {
    const { draft, invoices } = open();
    const paper = draft(
      line("Muayene", 0),
      line("Rapor", 20),
      line("Seans", 0, SECOND)
    );
    const said = invoices.exempt(paper.id, paper.version, FIRST);
    expect(codes(said)).toEqual([FIRST, null, SECOND]);
    expect(said.version).toBeGreaterThan(paper.version);
    const all = invoices.exempt(said.id, said.version, SECOND);
    expect(codes(all)).toEqual([SECOND, null, SECOND]);
    const [first, taxed] = all.lines.map(({ id }) => id) as [string, string];
    const one = invoices.exempt(all.id, all.version, FIRST, [first]);
    expect(codes(one)).toEqual([FIRST, null, SECOND]);
    expect(() => invoices.exempt(one.id, one.version, FIRST, [taxed])).toThrow(
      refusal("LINE_NOT_FOUND") as Error
    );
    expect(() => invoices.exempt(one.id, paper.version, SECOND)).toThrow(
      refusal("VERSION_CONFLICT") as Error
    );
    const issued = invoices.issue(one.id, one.version, { exemption: null });
    expect(() => invoices.exempt(issued.id, issued.version, FIRST)).toThrow(
      refusal("NOT_DRAFT") as Error
    );
  });

  test("keeps the links of a draft made from another document", () => {
    const { invoices, quote, service } = open();
    const offer = quote(line("Muayene", 0));
    service.finalize(offer.id, offer.version);
    const made = service.convert([offer.id], SALES_INVOICE_TYPES[0], {
      date: "2026-12-18",
    });
    const said = invoices.exempt(made.id, made.version, FIRST);
    expect(said.lines[0]?.sourceLineId).toBe(made.lines[0]?.sourceLineId);
    expect(said.lines[0]?.sourceLineId).not.toBeNull();
    const back = invoices.issue(said.id, said.version);
    expect(
      codes(invoices.returnDraft(back.id, { date: "2026-12-19" }))
    ).toEqual([FIRST]);
  });

  test("the open record says what waits; a list does not", () => {
    const { draft, service } = open();
    const { id } = draft(line("Muayene", 0));
    const record = documentRecordService(service, {
      types: [...SALES_INVOICE_TYPES],
    });
    expect(record.get(id)?.untaxed).toMatchObject({ count: 1, unsaid: 1 });
    const { rows } = record.list({
      search: "",
      filters: {},
      sort: { field: "date", direction: "asc" },
      offset: 0,
      limit: 10,
    });
    expect(rows[0]).not.toHaveProperty("untaxed");
  });
});
