import { renderDocument } from "@handijitcom/doc-template";
import {
  createDocTemplateStore,
  createOutputs,
  migrateDocTemplateSchema,
} from "@handijitcom/doc-template/sqlite";
import { describe, expect, test } from "vitest";

import {
  COMMERCIAL_DOCUMENT_TEMPLATE_KEYS,
  commercialDocumentLiveData,
  commercialDocumentPrintData,
  commercialDocumentTemplates,
  layoutOf,
  mergeCommercialDocumentTexts,
} from "../../lib/index";
import type { CommercialDocument } from "../../lib/index";
import { product, setup } from "../support/world";
import { p, pct, q, tl } from "../support/units";

const company = {
  name: "Han Ticaret",
  taxOffice: "Pendik",
  taxNumber: "6540012345",
};

const render = (
  document: CommercialDocument,
  texts = mergeCommercialDocumentTexts()
) => {
  const template = commercialDocumentTemplates(texts)[layoutOf(document.role)];
  return renderDocument(
    template.source,
    commercialDocumentPrintData(document, { company, texts }),
    {
      title: "Belge",
      stylesheet: "",
    }
  );
};

describe("printed through @handijitcom/doc-template", () => {
  test("every layout renders with the theme's blocks and nothing missing", () => {
    const { service, ali } = setup();
    const templates = commercialDocumentTemplates();
    expect(Object.values(templates).map((each) => each.key)).toEqual(
      Object.values(COMMERCIAL_DOCUMENT_TEMPLATE_KEYS)
    );
    expect(
      ["quote", "order", "dispatch", "invoice", "return", "receipt"].map(
        (role) => layoutOf(role as never)
      )
    ).toEqual(["offer", "offer", "dispatch", "invoice", "invoice", "receipt"]);
    const draft = service.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      dueDate: "2026-12-10",
      accountId: ali,
      paymentMethod: "Havale",
      deliveryTerms: "Depo teslim",
      note: "Teşekkürler",
      lines: [
        product("vida", 2, {
          lotCode: "L-7",
          serialNumbers: ["S1", "S2"],
          note: "Kutu",
          discountRates: [pct(10)],
        }),
        {
          description: "Danışmanlık",
          quantity: q(1),
          unitPrice: p(100),
          vatRate: pct(20),
          withholding: { code: "616", numerator: 5, denominator: 10 },
        },
        {
          description: "Kod yok",
          quantity: q(1),
          unitPrice: p(1),
          unitCode: "KWH",
          vatRate: pct(20),
        },
      ],
    });
    const draftPage = render(draft);
    expect(draftPage.html).toContain("TASLAK");
    expect(draftPage.html).toContain("hd-totals");
    const invoice = service.finalize(draft.id, draft.version);
    const data = commercialDocumentPrintData(invoice, { company });
    expect(data.document).toEqual({
      title: "Satış faturası",
      subtitle: `No: ${String(invoice.number)}`,
    });
    expect(data.lines.map((line) => [line.unit, line.serials])).toEqual([
      ["adet", "S1, S2"],
      ["", null],
      ["kilowatt saat", null],
    ]);
    expect(data.taxes.some((tax) => tax.share === "5/10")).toBe(true);
    expect(data.facts.withheld).toBe(true);
    expect(data.partyAddress).toBe("");
    const page = render(invoice);
    expect(page.missing).toEqual([]);
    expect(page.html).toContain("Han Ticaret");
    expect(page.html).toContain("Yalnız");
    expect(page.html).not.toContain("TASLAK");
    // The printout says it is not the e-document, and names it once it is recorded.
    expect(page.html).toContain(
      "Bu belge e-Fatura ya da e-Arşiv fatura değildir; onların yerine geçmez."
    );
    expect(page.html).not.toContain("e-Belge no");
    const recorded = service.recordEDocument(invoice.id, {
      number: "GIB2026000000007",
      uuid: "F47AC10B-58CC-4372-A567-0E02B2C3D479",
    });
    expect(
      commercialDocumentPrintData(recorded, { company }).facts
    ).toMatchObject({
      eDocumentNumber: "GIB2026000000007",
      eDocumentUuid: "F47AC10B-58CC-4372-A567-0E02B2C3D479",
    });
    const named = render(recorded);
    expect(named.missing).toEqual([]);
    expect(named.html).toContain("GIB2026000000007");
    expect(named.html).toContain("F47AC10B-58CC-4372-A567-0E02B2C3D479");
    const cancelled = service.cancel(invoice.id, {
      reason: "Hatalı",
      date: "2026-11-11",
    });
    expect(
      commercialDocumentPrintData(cancelled, { company }).facts.stamp
    ).toBe("İPTAL EDİLDİ");
  });

  test("a dispatch with its shipment, a receipt, a foreign offer with its options", () => {
    const { service, ali } = setup();
    const dispatch = service.createDraft({
      type: "sales_dispatch",
      date: "2026-11-10",
      accountId: ali,
      party: {
        name: "Ali Veli",
        address: "Cumhuriyet Cad. 5",
        district: "Konak",
        city: "İzmir",
      },
      shipment: {
        plate: "35 B 1000",
        driverName: "Veli",
        carrier: "Kargo",
        shippedAt: "2026-11-10T08:00:00.000Z",
      },
      lines: [product("vida", 1, { deliveryDate: "2026-11-12" })],
    });
    const dispatchData = commercialDocumentPrintData(dispatch, { company });
    expect(dispatchData.partyAddress).toBe("Cumhuriyet Cad. 5, Konak, İzmir");
    expect(render(dispatch).html).toContain("35 B 1000");
    // It is neither an invoice nor the irsaliye the goods travel with, and says the latter.
    expect(render(dispatch).html).not.toContain("e-Arşiv fatura değildir");
    expect(dispatchData.document.title).toBe("Sevk fişi");
    const { html } = render(dispatch);
    expect(html).toContain(
      "Bu belge e-İrsaliye ya da matbu sevk irsaliyesi değildir; onların yerine geçmez."
    );
    expect(html).not.toContain("irsaliye no");
    const sent = service.finalize(dispatch.id, dispatch.version);
    const onForm = render(service.recordDispatchNumber(sent.id, "A-004512"));
    expect(onForm.missing).toEqual([]);
    expect(onForm.html).toContain("Matbu irsaliye no");
    expect(onForm.html).toContain("A-004512");
    const electronic = render(
      service.recordDispatchNumber(sent.id, "IRS2026000000001")
    ).html;
    expect(electronic).toContain("e-İrsaliye no");
    expect(electronic).toContain("IRS2026000000001");
    expect(electronic).not.toContain("Matbu irsaliye no");
    const receipt = service.createDraft({
      type: "receipt",
      date: "2026-11-10",
      lines: [{ description: "Kapora", quantity: q(1), unitPrice: p(500) }],
    });
    expect(render(receipt).html).toContain("Kapora");
    const offer = service.createDraft({
      type: "quote",
      date: "2026-11-10",
      currency: "USD",
      rate: 35_000_000 as never,
      validUntil: "2026-11-30",
      options: [
        { key: "a", name: "Ekonomik" },
        { key: "b", name: "Premium" },
      ],
      lines: [
        {
          description: "Ortak",
          quantity: q(1),
          unitPrice: p(10),
          vatRate: pct(20),
        },
        {
          description: "Ek",
          quantity: q(1),
          unitPrice: p(5),
          vatRate: pct(20),
          option: "b",
        },
      ],
    });
    const data = commercialDocumentPrintData(offer, { company });
    expect(data.facts.isLira).toBe(false);
    expect(data.baseTotals?.payable).toBe(tl(420));
    expect(data.lines[1]?.option).toBe("Premium");
    expect(render(offer).html).toContain("Premium");
    const sector = { ...offer, type: "paket_hakedis", number: null };
    expect(
      commercialDocumentPrintData(sector, { company }).document.title
    ).toBe("paket_hakedis");
  });
});

test("a dispatch leaves out what is empty and lists the same goods once", () => {
  const { service, ali } = setup();
  const drafted = (lines: readonly object[], shippedAt: string | null) =>
    service.createDraft({
      type: "sales_dispatch",
      date: "2026-11-10",
      accountId: ali,
      shipment: { plate: "35 B 1000", shippedAt },
      lines: lines as never,
    });
  const box = (lotCode: string, more: object = {}) =>
    product("vida", 5, { lotCode, ...more });
  const boxes = drafted([box("L-1"), box("L-2"), box("L-1")], null);
  const { lines, facts } = commercialDocumentPrintData(boxes, { company });
  expect(
    lines.map(({ lotCode, number, quantity }) => [number, lotCode, quantity])
  ).toEqual([
    [1, "L-1", q(10)],
    [2, "L-2", q(5)],
  ]);
  expect(lines[0]?.total).toBe(
    (boxes.lines[0]?.lineTotal ?? 0) + (boxes.lines[2]?.lineTotal ?? 0)
  );
  expect(facts.hasDeliveryDates).toBe(false);
  // The document itself keeps its lines.
  expect(boxes.lines).toHaveLength(3);
  const { html, missing } = render(boxes);
  expect(missing).toEqual([]);
  expect(html).not.toContain("Fiili sevk");
  expect(html).not.toContain("Teslim tarihi");
  // What the paper says apart stays apart: a note, a day, a serial number.
  const apart = drafted(
    [
      box("L-1"),
      box("L-1", { note: "KL-1" }),
      box("L-1", { deliveryDate: "2026-11-12" }),
      product("vida", 1, { serialNumbers: ["S1"] }),
      product("vida", 1, { serialNumbers: ["S2"] }),
    ],
    "2026-11-10T08:00:00.000Z"
  );
  expect(commercialDocumentPrintData(apart, { company }).lines).toHaveLength(5);
  const full = render(apart).html;
  expect(full).toContain("Fiili sevk");
  expect(full).toContain("Teslim tarihi");
});

test("a goods receipt names the supplier and the paper the goods came with", () => {
  const { service } = setup();
  const received = (externalRef: string | null) =>
    render(
      service.createDraft({
        type: "purchase_dispatch",
        date: "2026-11-10",
        party: { name: "Levha Pazarı A.Ş." },
        externalRef,
        lines: [product("vida", 5)],
      })
    );
  const { html, missing } = received("IRS4007");
  expect(missing).toEqual([]);
  expect(html).toContain("Tedarikçi<");
  expect(html).toContain("Tedarikçinin irsaliye no");
  expect(html).toContain("IRS4007");
  expect(html).not.toContain("Sayın");
  expect(html).not.toContain("yerine geçmez");
  expect(received(null).html).not.toContain("irsaliye no");
});

test("a final invoice kept as first printed: its account line stays, its stamp and e-document are laid over", () => {
  const { db, data, service, ali } = setup();
  migrateDocTemplateSchema(db);
  const outputs = createOutputs({
    data,
    store: createDocTemplateStore(data),
    company: () => company,
    stylesheet: "",
  });
  const documentOf = (id: string) => service.get(id) as CommercialDocument;
  let debt = "100,00";
  outputs.register({
    code: "invoice",
    layouts: {
      A4: commercialDocumentTemplates(undefined, {
        beforeFooter: "<p>Toplam borcunuz {{account.total}}</p>",
      }).invoice,
    },
    data: (id, letterhead) => ({
      ...commercialDocumentPrintData(documentOf(id), { company: letterhead }),
      account: { total: debt },
    }),
    frozen: (id) => documentOf(id).storedStatus === "final",
    live: (id) => commercialDocumentLiveData(documentOf(id)),
  });
  outputs.install();
  const print = (id: string) =>
    outputs.render({ output: "invoice", record: id }).html;
  const draft = service.createDraft({
    type: "sales_invoice",
    date: "2026-12-18",
    accountId: ali,
    lines: [product("vida", 1)],
  });
  expect(print(draft.id)).toContain("TASLAK");
  const invoice = data.transaction(() => {
    const issued = service.finalize(draft.id, draft.version);
    outputs.render({ output: "invoice", record: issued.id });
    return issued;
  });
  debt = "0,00";
  service.recordEDocument(invoice.id, {
    number: "GIB2026000000007",
    uuid: null,
  });
  const recorded = print(invoice.id);
  expect(recorded).toContain("Toplam borcunuz 100,00");
  expect(recorded).toContain("GIB2026000000007");
  expect(recorded).not.toContain("TASLAK");
  service.cancel(invoice.id, { reason: "Hatalı", date: "2026-12-19" });
  const cancelled = print(invoice.id);
  expect(cancelled).toContain("SFT2026000000001 · İPTAL EDİLDİ");
  expect(cancelled).toContain("Toplam borcunuz 100,00");
  // In the program's words.
  expect(
    commercialDocumentLiveData(documentOf(invoice.id), {
      texts: mergeCommercialDocumentTexts({ print: { cancelled: "GEÇERSİZ" } }),
    }).facts.stamp
  ).toBe("GEÇERSİZ");
});
