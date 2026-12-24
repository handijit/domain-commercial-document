import { renderDocument } from "@handijitcom/doc-template";
import { describe, expect, test } from "vitest";

import {
  breakdownRows,
  calculateCommercialDocument,
  commercialDocumentPrintData,
  commercialDocumentTemplates,
  eArchivePortalSheet,
  eInvoiceIssues,
  lineVatBase,
} from "../lib/index";
import type {
  CommercialDocument,
  DocumentLine,
  DraftInput,
  LineInput,
} from "../lib/index";
import { FIRM, PERSON, SUPPLIER, validFile, valuesOf } from "./support/parties";
import { p, pct, q, tl } from "./support/units";
import { refusal, setup } from "./support/world";
import type { World } from "./support/world";

/** A gold bracelet: 10.000,00 TL, of which 9.000,00 is the bullion; VAT on the 1.000,00 left. */
const GOLD: LineInput = {
  description: "22 ayar bilezik",
  quantity: q(1),
  unitCode: "C62",
  unitPrice: p(10_000),
  vatRate: pct(20),
  exemptionCode: "805",
  specialVatBase: tl(1000),
};

const REPAIR: LineInput = {
  description: "Tamir",
  quantity: q(1),
  unitCode: "C62",
  unitPrice: p(100),
  vatRate: pct(20),
};

const issue = (
  world: World,
  draft: Partial<DraftInput> = {}
): CommercialDocument => {
  const made = world.service.createDraft({
    type: "sales_invoice",
    date: "2026-12-18",
    accountId: world.ali,
    lines: [GOLD],
    ...draft,
  });
  return world.service.finalize(made.id, made.version);
};

const kdv = (document: CommercialDocument) =>
  document.taxes.map((tax) => [
    tax.exemptionCode,
    tax.base,
    tax.amount,
    tax.outsideVatBase,
  ]);

describe("a line's special VAT base", () => {
  test("a line without one is taxed on its base", () => {
    const [line] = issue(setup(), { lines: [REPAIR] }).lines;
    expect(lineVatBase(line as DocumentLine, false)).toBe(tl(100));
  });

  test("is saved, taxed and read back, in the draft and in the final document alike", () => {
    const world = setup();
    const made = world.service.createDraft({
      type: "sales_invoice",
      date: "2026-12-18",
      accountId: world.ali,
      lines: [GOLD, { ...GOLD, specialVatBase: tl(500) }, REPAIR],
      documentDiscount: { amount: tl(201) },
    });
    const final = world.service.finalize(made.id, made.version);
    expect(final.lines.map((line) => line.specialVatBase)).toEqual([
      tl(1000),
      tl(500),
      null,
    ]);
    // 201,00 off: 100,00 of each bracelet, whole off its special base; 1,00 of the repair.
    expect(kdv(made)).toEqual([
      [null, tl(99), tl(19.8), undefined],
      ["805", tl(1300), tl(260), tl(18_500)],
    ]);
    expect(final.taxes).toEqual(made.taxes);
    // Changing the lines' other fields keeps it.
    const other = world.service.createDraft({
      type: "sales_invoice",
      date: "2026-12-18",
      accountId: world.ali,
      lines: [GOLD],
    });
    expect(
      world.service.updateDraft(other.id, other.version, { note: "x" }).lines[0]
        ?.specialVatBase
    ).toBe(tl(1000));
  });

  test("an ordinary line of the same rate and code keeps its own row", () => {
    const world = setup();
    const zero = { vatRate: pct(0), exemptionCode: "805" };
    const final = issue(world, {
      lines: [
        { ...GOLD, ...zero },
        { ...REPAIR, ...zero },
      ],
    });
    expect(kdv(final)).toEqual([
      ["805", tl(100), 0, undefined],
      ["805", tl(1000), 0, tl(9000)],
    ]);
  });

  test("a final quote's breakdown counts its priced option's lines only", () => {
    const world = setup();
    const options = [
      { key: "a", name: "A" },
      { key: "b", name: "B" },
    ];
    const quote = issue(world, {
      type: "quote",
      options,
      selectedOption: "b",
      lines: [
        { ...GOLD, option: "a" },
        { ...GOLD, option: "b", specialVatBase: tl(700) },
        { ...GOLD, inclusion: "excluded" },
      ],
    });
    expect(kdv(quote)).toEqual([["805", tl(700), tl(140), tl(9300)]]);
  });

  test("an offer needs no code for it, an invoice does", () => {
    const world = setup();
    const lines = [{ ...GOLD, exemptionCode: null }];
    expect(issue(world, { type: "quote", lines }).status).toBe("final");
    expect(() => issue(world, { lines })).toThrow(refusal("DOCUMENT_INVALID"));
  });

  test("lineVatBase is domain-tax's VAT base, whatever the discounts and the VAT basis", () => {
    let seed = 7;
    const next = (max: number): number =>
      (seed = (seed * 48_271) % 2_147_483_647) % max;
    for (let n = 0; n < 400; n += 1) {
      const pricesIncludeVat = n % 2 === 0;
      const lines = Array.from({ length: 1 + next(3) }, () => ({
        ...GOLD,
        quantity: q(1 + next(5)),
        unitPrice: p(10 + next(1000) / 100),
        vatRate: pct([1, 10, 20][next(3)] as number),
        specialVatBase: (200 + next(500)) as never,
      }));
      const { result } = calculateCommercialDocument({
        date: "2026-12-18",
        pricesIncludeVat,
        vatRounding: n % 3 === 0 ? "rateTotal" : "line",
        documentDiscount: { amount: next(200) as never },
        lines,
      });
      expect(result.issues).toEqual([]);
      result.lines.forEach((line, index) => {
        expect(
          lineVatBase(
            {
              specialVatBase: lines[index]?.specialVatBase as never,
              allocatedDiscount: line.allocatedDiscount,
              baseAmount: line.base,
              vatAmount: line.vat,
              vatRate: line.vatRate,
            },
            pricesIncludeVat
          )
        ).toBe(line.vatBase);
      });
    }
  });
});

describe("a special base on the chain", () => {
  const world = setup();
  /** Three bracelets, 1.000,01 TL of base between them. */
  const invoice = issue(world, {
    lines: [{ ...GOLD, quantity: q(3), specialVatBase: tl(1000.01) }],
  });
  const line = invoice.lines[0]?.id as string;

  test("partial returns share it and add up to it", () => {
    const parts = [1, 1, 1].map((quantity) => {
      const draft = world.service.convert([invoice.id], "sales_return", {
        date: "2026-12-19",
        lines: [{ line, quantity: q(quantity) }],
      });
      // A return keeps the chain's share, whatever is typed.
      const typed = world.service.updateDraft(draft.id, draft.version, {
        lines: draft.lines.map((each) => ({ ...each, specialVatBase: tl(5) })),
      });
      return world.service.finalize(typed.id, typed.version);
    });
    expect(parts.map((part) => part.lines[0]?.specialVatBase)).toEqual([
      tl(333.33),
      tl(333.34),
      tl(333.34),
    ]);
  });

  test("an order made from an offer starts with it and may take the day's own", () => {
    const quote = issue(world, { type: "quote" });
    const order = world.service.convert([quote.id], "sales_order", {
      date: "2026-12-19",
    });
    expect(order.lines[0]?.specialVatBase).toBe(tl(1000));
    expect(
      world.service.updateDraft(order.id, order.version, {
        lines: order.lines.map((each) => ({
          ...each,
          specialVatBase: tl(800),
        })),
      }).lines[0]?.specialVatBase
    ).toBe(tl(800));
  });

  test("the rest of an order keeps its own share, whatever base the first part took", () => {
    const order = issue(world, {
      type: "sales_order",
      lines: [{ ...GOLD, quantity: q(2), specialVatBase: tl(2000) }],
    });
    const line = order.lines[0]?.id as string;
    const first = world.service.convert([order.id], "sales_invoice", {
      date: "2026-12-19",
      lines: [{ line, quantity: q(1) }],
    });
    expect(first.lines[0]?.specialVatBase).toBe(tl(1000));
    const own = world.service.updateDraft(first.id, first.version, {
      lines: first.lines.map((each) => ({ ...each, specialVatBase: tl(800) })),
    });
    world.service.finalize(own.id, own.version);
    expect(
      world.service.convert([order.id], "sales_invoice", {
        date: "2026-12-20",
      }).lines[0]?.specialVatBase
    ).toBe(tl(1000));
  });

  test("a return line written by hand takes it too", () => {
    const sold = issue(world);
    const back = world.service.createDraft({
      type: "sales_return",
      date: "2026-12-19",
      accountId: world.ali,
      lines: [
        { ...GOLD, specialVatBase: null, sourceLineId: sold.lines[0]?.id },
      ],
    });
    expect(back.lines[0]?.specialVatBase).toBe(tl(1000));
  });

  test("a source's document discount is already off it", () => {
    const discounted = issue(world, {
      documentDiscount: { amount: tl(100) },
    });
    const back = world.service.convert([discounted.id], "sales_return", {
      date: "2026-12-19",
    });
    expect(back.lines[0]).toMatchObject({
      discountAmount: tl(100),
      specialVatBase: tl(900),
    });
    expect(back.totals).toEqual({
      ...discounted.totals,
      documentDiscount: 0,
    });
  });

  test("a part's base never passes its amount", () => {
    // 1,00 TL whole in the base, three parts of 0,33: the last takes 0,34 of base, cut to 0,33.
    const whole = issue(world, {
      lines: [
        {
          ...GOLD,
          quantity: q(3),
          unitPrice: p(0.3333),
          specialVatBase: tl(1),
        },
      ],
    });
    const bases = [1, 2, 3].map(() => {
      const draft = world.service.convert([whole.id], "sales_return", {
        date: "2026-12-19",
        lines: [{ line: whole.lines[0]?.id as string, quantity: q(1) }],
      });
      return world.service.finalize(draft.id, draft.version).lines[0]
        ?.specialVatBase;
    });
    expect(bases).toEqual([33, 33, 33]);
  });

  test("a return of an ordinary line has none", () => {
    const plain = issue(world, { lines: [REPAIR] });
    const draft = world.service.convert([plain.id], "sales_return", {
      date: "2026-12-19",
    });
    const typed = world.service.updateDraft(draft.id, draft.version, {
      lines: draft.lines.map((each) => ({ ...each, specialVatBase: tl(5) })),
    });
    expect(typed.lines[0]?.specialVatBase).toBeNull();
  });
});

describe("the e-invoice of a special base", () => {
  test("OZELMATRAH: the whole amount on the line, the special base and its code in the VAT", () => {
    const world = setup();
    const invoice = issue(world, { lines: [GOLD, REPAIR] });
    for (const buyer of [PERSON, FIRM]) {
      const file = validFile(invoice, buyer);
      expect(file.invoiceType).toBe("OZELMATRAH");
      expect(valuesOf(file.xml, "cbc:LineExtensionAmount")).toEqual([
        "10100.00",
        "10000.00",
        "100.00",
      ]);
      // The header's rows (ordinary VAT, special base), then each line's own.
      expect(valuesOf(file.xml, "cbc:TaxableAmount")).toEqual([
        "100.00",
        "1000.00",
        "1000.00",
        "100.00",
      ]);
      expect(valuesOf(file.xml, "cbc:TaxExemptionReasonCode")).toEqual([
        "805",
        "805",
      ]);
      expect(valuesOf(file.xml, "cbc:PayableAmount")).toEqual(["10320.00"]);
    }
  });

  test("with prices including VAT, and beside a line GİB calls no exemption (351)", () => {
    const world = setup();
    const invoice = issue(world, {
      pricesIncludeVat: true,
      lines: [
        { ...GOLD, unitPrice: p(10_200) },
        { ...REPAIR, vatRate: pct(0), exemptionCode: "351" },
      ],
    });
    const file = validFile(invoice);
    expect(file.invoiceType).toBe("OZELMATRAH");
    expect(valuesOf(file.xml, "cbc:PriceAmount")).toEqual([
      "10000.00",
      "100.00",
    ]);
    expect(valuesOf(file.xml, "cbc:TaxInclusiveAmount")).toEqual(["10300.00"]);
    // The file names 351; no paper or list calls it an exemption.
    expect(valuesOf(file.xml, "cbc:TaxExemptionReasonCode")).toContain("351");
    expect(breakdownRows(invoice).map(({ label }) => label)).toContain(
      "KDV %0"
    );
    expect(
      commercialDocumentPrintData(invoice, { company: { name: "Kuyum" } })
        .taxes.filter(({ rate }) => rate === 0)
        .map(({ exemptionCode }) => exemptionCode)
    ).toEqual([null]);
  });

  test("its return stays IADE with the code", () => {
    const world = setup();
    const invoice = issue(world);
    const draft = world.service.convert([invoice.id], "sales_return", {
      date: "2026-12-19",
    });
    const file = validFile(
      world.service.finalize(draft.id, draft.version),
      FIRM,
      { returned: [{ number: invoice.number as string, date: invoice.date }] }
    );
    expect(file.invoiceType).toBe("IADE");
    expect(valuesOf(file.xml, "cbc:TaxExemptionReasonCode")).toContain("805");
  });

  test("not beside withheld VAT or an exemption", () => {
    const world = setup();
    for (const other of [
      { ...REPAIR, withholding: { code: "603" } },
      { ...REPAIR, vatRate: pct(0), exemptionCode: "301" },
    ])
      expect(
        eInvoiceIssues(issue(world, { lines: [GOLD, other] }), {
          supplier: SUPPLIER,
          buyer: PERSON,
        }).map((each) => each.message)
      ).toEqual([
        "Tevkifatlı, istisnalı ve özel matrahlı satırlar aynı faturada olmaz; bunları ayrı faturalarla kesin.",
      ]);
  });

  test("a code whose invoice type the lines do not make is never written as a plain sale", () => {
    const world = setup();
    const invoice = issue(world, {
      lines: [
        { ...GOLD, specialVatBase: null },
        { ...REPAIR, exemptionCode: "701" },
        { ...REPAIR, vatRate: pct(0), exemptionCode: "351" },
      ],
    });
    expect(
      eInvoiceIssues(invoice, { supplier: SUPPLIER, buyer: PERSON }).map(
        (each) => [each.code, each.line, each.message]
      )
    ).toEqual([
      [
        "SPECIAL_BASE_REQUIRED",
        1,
        "1. satır: Satırda özel matrah kodu (805) var ama özel matrahı yazılmamış.",
      ],
      [
        "EXEMPTION_NOT_SUPPORTED",
        2,
        "2. satır: 701 kodlu istisna içeren fatura e-belge dosyası olarak kaydedilmez.",
      ],
    ]);
  });

  test("the portal's form: the type, the line's base and the code in the note", () => {
    const world = setup();
    const sheet = eArchivePortalSheet(issue(world), { buyer: PERSON });
    expect(sheet.issues).toEqual([]);
    expect(
      sheet.invoice.find((field) => field.key === "invoiceType")?.value
    ).toBe("ÖZEL MATRAH");
    expect(
      sheet.lines[0]?.fields
        .filter((field) => ["amount", "specialVatBase"].includes(field.key))
        .map((field) => [field.label, field.value])
    ).toEqual([
      ["Mal/hizmet tutarı", "10.000,00"],
      ["Özel matrah tutarı", "1.000,00"],
    ]);
    expect(sheet.note).toMatch(
      /^KDV özel matrahı: 805 .+\. KDV matrahı 1\.000,00, KDV'ye girmeyen tutar 9\.000,00\.$/
    );
  });
});

test("the printed invoice names the special base, its code and what is outside VAT", () => {
  const world = setup();
  const print = commercialDocumentPrintData(issue(world), {
    company: { name: "Kuyumcu" },
  });
  expect(print.taxes).toEqual([
    expect.objectContaining({
      exemptionCode: null,
      specialBaseCode: "805",
      base: tl(1000),
      outsideVatBase: tl(9000),
    }),
  ]);
  const page = renderDocument(
    commercialDocumentTemplates().invoice.source,
    print,
    { title: "Belge", stylesheet: "" }
  );
  expect(page.missing).toEqual([]);
  expect(page.html.replaceAll("&#39;", "'")).toContain(
    "KDV (özel matrah 1.000,00, KDV'ye girmeyen 9.000,00, kod 805) %20"
  );
  expect(page.html).not.toContain("istisna 805");
});
