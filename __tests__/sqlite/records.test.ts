import { defineRecord, serviceRecordOps } from "@handijitcom/engine-kit";
import type { RecordService } from "@handijitcom/engine-kit";
import { describe, expect, expectTypeOf, test, vi } from "vitest";

import {
  COMMERCIAL_DOCUMENT_TEXTS,
  commercialDocumentPrintData,
  documentFields,
  documentRecordLines,
  isCommercialDocumentError,
  mergeCommercialDocumentTexts,
  seriesFields,
} from "../../lib/index";
import type { CommercialDocument, DraftInput } from "../../lib/index";
import {
  createSalesInvoices,
  documentRecordService,
  seriesRecordService,
} from "../../lib/sqlite";
import type {
  DocumentRecordOptions,
  DocumentRecordService,
  RecordListQuery,
  RecordRow,
  SeriesRecordService,
} from "../../lib/sqlite";
import { p, pct, q } from "../support/units";
import { MISSING, refusal, setup } from "../support/world";

const TYPES = ["sales_invoice", "sales_return"];
const { errors } = COMMERCIAL_DOCUMENT_TEXTS;

const ask = (query: Partial<RecordListQuery> = {}): RecordListQuery => ({
  search: "",
  filters: {},
  sort: { field: "number", direction: "asc" },
  offset: 0,
  limit: 50,
  ...query,
});

/** The refusal's fields and their sentences. */
const issuesOf = (work: () => unknown): Record<string, string> => {
  try {
    work();
  } catch (error) {
    if (isCommercialDocumentError(error))
      return Object.fromEntries(
        error.fields.map(({ field, message }) => [field, message])
      );
    throw error;
  }
  throw new Error("expected a refusal");
};

const list = {
  columns: [{ field: "date" }],
  defaultSort: { field: "date", direction: "desc" },
} as const;

const INVOICE = defineRecord({
  id: "invoice",
  module: "billing",
  class: "main",
  channel: "billing.invoice",
  terms: { one: "invoice", many: "invoice.plural" },
  fields: documentFields(),
  title: "number",
  list,
  import: false,
  export: false,
  print: false,
  permissions: { read: "billing.read", write: "billing.write" },
});

const SERIES = defineRecord({
  id: "series",
  module: "billing",
  class: "main",
  channel: "billing.series",
  terms: { one: "series", many: "series.plural" },
  fields: seriesFields({
    types: ["sales_invoice", { value: "own_type", label: "Kendi belgem" }],
  }),
  title: "name",
  list: {
    columns: [{ field: "prefix" }],
    defaultSort: { field: "prefix", direction: "asc" },
  },
  import: false,
  export: false,
  print: false,
  permissions: { read: "billing.read", write: "billing.write" },
});

const open = (options: Partial<DocumentRecordOptions> = {}) => {
  const world = setup();
  const { service } = world;
  const record = documentRecordService(service, { types: TYPES, ...options });
  const draft = (price: number, more: Partial<DraftInput> = {}) =>
    service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId: world.ali,
      lines: [
        {
          description: "İşçilik",
          quantity: q(1),
          unitCode: "C62",
          unitPrice: p(price),
          vatRate: pct(20),
        },
      ],
      ...more,
    });
  const issue = (price: number, more: Partial<DraftInput> = {}) => {
    const made = draft(price, more);
    return service.finalize(made.id, made.version);
  };
  const ids = (query?: Partial<RecordListQuery>) =>
    record.list(ask(query)).rows.map(({ id }) => id);
  return { ...world, record, draft, issue, ids };
};

describe("the fields", () => {
  test("in the program's words, with the types and the account's record it gives", () => {
    const texts = mergeCommercialDocumentTexts({
      fields: { party_name: "Hasta" },
    });
    const fields = documentFields({
      account: "patient",
      types: ["sales_invoice", "own_type"],
      texts,
    });
    expect(fields.party_name.label).toBe("Hasta");
    expect(fields.account.record).toBe("patient");
    expect(fields.document_type.options).toEqual([
      { value: "sales_invoice", label: texts.types["sales_invoice"] },
      { value: "own_type", label: "own_type" },
    ]);
    expect(seriesFields({ types: [] }).document_type.default).toBe("");
  });
});

describe("the documents as a record", () => {
  test("fits engine-kit's record service, whose channels read and write it", () => {
    expectTypeOf<DocumentRecordService>().toExtend<RecordService>();
    expectTypeOf<SeriesRecordService>().toExtend<RecordService>();
    const { data, service, record, draft } = open();
    const made = draft(100, { note: "ilk", dueDate: "2026-12-10" });
    const ops = serviceRecordOps(INVOICE, record, {
      track: (_label, work) => data.transaction(work),
    });
    const call = (action: string, input: unknown): unknown =>
      ops[`billing.invoice:${action}`]?.(input);
    expect(call("list", {})).toMatchObject({
      rows: [{ id: made.id, payable: 12_000 }],
      total: 1,
    });
    // The form shows the note only: the due day stays.
    expect(
      call("save", { id: made.id, version: made.version, note: "ikinci" })
    ).toMatchObject({ ok: true });
    const saved = service.get(made.id);
    expect(saved).toMatchObject({ note: "ikinci", dueDate: "2026-12-10" });
    expect(call("save", { note: "yeni" })).toMatchObject({ ok: false });
    expect(
      call("remove", { id: made.id, version: saved?.version })
    ).toMatchObject({ ok: true });
    expect(service.get(made.id)).toBeNull();
  });

  test("a save writes only what it gives; a final or a new one is refused", () => {
    const { record, draft, issue } = open();
    const made = draft(100, { note: "kalır", dueDate: "2026-12-10" });
    const row = record.get(made.id) as RecordRow;
    const id = record.save(
      { id: row.id, version: row.version, values: { due_date: null } },
      row
    );
    expect(record.get(id)).toMatchObject({
      note: "kalır",
      due_date: null,
      date: "2026-11-10",
    });
    expect(() =>
      record.save({ id: null, version: null, values: {} }, null)
    ).toThrow(refusal("RECORD_NOT_CREATED"));
    const final = record.get(issue(10).id) as RecordRow;
    expect(() =>
      record.save(
        { id: final.id, version: final.version, values: { note: "x" } },
        final
      )
    ).toThrow(refusal("NOT_DRAFT"));
  });

  test("a refusal names the record's own field", () => {
    const { record, draft } = open();
    const row = record.get(draft(100).id) as RecordRow;
    const save = (values: Record<string, unknown>) => () =>
      record.save({ id: row.id, version: row.version, values }, row);
    expect(Object.keys(issuesOf(save({ due_date: "10.12.2026" })))).toEqual([
      "due_date",
    ]);
  });

  test("a removed draft comes back; another type's document is not there", () => {
    const { service, record, draft } = open({
      types: ["sales_invoice"],
      detail: ({ lines }) => ({ line_count: lines.length }),
    });
    const made = draft(100);
    record.remove(made);
    expect(record.get(made.id)).toBeNull();
    expect(
      record.restore({ id: made.id, version: made.version + 1 })
    ).toMatchObject({ id: made.id, line_count: 1 });
    const other = service.createDraft({
      type: "quote",
      date: "2026-11-10",
      lines: [],
    });
    expect(record.get(other.id)).toBeNull();
    expect(record.get(MISSING)).toBeNull();
    expect(() => documentRecordService(service, { types: [] })).toThrow(
      TypeError
    );
  });

  test("the list keeps the order asked, by its own columns and the engine's", () => {
    const { ids, draft, issue, supplier } = open({
      row: ({ totals }) => ({ rank: totals.payable === 6_000 ? null : -1 }),
    });
    const cheap = issue(50, { accountId: supplier, date: "2026-11-12" });
    const dear = issue(200);
    const open_ = draft(100, { date: "2026-11-11" });
    const by = (field: string, direction: "asc" | "desc" = "asc") =>
      ids({ sort: { field, direction } });
    expect(by("payable")).toEqual([cheap.id, open_.id, dear.id]);
    expect(by("payable", "desc")).toEqual([dear.id, open_.id, cheap.id]);
    expect(by("date")).toEqual([dear.id, open_.id, cheap.id]);
    expect(by("party_name")).toHaveLength(3);
    expect(by("party_name").indexOf(cheap.id)).not.toBe(1);
    expect(by("status")[0]).toBe(open_.id);
    expect(by("status", "desc").at(-1)).toBe(open_.id);
    // A column of the engine's own: ordered from the rows, an empty one last either way.
    expect(by("rank").at(-1)).toBe(cheap.id);
    expect(by("rank", "desc").at(-1)).toBe(cheap.id);
    expect(ids({ sort: { field: "payable", direction: "asc" }, limit: 1 })) //
      .toEqual([cheap.id]);
    expect(
      ids({ sort: { field: "rank", direction: "asc" }, offset: 2, limit: 1 })
    ).toEqual([cheap.id]);
  });

  test("a search finds by the engine's own column too, beside the package's words", () => {
    const plates = new Map<string, string>();
    const search = vi.fn((text: string) =>
      [...plates].flatMap(([id, plate]) => (plate.includes(text) ? [id] : []))
    );
    const { record, ids, draft, issue } = open({
      row: ({ id }) => ({ plate: plates.get(id) ?? null }),
      search,
    });
    const first = issue(50);
    const second = issue(80);
    const other = draft(10, { note: "34 için" });
    plates.set(first.id, "34 ABC 123");
    expect(record.get(first.id)).toMatchObject({ plate: "34 ABC 123" });
    expect(ids({ search: " 34 ABC " })).toEqual([first.id]);
    expect(search).toHaveBeenLastCalledWith("34 ABC");
    expect(ids({ search: "34" }).sort()).toEqual([first.id, other.id].sort());
    expect(ids({ search: "34", filters: { status: ["draft"] } })).toEqual([
      other.id,
    ]);
    expect(ids({ search: "yok" })).toEqual([]);
    search.mockClear();
    expect(ids()).toHaveLength(3);
    expect(ids({ search: "  " })).toContain(second.id);
    expect(search).not.toHaveBeenCalled();
  });

  test("by the customer in Turkish order, one without a customer last either way", () => {
    const { service, record, draft } = open();
    const named = (name: string) =>
      draft(10, { accountId: null, party: { name } }).id;
    const zeki = named("Zeki");
    const cigdem = named("Çiğdem");
    const none = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      lines: [],
    }).id;
    const by = (direction: "asc" | "desc") =>
      record
        .list(ask({ sort: { field: "party_name", direction } }))
        .rows.map(({ id }) => id);
    expect(by("asc")).toEqual([cigdem, zeki, none]);
    expect(by("desc")).toEqual([zeki, cigdem, none]);
    expect(record.get(none)).toMatchObject({ party_name: null });
  });

  test("the list is filtered by its own filters and the engine's", () => {
    const { record, ids, draft, issue, supplier, ali } = open({
      origin: { type: "stay.stay", field: "stay", filter: "stay" },
      filters: { dear: ({ payable }, value) => payable > 10_000 === value },
    });
    const first = issue(50, { origin: { type: "stay.stay", id: "s1" } });
    const second = issue(200, {
      accountId: supplier,
      date: "2026-12-01",
      origin: { type: "stay.stay", id: "s2" },
    });
    const third = draft(100, { origin: { type: "other.thing", id: "s1" } });
    const only = (filters: RecordListQuery["filters"]) =>
      ids({ filters }).sort();
    const sorted = (...documents: { id: string }[]) =>
      documents.map(({ id }) => id).sort();
    expect(record.get(first.id)).toMatchObject({ stay: "s1" });
    expect(record.get(third.id)).toMatchObject({ stay: null });
    expect(only({ stay: ["s1", "s2"] })).toEqual(sorted(first, second));
    expect(only({ stay: ["s2"] })).toEqual(sorted(second));
    expect(only({ status: ["draft"] })).toEqual(sorted(third));
    expect(only({ account: [ali] })).toEqual(sorted(first, third));
    expect(only({ date: { from: "2026-12-01", to: null } })).toEqual(
      sorted(second)
    );
    expect(only({ date: { to: "2026-11-30" } })).toEqual(sorted(first, third));
    expect(only({ type: ["sales_return"] })).toEqual([]);
    expect(only({ type: ["quote"] })).toEqual([]);
    expect(only({ type: [] })).toHaveLength(3);
    expect(only({ status: true })).toHaveLength(3);
    expect(only({ dear: true })).toEqual(sorted(second, third));
    expect(
      record.list(ask({ filters: { dear: true }, limit: 1 }))
    ).toMatchObject({ rows: [{}], total: 2 });
    expect(() => ids({ filters: { nope: true } })).toThrow('no filter "nope"');
  });
});

describe("the number series as a record", () => {
  const openSeries = () => {
    const world = setup();
    const record = seriesRecordService(world.service, { types: TYPES });
    const save = (
      values: Record<string, unknown>,
      previous: RecordRow | null = null
    ) =>
      record.get(
        record.save(
          {
            id: previous?.id ?? null,
            version: previous?.version ?? null,
            values,
          },
          previous
        )
      ) as RecordRow;
    const prefixes = (query?: Partial<RecordListQuery>) =>
      record
        .list(ask({ sort: { field: "prefix", direction: "asc" }, ...query }))
        .rows.map((row) => row["prefix"]);
    return { ...world, record, save, prefixes };
  };

  test("engine-kit's channels write it; only its types are there", () => {
    const { data, service, record, prefixes } = openSeries();
    const ops = serviceRecordOps(SERIES, record, {
      track: (_label, work) => data.transaction(work),
    });
    const answer = ops["billing.series:save"]?.({
      prefix: "WEB",
      name: "Site",
      document_type: "sales_invoice",
      is_e_invoice: true,
    });
    expect(answer).toMatchObject({ ok: true });
    expect(prefixes()).toEqual(["SFT", "SIF", "WEB"]);
    const [quote] = service.series.list({ documentType: "quote" });
    expect(record.get(quote?.id as string)).toBeNull();
    expect(record.get(MISSING)).toBeNull();
  });

  test("the list searches, orders and pages", () => {
    const { save, prefixes } = openSeries();
    save({ prefix: "SUB", name: "Çarşı şubesi" });
    expect(prefixes({ search: "çarşı" })).toEqual(["SUB"]);
    expect(prefixes({ search: "sft" })).toEqual(["SFT"]);
    expect(prefixes({ search: "yok" })).toEqual([]);
    expect(prefixes({ sort: { field: "prefix", direction: "desc" } })).toEqual([
      "SUB",
      "SIF",
      "SFT",
    ]);
    expect(prefixes({ offset: 1, limit: 1 })).toEqual(["SIF"]);
    expect(() => prefixes({ filters: { active: true } })).toThrow(
      'no filter "active"'
    );
  });

  test("a save writes only what it gives; the type is set once", () => {
    const { service, record, save } = openSeries();
    const made = save({ prefix: "WEB", name: "Site", is_e_invoice: true });
    expect(made).toMatchObject({
      document_type: "sales_invoice",
      is_e_invoice: true,
      is_default: false,
      is_active: true,
    });
    const renamed = save({ name: "Mağaza" }, made);
    expect(renamed).toMatchObject({
      prefix: "WEB",
      name: "Mağaza",
      is_e_invoice: true,
    });
    const passive = save(
      { is_e_invoice: false, is_active: false, document_type: "sales_invoice" },
      renamed
    );
    expect(passive).toMatchObject({ is_e_invoice: false, is_active: false });
    const back = save({ is_e_invoice: true, is_active: true }, passive);
    expect(save({ is_default: true }, back)).toMatchObject({
      is_e_invoice: true,
      is_default: true,
    });
    const now = record.get(made.id) as RecordRow;
    expect(issuesOf(() => save({ document_type: "sales_return" }, now))) //
      .toEqual({ document_type: errors.SERIES_TYPE_FIXED });
    expect(issuesOf(() => save({ name: null }, now))).toHaveProperty("name");
    expect(Object.keys(issuesOf(() => save({ prefix: null })))).toEqual([
      "prefix",
      "name",
    ]);
    const spare = save({
      prefix: "YDK",
      name: "Yedek",
      document_type: "sales_return",
    });
    record.remove(spare);
    expect(service.series.get(spare.id)).toBeNull();
    expect(() => seriesRecordService(service, { types: [] })).toThrow(
      TypeError
    );
  });
});

describe("the invoices an invoice is linked to", () => {
  test("its live returns, or what a return gives back", () => {
    const { service, issue, draft } = open();
    const invoices = createSalesInvoices(service, {
      contactOf: () => null,
      company: () => null,
      eInvoice: false,
    });
    const sale = issue(100);
    expect(invoices.related(sale.id)).toEqual([]);
    const back = invoices.returnDraft(sale.id, { date: "2026-11-12" });
    // A draft return gives nothing back yet.
    expect(invoices.related(sale.id)).toEqual([]);
    const final = invoices.issue(back.id, back.version);
    expect(invoices.related(sale.id)).toEqual([
      { id: final.id, number: final.number },
    ]);
    expect(invoices.related(final.id)).toEqual([
      { id: sale.id, number: sale.number },
    ]);
    service.cancel(final.id, { reason: "Yanlış", date: "2026-11-13" });
    expect(invoices.related(sale.id)).toEqual([]);
    expect(invoices.related(draft(5).id)).toEqual([]);
  });

  test("a program names its customer in the e-invoice's sentences", () => {
    const { service, issue } = open();
    const invoices = createSalesInvoices(service, {
      contactOf: () => ({ name: "Ayşe", eInvoiceStatus: "unknown" }),
      company: () => null,
      eInvoice: true,
      customer: { name: "Hasta", of: "hastanın" },
    });
    const messages = invoices
      .check(issue(100).id)
      .issues.map(({ message }) => message);
    expect(messages).toContain(
      "Hasta kartında adresin ilçesini ve ilini yazın."
    );
    expect(messages.join(" ")).toContain("Hasta kartında hastanın adını");
    expect(messages.join(" ")).not.toMatch(/müşteri/i);
  });
});

describe("the open record's lines", () => {
  test.each([true, false])(
    "say what the printout says; prices with VAT: %s",
    (pricesIncludeVat) => {
      const { record, draft, service } = open();
      const { id } = draft(0, {
        pricesIncludeVat,
        lines: [
          {
            description: "Kablo",
            quantity: q(2.5),
            unitCode: "MTR",
            unitPrice: p(120),
            vatRate: pct(20),
            discountRates: [pct(10)],
            note: "Siyah",
          },
          {
            description: "Montaj",
            quantity: q(1),
            unitPrice: p(50),
            vatRate: pct(20),
          },
        ],
      });
      const lines = record.get(id)?.lines;
      expect(lines).toMatchObject([
        {
          description: "Kablo",
          quantity: q(2.5),
          unit: "m",
          unit_price: p(120),
          amount: 27_000,
          note: "Siyah",
        },
        { description: "Montaj", amount: 5000, note: null },
      ]);
      const document = service.get(id) as CommercialDocument;
      const printed = commercialDocumentPrintData(document, {
        company: { name: "Usta" },
      }).lines;
      expect(lines?.map(({ amount }) => amount)).toEqual(
        printed.map(({ amount }) => amount)
      );
      // A list's row does not carry them.
      expect(record.list(ask()).rows[0]).not.toHaveProperty("lines");
    }
  );

  test("a line without a unit has none; one outside the price is left out", () => {
    const { service, ali } = open();
    const { id } = service.createDraft({
      type: "quote",
      date: "2026-11-10",
      accountId: ali,
      lines: [
        {
          description: "Montaj",
          quantity: q(1),
          unitCode: null,
          unitPrice: p(5),
        },
        {
          description: "Nakliye",
          quantity: q(1),
          unitPrice: p(9),
          inclusion: "excluded",
        },
      ],
    });
    expect(
      documentRecordLines(service.get(id) as CommercialDocument)
    ).toMatchObject([{ description: "Montaj", unit: null }]);
  });

  test("say the discount of the whole document before the subtotal, and nothing without one", () => {
    const { service, ali } = setup();
    const records = documentRecordService(service, {
      types: ["sales_invoice"],
    });
    const opened = (documentDiscount: { rate: never } | null) =>
      records.get(
        service.createDraft({
          type: "sales_invoice",
          date: "2026-11-10",
          accountId: ali,
          documentDiscount,
          lines: [
            {
              description: "Montaj",
              quantity: q(1),
              unitPrice: p(100),
              vatRate: pct(20),
            },
          ],
        }).id
      );
    expect(opened(null)).not.toHaveProperty("before_discount");
    expect(opened({ rate: pct(10) as never })).toMatchObject({
      lines: [{ amount: 10_000 }],
      before_discount: [
        { label: "Mal / hizmet toplamı", amount: 10_000 },
        { label: "İskonto (%10)", amount: -1000 },
      ],
      subtotal: 9000,
    });
  });
});

describe("documentFields", () => {
  // Guard: an invoice in dollars was listed in "TL".
  test("should keep every amount in the document's own currency", () => {
    const amounts = Object.values(documentFields()).filter(
      (field) => field.kind === "number"
    );
    expect(amounts).toHaveLength(6);
    for (const { currency } of amounts)
      expect(currency).toEqual({ field: "currency" });
  });
});
