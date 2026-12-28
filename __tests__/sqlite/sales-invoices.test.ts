import { renderDocument } from "@handijitcom/doc-template";
import { describe, expect, test } from "vitest";

import {
  commercialDocumentPrintData,
  commercialDocumentTemplates,
  SALES_INVOICE_TYPES,
} from "../../lib/index";
import type { DraftInput, LineInput } from "../../lib/index";
import { createSalesInvoices } from "../../lib/sqlite";
import type {
  SalesInvoiceCompany,
  SalesInvoiceContact,
  SalesInvoicesOptions,
} from "../../lib/sqlite";
import { FIRM, gibIssues, valuesOf, vkn } from "../support/parties";
import { p, pct, q } from "../support/units";
import { MISSING, refusal, setup } from "../support/world";

const COMPANY: SalesInvoiceCompany = {
  name: "Usta Oto",
  tax_number: vkn("123456789"),
  tax_office: "Kadıköy",
  district: "Kadıköy",
  city: "İstanbul",
  time_zone: "Europe/Istanbul",
};

const CONSUMER: SalesInvoiceContact = {
  name: "Ayşe Nur Yılmaz (örnek)",
  taxNumber: "",
  district: "Çankaya",
  city: "Ankara",
  eInvoiceStatus: "unknown",
};

const REGISTERED: SalesInvoiceContact = {
  name: "Anadolu Lojistik Anonim Şirketi",
  taxNumber: FIRM.party?.taxNumber as string,
  district: "Altındağ",
  city: "Ankara",
  eInvoiceStatus: "einvoice",
};

const LABOUR: LineInput = {
  description: "İşçilik",
  quantity: q(4),
  unitCode: "C62",
  unitPrice: p(100),
  vatRate: pct(20),
};

const ORDER = { type: "workorder.order", id: "w1" };

/**
 * A file whose sales invoices have no series yet, its debt posted elsewhere, and the sales
 * invoices over it; the customer's card and the company may be changed.
 */
const open = (options: Partial<SalesInvoicesOptions> = {}, ensure = true) => {
  const world = setup();
  for (const documentType of SALES_INVOICE_TYPES)
    for (const series of world.service.series.list({ documentType }))
      world.service.series.remove(series.id, series.version);
  const documents = world.make({
    unpostedTypes: [...SALES_INVOICE_TYPES, "proforma"],
  });
  const cards = {
    contact: CONSUMER as SalesInvoiceContact | null,
    company: COMPANY as SalesInvoiceCompany | null,
  };
  const invoices = createSalesInvoices(documents, {
    contactOf: () => cards.contact,
    company: () => cards.company,
    eInvoice: true,
    ...options,
  });
  if (ensure) invoices.ensureSeries();
  const draft = (more: Partial<DraftInput> = {}) =>
    documents.createDraft({
      type: "sales_invoice",
      date: "2026-12-18",
      accountId: world.ali,
      origin: ORDER,
      lines: [LABOUR],
      ...more,
    });
  const issue = (more: Partial<DraftInput> = {}) => {
    const made = draft(more);
    return invoices.issue(made.id, made.version);
  };
  const giveBack = (id: string, line?: string, quantity = 1) => {
    const back = invoices.returnDraft(id, {
      date: "2026-12-19",
      ...(line === undefined
        ? {}
        : { lines: [{ line, quantity: q(quantity) }], note: "Kısmi" }),
    });
    return invoices.issue(back.id, back.version);
  };
  return { world, documents, invoices, cards, draft, issue, giveBack };
};

describe("an invoice whose debt the host posts", () => {
  test.each([true, false])("with e-invoices: %s", (eInvoice) => {
    const { service, ali } = setup();
    const invoices = createSalesInvoices(service, {
      contactOf: () => CONSUMER,
      company: () => COMPANY,
      eInvoice,
    });
    const issue = (options?: { readonly postsDebt: boolean }) => {
      const { id, version } = service.createDraft({
        type: "sales_invoice",
        date: "2026-12-18",
        accountId: ali,
        lines: [LABOUR],
      });
      return invoices.issue(id, version, options).movementId;
    };
    expect(issue()).not.toBeNull();
    expect(issue({ postsDebt: false })).toBeNull();
  });
});

describe("ensureSeries", () => {
  test("opens the invoices' default series and the e-Fatura one, once", () => {
    const { documents, invoices } = open();
    invoices.ensureSeries();
    expect(
      documents.series
        .list({ documentType: "sales_invoice" })
        .map((each) => [
          each.prefix,
          each.name,
          each.eDocumentType,
          each.isDefault,
        ])
    ).toEqual([
      ["EFT", "e-Fatura", "efatura", false],
      ["SFT", "Satış faturası", null, true],
    ]);
  });

  test("with the program's prefixes and names; without e-invoices one series", () => {
    const named = open({
      series: { eArchive: "OTL", eInvoice: "OTE" },
      texts: { series: { eInvoice: "Otel e-Fatura" } },
    });
    expect(
      named.documents.series
        .list({ documentType: "sales_invoice" })
        .map((each) => [each.prefix, each.name])
    ).toEqual([
      ["OTE", "Otel e-Fatura"],
      ["OTL", "Satış faturası"],
    ]);
    const plain = open({ eInvoice: false });
    expect(
      plain.documents.series.list({ documentType: "sales_invoice" })
    ).toHaveLength(1);
  });

  test("leaves a prefix another series has to the user", () => {
    const { documents, invoices, issue } = open({}, false);
    documents.series.create({
      prefix: "EFT",
      name: "Teklifler",
      documentType: "quote",
    });
    invoices.ensureSeries();
    expect(
      documents.series
        .list({ documentType: "sales_invoice" })
        .map((each) => each.prefix)
    ).toEqual(["SFT"]);
    expect(issue().number).toBe("SFT2026000000001");
  });
});

describe("issue", () => {
  test("an ordinary customer's e-Arşiv invoice, a registered user's e-Fatura", () => {
    const { cards, issue } = open();
    expect(issue()).toMatchObject({
      number: "SFT2026000000001",
      scenario: "EARSIVFATURA",
    });
    cards.contact = REGISTERED;
    expect(issue()).toMatchObject({
      number: "EFT2026000000001",
      scenario: "TEMELFATURA",
    });
    expect(issue({ scenario: "TICARIFATURA" }).scenario).toBe("TICARIFATURA");
  });

  test("a series marked default among the customer's kind, else the first one", () => {
    const { documents, cards, issue } = open();
    documents.series.create({
      prefix: "AAA",
      name: "Şube",
      documentType: "sales_invoice",
    });
    expect(issue().number).toBe("SFT2026000000001");
    documents.series.create({
      prefix: "EFA",
      name: "e-Fatura 2",
      documentType: "sales_invoice",
      eDocumentType: "efatura",
    });
    cards.contact = REGISTERED;
    expect(issue().number).toBe("EFA2026000000001");
  });

  test("without a series of the customer's kind: the draft's own, else the default", () => {
    const { documents, cards, invoices, draft, issue, giveBack } = open();
    const [eFatura] = documents.series.list({ documentType: "sales_invoice" });
    documents.series.update(eFatura?.id as string, 1, { isActive: false });
    cards.contact = REGISTERED;
    const sale = issue();
    expect(sale.number).toBe("SFT2026000000001");
    expect(giveBack(sale.id).number).toBe("SFT2026000000002");
    const own = documents.series.create({
      prefix: "OZL",
      name: "Özel",
      documentType: "sales_invoice",
    });
    const made = draft({ seriesId: own.id });
    expect(invoices.issue(made.id, made.version).number).toBe(
      "OZL2026000000001"
    );
  });

  // VUK Genel Tebliği Sıra No: 509 IV.2.4.3: from 1/1/2027 every taxpayer's invoice is an
  // e-Arşiv one whatever its total. The package never had a limit, so both sides of the day agree.
  test("the smallest invoice is an e-Arşiv one on both sides of 1/1/2027", () => {
    const { documents, invoices, draft, issue } = open();
    const small = { lines: [{ ...LABOUR, quantity: q(1), unitPrice: p(1) }] };
    const last = issue({ ...small, date: "2026-12-31" });
    expect(last).toMatchObject({
      number: "SFT2026000000001",
      scenario: "EARSIVFATURA",
    });
    expect(issue({ ...small, date: "2027-01-01" })).toMatchObject({
      number: "SFT2027000000001",
      scenario: "EARSIVFATURA",
    });
    // A draft moved over the new year is numbered by the day it carries when it is issued.
    const moved = draft({ ...small, date: "2026-12-31" });
    const { version } = documents.updateDraft(moved.id, moved.version, {
      date: "2027-01-02",
    });
    const issued = invoices.issue(moved.id, version);
    expect(issued.number).toBe("SFT2027000000002");
    for (const { id } of [last, issued])
      expect(invoices.check(id).kind).toBe("earsiv");
  });

  test("a file without any series is told to open one", () => {
    for (const eInvoice of [true, false]) {
      const { issue } = open({ eInvoice }, false);
      expect(() => issue()).toThrow(refusal("SERIES_REQUIRED"));
    }
  });

  test("a draft's check says what the cards are missing, never that it is a draft", () => {
    const { invoices, cards, draft } = open();
    const { id, version } = draft({ lines: [{ ...LABOUR, unitCode: null }] });
    const codes = () => invoices.check(id).issues.map(({ code }) => code);
    expect(invoices.check(id)).toMatchObject({ kind: "earsiv", number: null });
    expect(codes()).toEqual([]);
    cards.company = null;
    cards.contact = { name: "Ayşe" };
    const before = codes();
    expect(before).toEqual([
      "SUPPLIER_TAX_NUMBER",
      "SUPPLIER_NAME",
      "SUPPLIER_TAX_OFFICE",
      "SUPPLIER_ADDRESS",
      "BUYER_PERSON",
      "BUYER_ADDRESS",
    ]);
    // Once issued the same are missing, and what is wrong with the lines.
    invoices.issue(id, version);
    expect(codes()).toEqual([...before, "LINE_UNIT"]);
  });

  test("only a sales invoice or its return", () => {
    const { documents, invoices } = open();
    const quote = documents.createDraft({
      type: "quote",
      date: "2026-12-18",
      lines: [LABOUR],
    });
    expect(() => invoices.issue(quote.id, quote.version)).toThrow(
      refusal("NOT_SALES_INVOICE")
    );
    expect(() => invoices.check(MISSING)).toThrow(refusal("NOT_FOUND"));
  });
});

describe("a return", () => {
  test("is numbered in its invoice's series, and names it in the file", () => {
    const { invoices, cards, issue, giveBack } = open();
    const sale = issue();
    const back = giveBack(sale.id);
    expect(back).toMatchObject({
      type: "sales_return",
      number: "SFT2026000000002",
      scenario: "EARSIVFATURA",
    });
    expect(invoices.check(back.id).issues).toEqual([]);
    const file = invoices.file(back.id);
    expect(file.invoiceType).toBe("IADE");
    expect(gibIssues(file)).toEqual([]);
    expect(file.xml).toContain("<cbc:ID>SFT2026000000001</cbc:ID>");
    // A registered user's: from EFT, naming the e-document recorded for the invoice.
    cards.contact = REGISTERED;
    const eFatura = issue({ scenario: "TICARIFATURA" });
    invoices.recordEDocument(eFatura.id, {
      number: "GIB2026000000042",
      uuid: null,
    });
    const eBack = giveBack(eFatura.id);
    expect(eBack).toMatchObject({
      number: "EFT2026000000002",
      scenario: "TEMELFATURA",
    });
    expect(gibIssues(invoices.file(eBack.id))).toEqual([]);
    expect(invoices.file(eBack.id).xml).toContain(
      "<cbc:ID>GIB2026000000042</cbc:ID>"
    );
  });

  test("written by hand names the invoice linked to it", () => {
    const { documents, invoices, draft, issue } = open();
    const sale = issue();
    const quote = documents.createDraft({
      type: "quote",
      date: "2026-12-18",
      lines: [LABOUR],
    });
    const offer = documents.finalize(quote.id, quote.version);
    const made = draft({ type: "sales_return" });
    const back = invoices.issue(made.id, made.version);
    expect(invoices.check(back.id).issues.map((each) => each.code)).toEqual([
      "RETURNED_REQUIRED",
    ]);
    documents.addReference(sale.id, back.id);
    documents.addReference(offer.id, back.id);
    documents.addReference(back.id, offer.id);
    expect(invoices.check(back.id).issues).toEqual([]);
  });

  test("a series of another type stays refused", () => {
    const { documents, invoices, draft, issue } = open();
    const sale = issue();
    const back = invoices.returnDraft(sale.id, { date: "2026-12-19" });
    const quotes = documents.series.list({ documentType: "quote" })[0];
    expect(() =>
      documents.finalize(back.id, back.version, { seriesId: quotes?.id })
    ).toThrow(refusal("SERIES_TYPE_MISMATCH"));
    const made = draft();
    const returns = documents.series.create({
      prefix: "IAD",
      name: "İade",
      documentType: "sales_return",
    });
    expect(() =>
      documents.finalize(made.id, made.version, { seriesId: returns.id })
    ).toThrow(refusal("SERIES_TYPE_MISMATCH"));
  });

  test("takes the lines asked for, at most what is left", () => {
    const { invoices, issue, giveBack } = open();
    const sale = issue({
      lines: [LABOUR, { ...LABOUR, description: "Parça" }],
    });
    const [first, second] = sale.lines.map((line) => line.id);
    expect(invoices.returnState(sale.id)).toBe("none");
    const part = giveBack(sale.id, first, 3);
    expect(part.lines.map((line) => [line.description, line.quantity])).toEqual(
      [["İşçilik", q(3)]]
    );
    expect(part.note).toBe("Kısmi");
    expect(invoices.returnState(sale.id)).toBe("partial");
    const ask = (line: string, quantity: number) => () =>
      invoices.returnDraft(sale.id, {
        date: "2026-12-19",
        lines: [{ line, quantity: q(quantity) }],
      });
    expect(ask(first as string, 2)).toThrow(
      "1. satırın miktarı kaynak satırda kalan miktarı aşıyor (kalan 1)."
    );
    expect(ask(MISSING, 1)).toThrow(refusal("LINE_NOT_FOUND"));
    expect(ask(second as string, 0)).toThrow(refusal("NOTHING_REMAINING"));
    giveBack(sale.id);
    expect(invoices.returnState(sale.id)).toBe("full");
    expect(() => invoices.returnDraft(sale.id, { date: "2026-12-20" })).toThrow(
      "Bu faturanın iadesi zaten kesilmiş."
    );
  });

  test("kept off the ledger with its invoice; alone on it, it would credit again", () => {
    const { world, issue, giveBack } = open();
    const debt = world.balanceOf(world.ali);
    const back = giveBack(issue().id);
    expect(back.movementId).toBeNull();
    expect(world.balanceOf(world.ali)).toBe(debt);
    // The setting to avoid: the invoice kept off, its return not.
    const half = world.make({ unpostedTypes: ["sales_invoice", "proforma"] });
    const sale = issue();
    const series = half.series.list({ documentType: "sales_invoice" });
    const draft = half.convert([sale.id], "sales_return", {
      date: "2026-12-19",
    });
    half.finalize(draft.id, draft.version, {
      seriesId: series.find((each) => each.prefix === "SFT")?.id,
    });
    expect(world.balanceOf(world.ali)).toBe(debt - sale.totals.payable);
    // Bookkeeping: both post, and the account is even again.
    const books = world.make();
    const made = books.createDraft({
      type: "sales_invoice",
      date: "2026-12-18",
      accountId: world.ali,
      lines: [LABOUR],
    });
    const before = world.balanceOf(world.ali);
    const posted = books.finalize(made.id, made.version);
    const given = books.convert([posted.id], "sales_return", {
      date: "2026-12-19",
    });
    books.finalize(given.id, given.version, { seriesId: posted.seriesId });
    expect(world.balanceOf(world.ali)).toBe(before);
  });
});

describe("the e-invoice", () => {
  test("check, file, portal and the recorded e-document", () => {
    const { invoices, issue } = open();
    const sale = issue();
    expect(invoices.check(sale.id)).toEqual({
      kind: "earsiv",
      issues: [],
      number: sale.number,
      uuid: sale.id.toUpperCase(),
      eDocumentNumber: null,
      eDocumentUuid: null,
    });
    const file = invoices.file(sale.id);
    expect(gibIssues(file)).toEqual([]);
    // The name in one box, its note left out.
    expect(valuesOf(file.xml, "cbc:FirstName")).toEqual(["Ayşe Nur"]);
    expect(valuesOf(file.xml, "cbc:FamilyName")).toEqual(["Yılmaz"]);
    expect(invoices.portal(sale.id).issues).toEqual([]);
    invoices.recordEDocument(sale.id, {
      number: "GIB2026000000001",
      uuid: null,
    });
    expect(invoices.check(sale.id).eDocumentNumber).toBe("GIB2026000000001");
  });

  test("the card's own first and last name before the split one", () => {
    const { invoices, cards, issue } = open();
    cards.contact = { ...CONSUMER, firstName: "Ayşe", lastName: "Nur Yılmaz" };
    expect(valuesOf(invoices.file(issue().id).xml, "cbc:FamilyName")).toEqual([
      "Nur Yılmaz",
    ]);
  });

  test("what is missing is said by the program's screens, or in its own words", () => {
    const { invoices, cards, issue } = open({
      texts: { eInvoice: { BUYER_ADDRESS: "Veli kartında adresi yazın." } },
    });
    cards.company = null;
    cards.contact = { name: "Ayşe", eInvoiceStatus: "einvoice" };
    const sale = issue();
    const { kind, issues } = invoices.check(sale.id);
    expect(kind).toBe("efatura");
    expect(issues.map((each) => each.message)).toEqual([
      "Ayarlar › Firma'da vergi numarasını (10 haneli VKN ya da 11 haneli T.C. kimlik no) yazın.",
      "Ayarlar › Firma'da firma adını ya da unvanını yazın.",
      "Ayarlar › Firma'da vergi dairesini yazın.",
      "Ayarlar › Firma'da adresin ilçesini ve ilini yazın.",
      "Müşteri kartında vergi numarasını (10 haneli VKN ya da 11 haneli T.C. kimlik no) düzeltin; e-Fatura mükellefinde zorunludur.",
      "Veli kartında adresi yazın.",
    ]);
    expect(() => invoices.file(sale.id)).toThrow(refusal("E_INVOICE_INVALID"));
  });

  test("a customer without a card is the document's party", () => {
    const { invoices, cards, issue } = open();
    cards.contact = null;
    const sale = issue({
      party: { name: "Ali Veli", district: "Çankaya", city: "Ankara" },
    });
    expect(invoices.check(sale.id)).toMatchObject({
      kind: "earsiv",
      issues: [],
    });
  });

  test("a draft without a customer says what the customer is missing", () => {
    const { invoices, draft } = open();
    const made = draft({ accountId: null, party: null });
    expect(invoices.check(made.id).issues.map((each) => each.code)).toEqual([
      "BUYER_NAME",
      "BUYER_PERSON",
      "BUYER_ADDRESS",
    ]);
  });

  test("a program without e-invoices numbers its invoices and returns, and nothing more", () => {
    const { documents, invoices, draft, issue, giveBack } = open({
      eInvoice: false,
    });
    const sale = issue();
    expect(sale).toMatchObject({ number: "SFT2026000000001", scenario: null });
    expect(giveBack(sale.id).number).toBe("SFT2026000000002");
    const own = documents.series.create({
      prefix: "OZL",
      name: "Özel",
      documentType: "sales_invoice",
    });
    const made = draft({ seriesId: own.id });
    expect(invoices.issue(made.id, made.version).number).toBe(
      "OZL2026000000001"
    );
    for (const run of [
      () => invoices.check(sale.id),
      () => invoices.file(sale.id),
      () => invoices.portal(sale.id),
      () => invoices.recordEDocument(sale.id, { number: null, uuid: null }),
    ])
      expect(run).toThrow(refusal("E_INVOICE_OFF"));
  });
});

describe("liveInvoices", () => {
  test("a record may be invoiced again once its invoice is cancelled or given back whole", () => {
    const { world, documents, invoices, draft, issue, giveBack } = open();
    const live = (accountId?: string) =>
      invoices
        .liveInvoices({
          origin: ORDER,
          ...(accountId === undefined ? {} : { accountId }),
        })
        .map((each) => each.id);
    expect(live()).toEqual([]);
    const made = draft();
    expect(live()).toEqual([made.id]);
    documents.removeDraft(made.id, made.version);
    const first = issue();
    expect(live(world.ali)).toEqual([first.id]);
    expect(live(world.supplier)).toEqual([]);
    documents.cancel(first.id, { reason: "Hatalı", date: "2026-12-18" });
    expect(live()).toEqual([]);
    expect(invoices.returnState(first.id)).toBe("none");
    const second = issue();
    giveBack(second.id, second.lines[0]?.id, 1);
    expect(live()).toEqual([second.id]);
    const back = giveBack(second.id);
    expect(live()).toEqual([]);
    expect(invoices.returnState(back.id)).toBe("none");
    // The return taken back: the invoice stands again.
    documents.cancel(back.id, { reason: "Vazgeçildi", date: "2026-12-19" });
    expect(live()).toEqual([second.id]);
  });

  test("a rejected invoice does not stand; a batch invoice stands by the record's own lines", () => {
    const { documents, invoices, issue, giveBack } = open();
    const live = (id: string) =>
      invoices.liveInvoices({ origin: { ...ORDER, id } }).length;
    const batch = issue({
      origin: null,
      lines: [
        { ...LABOUR, origin: ORDER },
        { ...LABOUR, origin: { ...ORDER, id: "w2" } },
        LABOUR,
      ],
    });
    giveBack(batch.id, batch.lines[0]?.id, 4);
    expect([live("w1"), live("w2")]).toEqual([0, 1]);
    const other = issue({ origin: { ...ORDER, id: "w3" } });
    documents.reject(other.id, { reason: "Ret", date: "2026-12-19" });
    expect(live("w3")).toBe(0);
    expect(invoices.returnState(other.id)).toBe("none");
  });
});

describe("the printed invoice's place above the footer", () => {
  const LINE = `{{#if account}}<p>Toplam borcunuz {{account.total}}</p>{{/if}}`;

  test("beforeFooter is what replacing the footer in the source gave; the other layouts stay", () => {
    const plain = commercialDocumentTemplates();
    const given = commercialDocumentTemplates(undefined, {
      beforeFooter: LINE,
    });
    expect(given.invoice.key).toBe("commercialdocument.invoice");
    expect(given.invoice.source).toBe(
      plain.invoice.source.replace("{{> footer}}", `${LINE}\n{{> footer}}`)
    );
    expect({ ...given, invoice: null }).toEqual({ ...plain, invoice: null });
  });

  test("reads what the host adds to the print data", () => {
    const { issue } = open();
    const { source } = commercialDocumentTemplates(undefined, {
      beforeFooter: LINE,
    }).invoice;
    const print = commercialDocumentPrintData(issue(), {
      company: { name: "Usta Oto" },
    });
    const page = (data: Record<string, unknown>) =>
      renderDocument(source, data, { title: "Fatura", stylesheet: "" }).html;
    expect(page({ ...print, account: { total: "480,00" } })).toContain(
      "Toplam borcunuz 480,00"
    );
    expect(page({ ...print, account: null })).not.toContain("Toplam borcunuz");
  });
});
