import { describe, expect, test } from "vitest";

import {
  BUILT_IN_DOCUMENT_TYPES,
  calculateCommercialDocument,
  carriedShares,
  COMMERCIAL_DOCUMENT_REFUSAL_CODES,
  COMMERCIAL_DOCUMENT_TEXTS,
  CommercialDocumentError,
  commercialDocumentError,
  compareRevisions,
  createTypeRegistry,
  defineDocumentType,
  formatDocumentNumber,
  isCommercialDocumentError,
  isDocumentNumber,
  isSeriesPrefix,
  limitFieldOf,
  MAX_RUNNING_NUMBER,
  mergeCommercialDocumentTexts,
  parseDocumentNumber,
  progressFieldsOf,
  remainingOf,
  resolveState,
  stockLinesOf,
  storedRate,
  validateDocument,
} from "../../lib/index";
import type {
  DocumentTypeDefinition,
  LineInput,
  StateFacts,
} from "../../lib/index";
import { p, pct, q, tl } from "../support/units";

const type = (id: string): DocumentTypeDefinition =>
  BUILT_IN_DOCUMENT_TYPES.find(
    (each) => each.id === id
  ) as DocumentTypeDefinition;
const codes = (issues: readonly { code: string }[]): string[] =>
  issues.map((issue) => issue.code);

describe("document numbers", () => {
  test("formatted, checked and parsed; a wrong part is a programmer's mistake", () => {
    expect(formatDocumentNumber("ABC", 2026, 1)).toBe("ABC2026000000001");
    expect(isDocumentNumber("ABC2026000000001")).toBe(true);
    expect(isDocumentNumber("ABC1999000000001")).toBe(false);
    expect(isSeriesPrefix("A1Z")).toBe(true);
    expect(isSeriesPrefix("abc")).toBe(false);
    expect(parseDocumentNumber("ABC2026000000042")).toEqual({
      prefix: "ABC",
      year: 2026,
      running: 42,
    });
    expect(parseDocumentNumber(42)).toBeNull();
    expect(() => formatDocumentNumber("abc", 2026, 1)).toThrow(TypeError);
    expect(() => formatDocumentNumber("ABC", 1999, 1)).toThrow(TypeError);
    expect(() => formatDocumentNumber("ABC", 2026, 0)).toThrow(TypeError);
    expect(() =>
      formatDocumentNumber("ABC", 2026, MAX_RUNNING_NUMBER + 1)
    ).toThrow(TypeError);
  });
});

describe("document types", () => {
  test("defaults filled, frozen; every mistake a TypeError naming the type", () => {
    const progress = defineDocumentType({
      id: "paket_insaat_hakedis",
      label: "Hakediş",
      role: "invoice",
      account: "debit",
    });
    expect(progress).toMatchObject({
      specName: "paket_insaat_hakedis",
      direction: "sales",
      movementKind: "invoice",
      needsAccount: true,
      taxDocument: true,
      numberedBy: "series",
      stock: "none",
      revisable: false,
    });
    expect(Object.isFrozen(progress)).toBe(true);
    for (const input of [
      null,
      { id: "Bad", label: "x", role: "quote" },
      { id: "ok", label: " ", role: "quote" },
      { id: "ok", label: "x", role: "nope" },
      { id: "ok", label: "x", role: "quote", direction: "sideways" },
      { id: "ok", label: "x", role: "quote", account: "both" },
      { id: "ok", label: "x", role: "quote", stock: "lost" },
      {
        id: "ok",
        label: "x",
        role: "quote",
        account: "debit",
        movementKind: "Bad Kind",
      },
      { id: "ok", label: "x", role: "quote", numberedBy: "nobody" },
      { id: "ok", label: "x", role: "quote", convertsTo: ["Not An Id"] },
    ])
      expect(() => defineDocumentType(input as never)).toThrow(TypeError);
  });

  test("a registry of the built-in types and a sector's; twice or a dangling target refused", () => {
    const extra = defineDocumentType({
      id: "hakedis",
      label: "Hakediş",
      role: "invoice",
    });
    const registry = createTypeRegistry([extra]);
    expect(registry.get("hakedis")).toEqual(extra);
    expect(registry.get("nope")).toBeNull();
    expect(registry.list()).toHaveLength(BUILT_IN_DOCUMENT_TYPES.length + 1);
    expect(createTypeRegistry().list()).toEqual(BUILT_IN_DOCUMENT_TYPES);
    expect(() => createTypeRegistry([type("quote")])).toThrow(/defined twice/);
    expect(() =>
      createTypeRegistry([
        defineDocumentType({
          id: "x",
          label: "X",
          role: "quote",
          convertsTo: ["y"],
        }),
      ])
    ).toThrow(/not a document type/);
  });
});

describe("texts and refusals", () => {
  test("a program's words over the defaults, new type and unit names too", () => {
    const texts = mergeCommercialDocumentTexts({
      types: { hakedis: "Hakediş" },
      errors: { NOT_FOUND: "Yok." },
      print: { units: { XYZ: "kutucuk" }, taxes: { kdv: "Katma değer" } },
    });
    expect(texts.types.hakedis).toBe("Hakediş");
    expect(texts.types.quote).toBe("Teklif");
    expect(texts.errors.NOT_FOUND).toBe("Yok.");
    expect(texts.print.units.XYZ).toBe("kutucuk");
    expect(texts.print.units.C62).toBe("adet");
    expect(texts.print.taxes.kdv).toBe("Katma değer");
    expect(mergeCommercialDocumentTexts()).toEqual(COMMERCIAL_DOCUMENT_TEXTS);
  });

  test("a refusal carries its ORTAK §10 code, its reason and its sentence", () => {
    const error = commercialDocumentError(
      COMMERCIAL_DOCUMENT_TEXTS,
      "SERIES_FULL",
      { prefix: "ABC", year: 2026 },
      { fields: [{ field: "series", message: "x" }], details: { extra: 1 } }
    );
    expect(error).toBeInstanceOf(CommercialDocumentError);
    expect(error).toMatchObject({
      name: "CommercialDocumentError",
      code: "LIMIT_REACHED",
      details: { reason: "SERIES_FULL", extra: 1 },
      fields: [{ field: "series" }],
    });
    expect(error.message).toContain("ABC");
    expect(
      commercialDocumentError(COMMERCIAL_DOCUMENT_TEXTS, "INVALID_INPUT").code
    ).toBe("INVALID");
    expect(isCommercialDocumentError(error)).toBe(true);
    expect(isCommercialDocumentError(new Error("x"))).toBe(false);
    expect(new Set(Object.values(COMMERCIAL_DOCUMENT_REFUSAL_CODES))).toEqual(
      new Set([
        "NOT_FOUND",
        "CONFLICT",
        "WRONG_STATUS",
        "BLOCKED",
        "LIMIT_REACHED",
      ])
    );
  });
});

describe("the calculation and the validation", () => {
  test("a line left bare is zero; lira is rate 1, a foreign rate kept", () => {
    const calc = calculateCommercialDocument({
      date: "2026-11-10",
      lines: [
        { quantity: q(1) },
        {
          quantity: q(2),
          unitPrice: p(10),
          stopajRate: pct(20),
          stopajCode: "022",
        },
      ],
    });
    expect(calc.totals.lineTotal).toBe(tl(20));
    expect(calc.options).toEqual([]);
    expect(storedRate("TRY", null)).toBe(1_000_000);
    expect(storedRate("USD", 35_000_000 as never)).toBe(35_000_000);
    expect(storedRate("USD", undefined)).toBeNull();
    const noRate = calculateCommercialDocument({
      date: "2026-11-10",
      currency: "USD",
      lines: [{ quantity: q(1), unitPrice: p(10) }],
    });
    expect(noRate.baseTotals).toBeNull();
  });

  test("an option line's issue names the document's line, in its field too", () => {
    const calc = calculateCommercialDocument({
      date: "2026-11-10",
      options: [
        { key: "a", name: "A" },
        { key: "b", name: "B" },
      ],
      selectedOption: "b",
      lines: [
        { quantity: q(1), unitPrice: p(10), vatRate: pct(20) },
        { quantity: q(1), unitPrice: p(10), option: "a", vatRate: pct(20) },
        { quantity: q(1), unitPrice: p(10), option: "b", vatRate: pct(0) },
      ],
    });
    expect(calc.result.issues).toEqual([
      expect.objectContaining({
        code: "EXEMPTION_REQUIRED",
        line: 2,
        field: "lines[2].exemptionCode",
      }),
    ]);
  });

  test("every rule of a draft as a sentence, a tax document's tax issues besides", () => {
    const lines: LineInput[] = [
      {
        description: " ",
        quantity: q(0),
        unitCode: "XXX",
        tracksStock: true,
        deliveryDate: "2026-11-01",
      },
      { description: "a", quantity: q(2), serialNumbers: ["S1"] },
      { description: "b", quantity: q(2), serialNumbers: ["S1", "S1"] },
      { description: "c", quantity: q(1), unitPrice: p(10), vatRate: pct(0) },
    ];
    const input = {
      date: "2026-11-10",
      dueDate: "2026-11-01",
      validUntil: "2026-11-01",
      deliveryDate: "2026-11-01",
      lines,
    };
    expect(codes(validateDocument(input, type("sales_invoice")))).toEqual([
      "DUE_BEFORE_DATE",
      "VALID_UNTIL_BEFORE_DATE",
      "DELIVERY_BEFORE_DATE",
      "ACCOUNT_REQUIRED",
      "PARTY_REQUIRED",
      "LINE_DESCRIPTION_REQUIRED",
      "LINE_QUANTITY_ZERO",
      "UNIT_UNKNOWN",
      "STOCK_ITEM_REQUIRED",
      "DELIVERY_BEFORE_DATE",
      "SERIAL_COUNT_MISMATCH",
      "SERIAL_DUPLICATE",
      "EXEMPTION_REQUIRED",
      "EXEMPTION_REQUIRED",
      "EXEMPTION_REQUIRED",
      "EXEMPTION_REQUIRED",
    ]);
    // A quote is no tax document: its exemption issue does not stop it.
    expect(codes(validateDocument(input, type("quote")))).not.toContain(
      "EXEMPTION_REQUIRED"
    );
    expect(
      codes(validateDocument({ date: "1.1.2026", lines: [] }, null))
    ).toEqual(["TYPE_UNKNOWN", "DATE_INVALID"]);
    expect(
      codes(
        validateDocument(
          { date: "2026-11-10", lines: [] },
          type("sales_dispatch")
        )
      )
    ).toEqual(["PARTY_REQUIRED", "LINES_REQUIRED"]);
  });
});

describe("the chain's rules", () => {
  test("progress, limits and what is left", () => {
    expect(progressFieldsOf("dispatch", "quote")).toEqual([]);
    expect(progressFieldsOf("invoice", "order")).toEqual([
      "invoiced",
      "delivered",
    ]);
    expect(progressFieldsOf("invoice", "dispatch")).toEqual(["invoiced"]);
    expect(progressFieldsOf("return", "invoice")).toEqual(["returned"]);
    expect(progressFieldsOf("order", "order")).toEqual([]);
    expect(limitFieldOf("order", "quote")).toBeNull();
    expect(limitFieldOf("invoice", "dispatch")).toBe("invoiced");
    expect(limitFieldOf("return", "invoice")).toBe("returned");
    expect(limitFieldOf("receipt", "invoice")).toBeNull();
    const progress = {
      lineId: "l",
      quantity: q(5),
      delivered: q(2),
      invoiced: q(0),
      returned: q(0),
      undelivered: q(1),
    };
    expect(remainingOf(progress, "dispatch", "order")).toBe(q(2));
    expect(remainingOf(progress, "order", "quote")).toBeNull();
    expect(carriedShares(0, q(1), [q(1)])).toEqual([0]);
    expect(carriedShares(100, q(3), [q(1), q(2)])).toEqual([33, 67]);
  });

  test("the stock lines of a document", () => {
    const lines = [
      {
        id: "a",
        item: { type: "product.item", id: "vida" },
        warehouse: null,
        quantity: q(2),
        unitCode: null,
        tracksStock: true,
        sourceLineId: "s1",
      },
      {
        id: "b",
        item: { type: "product.item", id: "vida" },
        warehouse: null,
        quantity: q(1),
        unitCode: null,
        tracksStock: true,
        sourceLineId: "s2",
        lotCode: "L1",
        serialNumbers: ["X"],
      },
      {
        id: "c",
        item: null,
        warehouse: null,
        quantity: q(1),
        unitCode: null,
        tracksStock: false,
        sourceLineId: null,
      },
    ];
    const invoice = stockLinesOf(type("sales_invoice"), lines, (id) =>
      id === "s1" ? "dispatch" : "order"
    );
    expect(
      invoice.map((line) => [
        line.lineId,
        line.release,
        line.lotCode,
        line.serialNumbers,
      ])
    ).toEqual([["b", 0, "L1", ["X"]]]);
    const dispatch = stockLinesOf(
      type("sales_dispatch"),
      lines,
      () => "order",
      (id) => id === "s1"
    );
    expect(
      dispatch.map((line) => [line.lineId, line.release, line.lotCode])
    ).toEqual([
      ["a", q(2), null],
      ["b", 0, "L1"],
    ]);
    expect(stockLinesOf(type("quote"), lines, () => null)).toEqual([]);
  });

  test("a document's state", () => {
    const facts: StateFacts = {
      storedStatus: "final",
      role: "invoice",
      cancelled: false,
      manual: null,
      decision: null,
      superseded: false,
      converted: false,
      delivered: false,
      invoiced: false,
      openAmount: 0,
    };
    expect(resolveState(facts).closedBy).toBe("paid");
    expect(
      resolveState({ ...facts, role: "dispatch", invoiced: true }).closedBy
    ).toBe("invoiced");
    expect(
      resolveState({ ...facts, role: "order", delivered: true }).closedBy
    ).toBe("delivered");
    expect(resolveState({ ...facts, openAmount: 5 }).status).toBe("final");
    expect(resolveState({ ...facts, rejected: true }).status).toBe("rejected");
    expect(
      resolveState({ ...facts, storedStatus: "draft", needsFix: true }).status
    ).toBe("needs_fix");
    expect(resolveState({ ...facts, role: "quote", converted: true })).toEqual({
      status: "closed",
      outcome: "converted",
      closedBy: "outcome",
    });
  });

  test("revisions compared by item, else by their description folded the Turkish way", () => {
    const line = (
      description: string,
      item: { type: string; id: string } | null = null
    ) => ({
      item,
      description,
      quantity: q(1),
      unitPrice: p(1),
      lineTotal: tl(1),
    });
    const comparison = compareRevisions(
      {
        lines: [line("IŞIK"), line("x", { type: "product.item", id: "v" })],
        grandTotal: tl(2),
      },
      {
        lines: [line("ışık"), line("y", { type: "product.item", id: "v" })],
        grandTotal: tl(5),
      }
    );
    expect(comparison.lines).toEqual([]);
    expect(comparison.grandTotalDifference).toBe(tl(3));
  });
});
