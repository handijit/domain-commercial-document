import { renderDocument } from "@handijitcom/doc-template";

import {
  commercialDocumentPrintData,
  commercialDocumentTemplates,
  eArchivePortalSheet,
  eInvoiceXml,
  layoutOf,
} from "../../lib/index";
import type {
  CommercialDocument,
  DraftInput,
  LineInput,
} from "../../lib/index";
import { FIRM, PERSON, SUPPLIER } from "./parties";
import { p, pct, q, tl } from "./units";
import { setup } from "./world";

// What the package writes for ordinary documents (no special base, prices without VAT): the
// layouts' sources, the printed pages, the UBL files and the portal sheets, as one plain value.
// `fixtures/outputs` holds them as released: a change of it is a change of what a program prints.

const LABOUR: LineInput = {
  description: "İşçilik",
  quantity: q(1.5),
  unitCode: "HUR",
  unitPrice: p(800),
  vatRate: pct(20),
};

const PADS: LineInput = {
  description: "Fren balatası & disk <ön>",
  itemCode: "FB-01",
  quantity: q(2),
  unitCode: "C62",
  unitPrice: p(1250.4375),
  discountRates: [pct(10)],
  discountAmount: tl(12.34),
  vatRate: pct(10),
  note: "Ön aks",
};

/** The documents compared, by name. */
const DRAFTS: Readonly<Record<string, Partial<DraftInput>>> = {
  sale: { note: "Teşekkürler", lines: [PADS, LABOUR] },
  discounted: {
    documentDiscount: { rate: pct(5) },
    dueDate: "2027-01-17",
    paymentMethod: "Havale",
    lines: [PADS, LABOUR],
  },
  withheld: { lines: [{ ...LABOUR, withholding: { code: "603" } }, PADS] },
  exempt: {
    lines: [{ ...LABOUR, vatRate: pct(0), exemptionCode: "301" }, PADS],
  },
  dollar: {
    currency: "USD",
    rate: 34_123_456 as never,
    rateDate: "2026-12-17",
    lines: [{ ...LABOUR, unitPrice: p(25.5) }],
  },
};

/** Every output of the documents above, their random ids replaced by fixed ones. */
const outputs = (): Record<string, unknown> => {
  const world = setup();
  const written: Record<string, unknown> = {};
  const add = (name: string, document: CommercialDocument, n: number): void => {
    const fixed = {
      ...document,
      id: `0193f2a6-7b1c-7c3e-9a4d-${String(n).padStart(12, "0")}`,
    };
    const returned =
      document.role === "return"
        ? [{ number: "SFT2026000000001", date: "2026-12-18" }]
        : [];
    const print = commercialDocumentPrintData(fixed, {
      company: { name: "Usta Oto", taxOffice: "Kadıköy" },
    });
    written[name] = {
      print,
      page: renderDocument(
        commercialDocumentTemplates()[layoutOf(document.role)].source,
        print,
        { title: "Belge", stylesheet: "" }
      ).html,
      eArchive: eInvoiceXml(fixed, {
        supplier: SUPPLIER,
        buyer: PERSON,
        returned,
      }),
      eInvoice: eInvoiceXml(fixed, {
        supplier: SUPPLIER,
        buyer: FIRM,
        returned,
      }),
      portal: eArchivePortalSheet(fixed, { buyer: PERSON, returned }),
    };
  };
  let n = 0;
  for (const [name, draft] of Object.entries(DRAFTS)) {
    const made = world.service.createDraft({
      type: "sales_invoice",
      date: "2026-12-18",
      time: "09:05",
      accountId: world.ali,
      lines: [],
      ...draft,
    });
    const final = world.service.finalize(made.id, made.version);
    add(name, final, (n += 1));
    if (name === "discounted") {
      const back = world.service.convert([final.id], "sales_return", {
        date: "2026-12-19",
      });
      add("return", world.service.finalize(back.id, back.version), (n += 1));
    }
  }
  return JSON.parse(
    JSON.stringify({ templates: commercialDocumentTemplates(), written })
  ) as Record<string, unknown>;
};

export { outputs };
