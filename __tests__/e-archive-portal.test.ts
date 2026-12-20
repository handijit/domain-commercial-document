import { isVkn } from "@handijitcom/tr";
import { describe, expect, test } from "vitest";

import {
  eArchivePortalSheet,
  mergeCommercialDocumentTexts,
} from "../lib/index";
import type {
  CommercialDocument,
  DraftInput,
  EArchivePortalField,
  EArchivePortalOptions,
  EInvoiceBuyer,
  LineInput,
} from "../lib/index";
import { p, pct, q } from "./support/units";
import { setup } from "./support/world";
import type { World } from "./support/world";

/** The first valid VKN with these nine digits. */
const vkn = (nine: string): string =>
  [..."0123456789"].map((digit) => `${nine}${digit}`).find(isVkn) as string;

/** A final consumer who gives no TCKN. */
const CONSUMER: EInvoiceBuyer = {
  eInvoice: false,
  party: {
    name: "Şükrü Öztürk",
    address: "Atatürk Mah. 5. Sok. No: 7\nDaire 3",
    district: "Çankaya",
    city: "Ankara",
  },
  firstName: "Şükrü",
  lastName: "Öztürk",
};

/** A company that is not an e-Fatura user: its invoice is an e-Arşiv one too. */
const SHOP: EInvoiceBuyer = {
  eInvoice: false,
  party: {
    name: "Kaya Nakliyat Limited Şirketi",
    taxNumber: vkn("987654321"),
    taxOffice: "Ulus",
    address: "",
    district: "",
    city: "Ankara",
  },
};

const LABOUR: LineInput = {
  description: "İşçilik",
  quantity: q(1.5),
  unitCode: "HUR",
  unitPrice: p(800),
  vatRate: pct(20),
};

const PADS: LineInput = {
  description: "Fren balatası",
  quantity: q(2),
  unitCode: "C62",
  unitPrice: p(1250),
  discountRates: [pct(10)],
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
    lines: [PADS, LABOUR],
    ...draft,
  });
  return world.service.finalize(made.id, made.version);
};

/** The sheet's fields as "label: value". */
const shown = (fields: readonly EArchivePortalField[]): string[] =>
  fields.map((each) => `${each.label}: ${each.value}`);

const sheet = (
  document: CommercialDocument,
  options: EArchivePortalOptions = { buyer: CONSUMER }
) => eArchivePortalSheet(document, options);

describe("eArchivePortalSheet", () => {
  test("a final consumer's invoice in the portal form's order, values as typed there", () => {
    const world = setup();
    const invoice = issue(world, { note: "Plaka 34 ABC 123" });
    const result = sheet(invoice);
    expect(result.issues).toEqual([]);
    expect(shown(result.invoice)).toEqual([
      "Düzenlenme tarihi: 18.12.2026",
      "Para birimi: Türk Lirası",
      "Fatura tipi: SATIŞ",
    ]);
    // No TCKN given: GİB's 11111111111 with the person's names.
    expect(shown(result.buyer)).toEqual([
      "VKN/TCKN: 11111111111",
      "Adı: Şükrü",
      "Soyadı: Öztürk",
      "Ülke: Türkiye",
      "Adres: Atatürk Mah. 5. Sok. No: 7, Daire 3 Çankaya/Ankara",
    ]);
    expect(result.lines.map((line) => line.position)).toEqual([1, 2]);
    // 2 × 1.250,00 = 2.500,00 less %10: 250,00 off, 2.250,00 at %20.
    expect(
      shown((result.lines[0] as (typeof result.lines)[number]).fields)
    ).toEqual([
      "Mal/hizmet: Fren balatası",
      "Miktar: 2",
      "Birim: Adet",
      "Birim fiyat: 1.250,00",
      "İskonto tutarı: 250,00",
      "Mal/hizmet tutarı: 2.250,00",
      "KDV oranı (%): 20",
      "KDV tutarı: 450,00",
    ]);
    expect(
      shown((result.lines[1] as (typeof result.lines)[number]).fields)
    ).toEqual([
      "Mal/hizmet: İşçilik",
      "Miktar: 1,5",
      "Birim: Saat",
      "Birim fiyat: 800,00",
      "Mal/hizmet tutarı: 1.200,00",
      "KDV oranı (%): 20",
      "KDV tutarı: 240,00",
    ]);
    expect(shown(result.totals)).toEqual([
      "Mal/hizmet toplam tutarı: 3.700,00",
      "Toplam iskonto: 250,00",
      "Hesaplanan KDV: 690,00",
      "Vergiler dahil toplam tutar: 4.140,00",
      "Ödenecek tutar: 4.140,00",
    ]);
    expect(result.note).toBe("Plaka 34 ABC 123");
  });

  test("a company by its VKN: Unvan, tax office and the address it has", () => {
    const world = setup();
    const result = sheet(issue(world, { lines: [LABOUR] }), { buyer: SHOP });
    expect(result.issues).toEqual([]);
    expect(shown(result.buyer)).toEqual([
      `VKN/TCKN: ${String(SHOP.party?.taxNumber)}`,
      "Unvan: Kaya Nakliyat Limited Şirketi",
      "Vergi dairesi: Ulus",
      "Ülke: Türkiye",
      "Adres: Ankara",
    ]);
    // Nothing of the address: no field to fill.
    const bare = sheet(issue(world, { lines: [LABOUR] }), {
      buyer: { ...SHOP, party: { ...SHOP.party, name: "X", city: "" } },
    });
    expect(bare.buyer.map((each) => each.key)).toEqual([
      "buyer.taxNumber",
      "buyer.name",
      "buyer.taxOffice",
      "buyer.country",
    ]);
    expect(bare.note).toBeNull();
  });

  test("withholding and exemption codes go in the note, as the portal has no field for them", () => {
    const world = setup();
    const withheld = sheet(
      issue(world, {
        lines: [{ ...LABOUR, withholding: { code: "603" } }],
      }),
      { buyer: SHOP }
    );
    expect(withheld.invoice.at(-1)?.value).toBe("TEVKİFAT");
    expect(withheld.totals.map((each) => each.key)).toEqual([
      "lineTotal",
      "vatTotal",
      "grandTotal",
      "withholdingTotal",
      "payable",
    ]);
    // 240,00 KDV, 7/10 of it withheld.
    expect(
      withheld.totals.find((each) => each.key === "withholdingTotal")?.value
    ).toBe("168,00");
    expect(withheld.note).toMatch(/^KDV tevkifatı: 603 .+ \(7\/10\)$/u);
    const exempt = sheet(
      issue(world, {
        lines: [
          { ...LABOUR, vatRate: pct(0), exemptionCode: "301" },
          { ...PADS, vatRate: pct(0), exemptionCode: "301" },
        ],
      })
    );
    expect(exempt.invoice.at(-1)?.value).toBe("İSTİSNA");
    // One line for the code, however many lines carry it.
    expect(exempt.note).toBe("KDV istisnası: 301 11/1-a Mal İhracatı");
    // 351 stays a sale and still names its code.
    expect(
      sheet(
        issue(world, {
          lines: [{ ...LABOUR, vatRate: pct(0), exemptionCode: "351" }],
        })
      ).note
    ).toBe("KDV istisnası: 351 KDV - İstisna Olmayan Diğer");
    // A code the lists do not know keeps its number alone; a withholding row without a code
    // names nothing.
    const plain = issue(world, { lines: [LABOUR] });
    const vat = plain.taxes[0] as (typeof plain.taxes)[number];
    expect(
      sheet({
        ...plain,
        taxes: [
          { ...vat, exemptionCode: "999" },
          {
            ...vat,
            type: "tevkifat",
            code: "998",
            numerator: 5,
            denominator: 10,
          },
          { ...vat, type: "tevkifat", code: null },
        ],
      }).note
    ).toBe("KDV istisnası: 999\nKDV tevkifatı: 998  (5/10)");
  });

  test("a return names the invoice it gives back", () => {
    const world = setup();
    const invoice = issue(world);
    const draft = world.service.convert([invoice.id], "sales_return", {
      date: "2026-12-19",
    });
    const back = world.service.finalize(draft.id, draft.version);
    const result = sheet(back, {
      buyer: CONSUMER,
      returned: [{ number: invoice.number as string, date: invoice.date }],
    });
    expect(result.issues).toEqual([]);
    expect(shown(result.invoice)).toEqual([
      "Düzenlenme tarihi: 19.12.2026",
      "Para birimi: Türk Lirası",
      "Fatura tipi: İADE",
      `İade edilen fatura no: ${String(invoice.number)}`,
      "İade edilen faturanın tarihi: 18.12.2026",
    ]);
  });

  test("a dollar invoice gives its currency's name and rate", () => {
    const world = setup();
    const result = sheet(
      issue(world, {
        currency: "USD",
        rate: 34_123_456 as never,
        rateDate: "2026-12-17",
        lines: [{ ...LABOUR, unitPrice: p(25.5) }],
      }),
      { buyer: SHOP }
    );
    expect(shown(result.invoice)).toEqual([
      "Düzenlenme tarihi: 18.12.2026",
      "Para birimi: Abd Doları",
      "Döviz - TL kuru: 34,123456",
      "Fatura tipi: SATIŞ",
    ]);
    // A unit the code list does not name keeps its code.
    const odd = issue(world, { lines: [LABOUR] });
    expect(
      sheet(
        {
          ...odd,
          lines: odd.lines.map((line) => ({ ...line, unitCode: "XYZ" })),
        },
        { buyer: SHOP }
      ).lines[0]?.fields.find((each) => each.key === "unit")?.value
    ).toBe("XYZ");
  });

  test("a currency the lists do not know, and a foreign invoice without its rate", () => {
    const world = setup();
    const invoice = issue(world, { lines: [LABOUR] });
    const odd = sheet({ ...invoice, currency: "XTS" as never, rate: null });
    expect(odd.invoice.find((each) => each.key === "currency")?.value).toBe(
      "XTS"
    );
    expect(odd.invoice.some((each) => each.key === "rate")).toBe(false);
  });

  test("what keeps it from the portal: an e-Fatura buyer, the buyer's details, a line's unit, a draft", () => {
    const world = setup();
    const invoice = issue(world);
    const codes = (options: EArchivePortalOptions, document = invoice) =>
      sheet(document, options).issues.map(
        (each) => `${each.code}@${each.field}`
      );
    expect(codes({ buyer: { ...SHOP, eInvoice: true } })).toEqual([
      "PORTAL_EINVOICE_BUYER@buyer.eInvoice",
    ]);
    // The company is the portal's own; the address is free text there.
    expect(
      codes({ buyer: { ...CONSUMER, party: { name: "Şükrü Öztürk" } } })
    ).toEqual([]);
    expect(codes({ buyer: { ...CONSUMER, lastName: null } })).toEqual([
      "BUYER_PERSON@buyer.lastName",
    ]);
    expect(
      codes(
        {
          buyer: CONSUMER,
        },
        {
          ...invoice,
          lines: invoice.lines.map((line) => ({ ...line, unitCode: null })),
        }
      )
    ).toEqual(["LINE_UNIT@lines.unitCode", "LINE_UNIT@lines.unitCode"]);
    const draft = world.service.createDraft({
      type: "sales_invoice",
      date: "2026-12-18",
      accountId: world.ali,
      lines: [LABOUR],
    });
    const none = sheet(draft);
    expect(none.issues.map((each) => each.code)).toEqual(["NOT_FINAL"]);
    expect(none).toMatchObject({
      invoice: [],
      buyer: [],
      lines: [],
      totals: [],
      note: null,
    });
    // A line without a unit shows none.
    expect(
      sheet({
        ...invoice,
        lines: invoice.lines.map((line) => ({ ...line, unitCode: null })),
      }).lines[0]?.fields.find((each) => each.key === "unit")?.value
    ).toBe("");
  });

  test("in the program's words", () => {
    const world = setup();
    const texts = mergeCommercialDocumentTexts({
      eArchivePortal: { invoiceType: "Fatura türü", lira: "TL" },
    });
    const result = sheet(issue(world), { buyer: CONSUMER, texts });
    expect(shown(result.invoice).slice(1)).toEqual([
      "Para birimi: TL",
      "Fatura türü: SATIŞ",
    ]);
  });
});
