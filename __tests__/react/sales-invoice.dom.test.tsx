import { ProgramRefusalError } from "@handijitcom/app-kit";
import { AppKitProvider, ReadOnlyProvider } from "@handijitcom/app-kit/react";
import { DataTable, ToastHub } from "@handijitcom/ui";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { COMMERCIAL_DOCUMENT_TEXTS } from "../../lib/index";
import type {
  EArchivePortalField,
  EArchivePortalSheet,
  SalesInvoiceCheck,
} from "../../lib/index";
import {
  CommercialDocumentTextsProvider,
  invoiceBadge,
  invoiceColumns,
  SalesInvoicePage,
} from "../../lib/react";
import type {
  EDocumentPort,
  SalesInvoicePageProps,
  SalesInvoicePort,
  SalesInvoiceRow,
} from "../../lib/react";
import { accessibilityViolations } from "../support/dom";
import { p, q, tl } from "../support/units";

const ROW: SalesInvoiceRow = {
  id: "i1",
  document_type: "sales_invoice",
  number: "SFT2026000000001",
  date: "2026-12-18",
  due_date: null,
  account: "a1",
  party_name: "Ayşe Yılmaz",
  status: "final",
  currency: "TRY",
  subtotal: tl(400),
  vat_total: tl(80),
  withholding_total: tl(0),
  payable: tl(480),
  open_amount: tl(480),
  note: null,
  e_document_number: null,
};

const CHECK: SalesInvoiceCheck = {
  kind: "earsiv",
  issues: [],
  number: "SFT2026000000001",
  uuid: "0f8fad5b-d9cb-469f-a165-70867728950e",
  eDocumentNumber: null,
  eDocumentUuid: null,
};

const field = (key: string, value = key): EArchivePortalField => ({
  key,
  label: key.toUpperCase(),
  value,
});

const SHEET: EArchivePortalSheet = {
  issues: [],
  invoice: [field("date", "18/12/2026"), field("time", "")],
  buyer: [field("buyer.address", "Moda Cad.")],
  lines: [
    { position: 1, fields: [field("description", "Yağ"), field("vatRate")] },
    {
      position: 2,
      fields: [
        field("description", "Filtre"),
        field("discount", "10"),
        field("vatRate"),
        field("specialVatBase", "50"),
      ],
    },
  ],
  totals: [field("payable", "480,00")],
  note: "Teşekkürler",
};

type Port = SalesInvoicePort & EDocumentPort;

const portOf = (row: SalesInvoiceRow) => ({
  get: vi.fn<Port["get"]>(() => Promise.resolve(row)),
  print: vi.fn<Port["print"]>(),
  check: vi.fn<Port["check"]>(() => Promise.resolve(CHECK)),
  portal: vi.fn<Port["portal"]>(() => Promise.resolve(SHEET)),
  saveFile: vi.fn<Port["saveFile"]>(() =>
    Promise.resolve({ fileName: "SFT.xml" })
  ),
  recordEDocument: vi.fn<Port["recordEDocument"]>(() => Promise.resolve()),
});

const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });

const wrap = (children: ReactNode) => (
  <AppKitProvider>
    <ToastHub />
    <main>{children}</main>
  </AppKitProvider>
);

const show = async (
  row: Partial<SalesInvoiceRow> = {},
  props: Partial<SalesInvoicePageProps> = {},
  port = portOf({ ...ROW, ...row })
) => {
  const view = render(
    wrap(
      <SalesInvoicePage
        id="i1"
        onBack={vi.fn()}
        {...({ ...props, port } as { port: Port })}
      />
    )
  );
  await settle();
  return { port, ...view };
};

const button = (name: string) => screen.getByRole("button", { name });
const press = async (name: string) => {
  fireEvent.click(button(name));
  await settle();
};
/** Opens "Diğer işlemler" and presses an action of it. */
const choose = async (name: string) => {
  if (screen.queryByRole("button", { name }) !== null) return press(name);
  await press("Diğer işlemler");
  fireEvent.click(screen.getByRole("menuitem", { name }));
  return settle();
};
const refused = (fields: { field: string; message: string }[] = []) =>
  new ProgramRefusalError({
    ok: false,
    code: "INVALID",
    message: "Fatura kilitli.",
    fields,
  } as never);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the badge and the columns", () => {
  test("a state of its own, then what was given back, then the money", () => {
    const badge = (row: Partial<SalesInvoiceRow>) => {
      const { label, tone } = invoiceBadge({ ...ROW, ...row });
      return `${label}: ${tone}`;
    };
    expect(badge({})).toBe("Kesildi: info");
    expect(badge({ open_amount: null })).toBe("Kesildi: info");
    expect(badge({ open_amount: tl(1) })).toBe("Kısmen ödendi: warning");
    expect(badge({ open_amount: tl(0) })).toBe("Ödendi: success");
    expect(badge({ return_state: "full" })).toBe("İade edildi: neutral");
    expect(badge({ return_state: "partial" })).toBe(
      "Kısmen iade edildi: warning"
    );
    expect(badge({ document_type: "sales_return" })).toBe(
      "İade faturası: neutral"
    );
    expect(badge({ status: "draft" })).toBe("Taslak: neutral");
    expect(badge({ status: "rejected" })).toBe("Reddedildi: danger");
    expect(badge({ status: "cancelled", open_amount: tl(0) })).toBe(
      "İptal: neutral"
    );
  });

  test("the columns are keyed by the record's fields, the customer a link", () => {
    const onOpenParty = vi.fn();
    render(
      wrap(
        <DataTable<SalesInvoiceRow>
          label="Faturalar"
          rows={[
            ROW,
            {
              ...ROW,
              id: "i2",
              number: null,
              status: "draft",
              account: null,
              party_name: "Perakende",
              open_amount: null,
              e_document_number: "GIB2026000000009",
            },
          ]}
          getRowKey={({ id }) => id}
          columns={invoiceColumns({ onOpenParty })}
        />
      )
    );
    expect(screen.getByText("GIB2026000000009")).toBeTruthy();
    expect(screen.getByText("18.12.2026", { selector: "tr:nth-child(1) *" })) //
      .toBeTruthy();
    expect(screen.queryByRole("button", { name: "Perakende" })).toBeNull();
    fireEvent.click(button("Ayşe Yılmaz"));
    expect(onOpenParty).toHaveBeenCalledWith("a1");
    // A long name gives way to the amounts after it.
    expect(button("Ayşe Yılmaz").closest("td")?.className).toContain(
      "cell--wrapped"
    );
    const keysFor = (e_document_number: string | null) =>
      invoiceColumns({ rows: [ROW, { ...ROW, e_document_number }] }).map(
        ({ key }) => key
      );
    expect(keysFor("GIB2026000000009")).toContain("e_document_number");
    expect(keysFor(null)).not.toContain("e_document_number");
    expect(invoiceColumns({ eInvoice: false }).map(({ key }) => key)).toEqual([
      "number",
      "date",
      "party_name",
      "status",
      "payable",
      "open_amount",
    ]);
  });
});

describe("the invoice's page", () => {
  test("names each tax beside VAT, so the rows add up to the total", async () => {
    await show({
      subtotal: tl(14_753.78),
      vat_total: tl(1_496.22),
      other_taxes: [
        { name: "Konaklama vergisi", amount: tl(145.45) },
        { name: "Gelir vergisi stopajı", amount: tl(-100) },
      ],
      payable: tl(16_295.45),
    });
    const terms = [...document.querySelectorAll("dt")].map(
      ({ textContent }) => textContent
    );
    expect(terms.slice(terms.indexOf("Ara toplam"))).toEqual([
      "Ara toplam",
      "KDV",
      "Konaklama vergisi",
      "Gelir vergisi stopajı",
      "Toplam",
      "Kalan",
    ]);
    const amountOf = (term: string) =>
      screen.getByText(term).nextSibling?.textContent;
    expect(amountOf("Konaklama vergisi")).toMatch(/^145,45/);
    expect(amountOf("Gelir vergisi stopajı")).toMatch(/^-100,00/);
  });

  test("lists what the invoice is of, without a VAT column", async () => {
    const line = {
      id: "l1",
      description: "Kablo",
      quantity: q(2.5),
      unit: "m",
      unit_price: p(120),
      amount: tl(300),
      note: null,
    };
    await show({
      lines: [
        line,
        {
          ...line,
          id: "l2",
          description: "Montaj",
          unit: null,
          quantity: q(1),
        },
      ],
    });
    const table = within(screen.getByRole("table", { name: "Satırlar" }));
    const cells = (role: string) =>
      table.getAllByRole(role).map(({ textContent }) => textContent);
    expect(cells("columnheader")).toEqual([
      "Açıklama",
      "Miktar",
      "Birim fiyat",
      "Tutar",
    ]);
    expect(cells("cell")).toEqual([
      "Kablo",
      "2,5 m",
      "120,00 TL",
      "300,00 TL",
      "Montaj",
      "1",
      "120,00 TL",
      "300,00 TL",
    ]);
    expect(await accessibilityViolations()).toEqual([]);
  });

  test("says the discount before the subtotal", async () => {
    await show({
      before_discount: [
        { label: "Mal / hizmet toplamı", amount: tl(500) },
        { label: "İskonto (%20)", amount: tl(-100) },
      ],
    });
    const said = screen.getByText("İskonto (%20)");
    expect(said.parentElement?.textContent).toContain("-100,00 TL");
    expect(said.compareDocumentPosition(screen.getByText("Ara toplam"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  test("a return's draft is told from an invoice's, on its page and in the list", async () => {
    const draft = { ...ROW, status: "draft", number: null } as const;
    const back = { ...draft, id: "i2", document_type: "sales_return" };
    await show(back);
    expect(
      screen.getByRole("heading", { name: /^İade taslağı · Ayşe Yılmaz/ })
    ).toBeTruthy();
    const [number] = invoiceColumns();
    expect(
      [draft, back].map((row) => number?.render?.(row, 0 as never))
    ).toEqual(["Taslak", "İade taslağı"]);
  });

  test("shows the invoice, its links and its amounts; accessible", async () => {
    const onOpen = vi.fn();
    const onOpenParty = vi.fn();
    const onOpenInvoice = vi.fn();
    const own = vi.fn();
    const { port } = await show(
      {
        due_date: "2027-01-17",
        withholding_total: tl(40),
        note: "Kapıda teslim",
        return_state: "partial",
        related: [{ id: "r1", number: "SFT2026000000002" }],
      },
      {
        origin: () => ({ label: "Fiş", value: "F-12", onOpen }),
        onOpenParty,
        onOpenInvoice,
        actions: () => [{ id: "own", label: "Not ekle", onSelect: own }],
      }
    );
    expect(
      screen.getByRole("heading", { name: /SFT2026000000001 · Ayşe Yılmaz/ })
    ).toBeTruthy();
    for (const text of ["17.01.2027", "Kapıda teslim", "Kısmen iade edildi"])
      expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText("KDV tevkifatı").nextSibling?.textContent).toMatch(
      /^-40,00/
    );
    expect(await accessibilityViolations()).toEqual([]);
    await press("Ayşe Yılmaz");
    expect(onOpenParty).toHaveBeenCalledWith("a1");
    await press("F-12");
    await choose("Fiş aç");
    expect(onOpen).toHaveBeenCalledTimes(2);
    await press("SFT2026000000002");
    expect(onOpenInvoice).toHaveBeenCalledWith("r1");
    await choose("Not ekle");
    expect(own).toHaveBeenCalled();
    await press("Yazdır");
    expect(port.print).toHaveBeenCalledWith("i1");
  });

  test("collects and gives back in the program's dialogs, then reads it again", async () => {
    const dialog =
      (name: string) =>
      ({
        invoice,
        onClose,
        onDone,
      }: {
        invoice: SalesInvoiceRow;
        onClose: () => void;
        onDone: () => void;
      }) => (
        <div role="dialog" aria-label={`${name} ${invoice.id}`}>
          <button onClick={onClose}>Vazgeç</button>
          <button onClick={onDone}>Bitti</button>
        </div>
      );
    const { port } = await show(
      {},
      { renderCollect: dialog("tahsil"), renderReturn: dialog("iade") }
    );
    await press("Tahsil et");
    expect(screen.getByRole("dialog", { name: "tahsil i1" })).toBeTruthy();
    await press("Vazgeç");
    expect(port.get).toHaveBeenCalledTimes(1);
    port.get.mockResolvedValue({ ...ROW, open_amount: tl(0) });
    await press("Tahsil et");
    await press("Bitti");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Ödendi")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tahsil et" })).toBeNull();
    await choose("İade et");
    expect(screen.getByRole("dialog", { name: "iade i1" })).toBeTruthy();
  });

  test.each<[string, Partial<SalesInvoiceRow>]>([
    ["a draft", { status: "draft", number: null, party_name: null }],
    ["a cancelled one", { status: "cancelled" }],
    ["one given back whole", { return_state: "full" }],
    [
      "a return",
      {
        document_type: "sales_return",
        related: [{ id: "i0", number: "SFT2026000000000" }],
      },
    ],
  ])("%s is neither collected nor given back", async (_name, row) => {
    await show(row, { renderCollect: () => null, renderReturn: () => null });
    expect(screen.queryByText("Tahsil et")).toBeNull();
    expect(screen.queryByText("İade et")).toBeNull();
    if (row.related !== undefined) {
      expect(screen.getByText("İade edilen fatura")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "SFT2026000000000" })
      ).toBeNull();
    }
  });

  test("a draft has the program's next step; an issued one the page's first", async () => {
    const issue = vi.fn();
    const nextStep = (row: SalesInvoiceRow) =>
      row.status === "draft"
        ? { label: "Faturayı kes", isWrite: true, onClick: issue }
        : null;
    const { unmount } = await show(
      { status: "draft", number: null },
      { nextStep, renderCollect: () => null }
    );
    await press("Faturayı kes");
    expect(issue).toHaveBeenCalled();
    unmount();
    await show({}, { nextStep, renderCollect: () => null });
    expect(button("Tahsil et")).toBeTruthy();
    expect(screen.queryByText("Faturayı kes")).toBeNull();
  });

  test("while the program is read-only every write is greyed, reading stays open", async () => {
    render(
      wrap(
        <ReadOnlyProvider
          notice={{ message: "Lisans iptal.", tooltip: "Lisans gerekli" }}
        >
          <SalesInvoicePage
            id="i1"
            port={portOf(ROW)}
            onBack={vi.fn()}
            renderCollect={() => null}
            renderReturn={() => null}
          />
        </ReadOnlyProvider>
      )
    );
    await settle();
    const isGreyed = (name: string) =>
      button(name).getAttribute("aria-disabled") === "true";
    expect(isGreyed("Tahsil et")).toBe(true);
    expect(isGreyed("Yazdır")).toBe(false);
    expect(isGreyed("e-Fatura XML olarak kaydet")).toBe(false);
    await press("Diğer işlemler");
    for (const name of ["İade et", "e-Belge bilgisi"])
      expect(
        screen
          .getByRole("menuitem", { name: new RegExp(name, "u") })
          .getAttribute("aria-disabled")
      ).toBe("true");
  });

  test("without e-invoices: no e-Belge part; an unknown debt has no Kalan", async () => {
    const { get, print } = portOf({ ...ROW, open_amount: null });
    render(
      wrap(
        <SalesInvoicePage
          id="i1"
          eInvoice={false}
          port={{ get, print }}
          onBack={vi.fn()}
          renderCollect={() => null}
          origin={() => null}
        />
      )
    );
    await settle();
    expect(screen.queryByText("e-Belge")).toBeNull();
    expect(screen.queryByText("Kalan")).toBeNull();
    expect(screen.queryByText("Tahsil et")).toBeNull();
  });

  test("a failure is said and tried again; a technical text never shown", async () => {
    const port = portOf(ROW);
    port.get.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
    port.print.mockImplementation(() => Promise.reject(refused()));
    await show({}, {}, port);
    expect(screen.getByText(/Fatura okunamadı/)).toBeTruthy();
    expect(screen.queryByText(/SQLITE/)).toBeNull();
    await press("Yeniden dene");
    expect(screen.getByText("Kesildi")).toBeTruthy();
    await press("Yazdır");
    expect(screen.getByText("Fatura kilitli.")).toBeTruthy();
  });

  test("another invoice starts anew; the late answer of the one before is dropped", async () => {
    const late: ((row: SalesInvoiceRow) => void)[] = [];
    const port = portOf(ROW);
    port.get.mockImplementationOnce(
      () => new Promise((done) => late.push(done))
    );
    const { rerender } = await show({}, {}, port);
    port.get.mockResolvedValue({ ...ROW, id: "i2", party_name: "Can Kaya" });
    rerender(wrap(<SalesInvoicePage id="i2" port={port} onBack={vi.fn()} />));
    await settle();
    late[0]?.(ROW);
    await settle();
    expect(screen.getByRole("heading", { name: /Can Kaya/ })).toBeTruthy();
  });

  test("the words are the program's", async () => {
    render(
      wrap(
        <CommercialDocumentTextsProvider
          texts={{ fields: { party_name: "Hasta" } }}
        >
          <SalesInvoicePage id="i1" port={portOf(ROW)} onBack={vi.fn()} />
        </CommercialDocumentTextsProvider>
      )
    );
    await settle();
    expect(screen.getByText("Hasta")).toBeTruthy();
    expect(screen.queryByText("Müşteri")).toBeNull();
  });
});

describe("the e-Belge part", () => {
  test("the printout and the file on their way take no second press", async () => {
    const port = portOf(ROW);
    port.print.mockReturnValue(new Promise(() => undefined));
    port.saveFile.mockReturnValue(new Promise(() => undefined));
    await show({}, {}, port);
    for (const name of ["Yazdır", "e-Fatura XML olarak kaydet"]) {
      const press = () =>
        fireEvent.click(screen.getByRole("button", { name: new RegExp(name) }));
      press();
      press();
    }
    expect(port.print).toHaveBeenCalledTimes(1);
    expect(port.saveFile).toHaveBeenCalledTimes(1);
  });

  const texts = COMMERCIAL_DOCUMENT_TEXTS.eDocumentCard;

  test("saves the file and says how it went", async () => {
    const { port } = await show();
    const save = () => choose("e-Fatura XML olarak kaydet");
    await save();
    expect(screen.getByText("SFT.xml kaydedildi.")).toBeTruthy();
    port.saveFile.mockResolvedValueOnce({ fileName: null, error: null });
    await save();
    port.saveFile.mockResolvedValueOnce({
      fileName: null,
      error: "Diskte yer kalmadı.",
    });
    await save();
    expect(screen.getByText("Diskte yer kalmadı.")).toBeTruthy();
    port.saveFile.mockRejectedValueOnce(new Error("EPERM"));
    await save();
    expect(screen.getByText(texts.saveFailed)).toBeTruthy();
  });

  test("what is missing is listed and the file waits for it", async () => {
    const issues = [
      { code: "SUPPLIER_TAX_NUMBER", field: "supplier.taxNumber" },
      { code: "SUPPLIER_NAME", field: "supplier.name" },
      { code: "SUPPLIER_TAX_OFFICE", field: "supplier.taxOffice" },
      { code: "SUPPLIER_ADDRESS", field: "supplier.city" },
      { code: "BUYER_PERSON", field: "buyer.firstName" },
      { code: "BUYER_FOREIGN", field: "buyer", message: "Yurt dışı." },
      { code: "LINE_UNIT", field: "lines", message: "1. satır: birimi yok." },
    ] as unknown as SalesInvoiceCheck["issues"];
    const port = portOf(ROW);
    port.check.mockResolvedValue({ ...CHECK, kind: "efatura", issues });
    await show({}, {}, port);
    const list = within(screen.getByTestId("e-invoice-issues"));
    expect(
      list.getAllByRole("listitem").map(({ textContent }) => textContent)
    ).toEqual([
      "Firma bilgisi eksik ya da hatalı: vergi ya da T.C. kimlik numarası, ad ya da unvan, vergi dairesi, ilçe ve il.",
      "Müşteri bilgisi eksik ya da hatalı: ad ve soyad.",
      "Yurt dışı.",
      "1. satır: birimi yok.",
    ]);
    expect(list.queryByRole("button")).toBeNull();
    expect(screen.queryByTestId("e-archive-portal-open")).toBeNull();
    await choose("e-Fatura XML olarak kaydet");
    expect(port.saveFile).not.toHaveBeenCalled();
    expect(await accessibilityViolations()).toEqual([]);
  });

  test("a draft says it before it is issued, with the way to the company's details", async () => {
    const port = portOf({ ...ROW, status: "draft", number: null });
    port.check.mockResolvedValue({
      ...CHECK,
      issues: [
        {
          code: "SUPPLIER_NAME",
          field: "supplier.name",
          line: null,
          message: "",
        },
      ],
    });
    const onOpenCompany = vi.fn();
    const { unmount } = await show({}, { onOpenCompany }, port);
    const alert = within(screen.getByTestId("draft-issues"));
    expect(alert.getByText("Faturayı kesmeden önce tamamlayın")).toBeTruthy();
    expect(
      alert.getByText("Firma bilgisi eksik ya da hatalı: ad ya da unvan.")
    ).toBeTruthy();
    await press("Firma bilgilerini aç");
    expect(onOpenCompany).toHaveBeenCalled();
    unmount();
    port.check.mockResolvedValue(CHECK);
    await show({}, {}, port);
    expect(screen.queryByTestId("draft-issues")).toBeNull();
  });

  test("the program's note is said on a draft only and stops nothing", async () => {
    const draft = { status: "draft" as const, number: null };
    const sentence = "Yılmaz Ltd. e-Fatura mükellefi.";
    const issue = vi.fn(() => Promise.resolve());
    const port = { ...portOf({ ...ROW, ...draft }), issue };
    const { unmount } = await show(draft, { note: () => sentence }, port);
    expect(screen.getByTestId("draft-note").textContent).toBe(sentence);
    expect(button("Faturayı kes")).toHaveProperty("disabled", false);
    unmount();
    const { unmount: next } = await show(draft, { note: () => null }, port);
    expect(screen.queryByTestId("draft-note")).toBeNull();
    next();
    await show({}, { note: () => sentence });
    expect(screen.queryByTestId("draft-note")).toBeNull();
  });

  test("the part is closed until an e-document is recorded", async () => {
    const isClosed = () =>
      screen.getByTestId("e-document-card").closest("details")?.open === false;
    const { unmount } = await show();
    expect(isClosed()).toBe(true);
    unmount();
    for (const recorded of [
      { eDocumentNumber: "GIB2026000000009" },
      { eDocumentUuid: CHECK.uuid, kind: "efatura" as const },
    ]) {
      const port = portOf(ROW);
      port.check.mockResolvedValue({ ...CHECK, ...recorded });
      const page = await show({}, {}, port);
      expect(isClosed()).toBe(false);
      expect(screen.queryByTestId("e-archive-portal-open") === null).toBe(
        "kind" in recorded
      );
      page.unmount();
    }
  });

  test("a failed check is said and tried again", async () => {
    const port = portOf(ROW);
    port.check.mockRejectedValueOnce(new Error("x"));
    await show({}, {}, port);
    expect(screen.getByText(texts.loadFailed)).toBeTruthy();
    await press("Yeniden dene");
    expect(screen.getByTestId("e-invoice-help")).toBeTruthy();
  });

  test("the portal's form is copied value by value, then the number is written", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { port } = await show();
    await press(texts.portal);
    const dialog = within(screen.getByTestId("e-archive-portal"));
    // Every field some line has is a column, in the portal's order.
    expect(
      dialog.getAllByRole("columnheader").map((each) => each.textContent)
    ).toEqual(["DESCRIPTION", "DISCOUNT", "VATRATE", "SPECIALVATBASE"]);
    expect(await accessibilityViolations()).toEqual([]);
    fireEvent.click(dialog.getByRole("button", { name: "PAYABLE kopyala" }));
    await settle();
    expect(writeText).toHaveBeenCalledWith("480,00");
    expect(screen.getByText("PAYABLE kopyalandı.")).toBeTruthy();
    // An empty value has nothing to copy.
    expect(dialog.queryByRole("button", { name: "TIME kopyala" })).toBeNull();
    writeText.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(dialog.getByRole("button", { name: "DATE kopyala" }));
    await settle();
    expect(screen.getByText(/Kopyalanamadı/)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Numarayı yaz" }));
    await settle();
    // The portal gives its own number: nothing is suggested.
    expect(screen.getByLabelText<HTMLInputElement>("e-Belge no").value).toBe(
      ""
    );
    fireEvent.change(screen.getByLabelText("e-Belge no"), {
      target: { value: "GIB2026000000001" },
    });
    await press("Kaydet");
    expect(port.recordEDocument).toHaveBeenCalledWith("i1", {
      number: "GIB2026000000001",
      uuid: null,
    });
    expect(screen.queryByTestId("e-document")).toBeNull();
    expect(port.get).toHaveBeenCalledTimes(2);
    expect(port.check).toHaveBeenCalledTimes(2);
  });

  test("the portal's form says what is missing, and a failure is tried again", async () => {
    const port = portOf(ROW);
    port.portal.mockRejectedValueOnce(refused()).mockResolvedValue({
      issues: [
        { code: "NOT_FINAL", field: "status", message: "Ad eksik." },
      ] as never,
      invoice: [],
      buyer: [],
      lines: [],
      totals: [],
      note: null,
    });
    await show({}, {}, port);
    await press(texts.portal);
    const dialog = within(screen.getByTestId("e-archive-portal"));
    expect(dialog.getByText("Fatura kilitli.")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Yeniden dene" }));
    await settle();
    expect(dialog.getByText("Ad eksik.")).toBeTruthy();
    expect(dialog.queryByText("Toplamlar")).toBeNull();
    fireEvent.click(dialog.getAllByRole("button", { name: "Kapat" })[0]!);
    await waitFor(() => {
      expect(screen.queryByTestId("e-archive-portal")).toBeNull();
    });
  });

  test("the portal's form without a note has no Not part", async () => {
    const port = portOf(ROW);
    port.portal.mockResolvedValue({ ...SHEET, note: null });
    await show({}, {}, port);
    await press(texts.portal);
    const dialog = within(screen.getByTestId("e-archive-portal"));
    expect(dialog.queryByRole("heading", { name: "Not" })).toBeNull();
  });

  test("the e-document's numbers start from the file's; a refusal stands by its field", async () => {
    const { port } = await show();
    await choose(texts.record);
    const number = screen.getByLabelText<HTMLInputElement>("e-Belge no");
    const uuid = screen.getByLabelText<HTMLInputElement>("ETTN");
    expect([number.value, uuid.value]).toEqual([CHECK.number, CHECK.uuid]);
    port.recordEDocument
      .mockRejectedValueOnce(
        refused([{ field: "number", message: "16 karakter yazın." }])
      )
      .mockRejectedValueOnce(
        refused([{ field: "uuid", message: "36 karakter yazın." }])
      )
      .mockRejectedValueOnce(new Error("boom"));
    fireEvent.change(number, { target: { value: " " } });
    fireEvent.change(uuid, { target: { value: "abc" } });
    await press("Kaydet");
    expect(port.recordEDocument).toHaveBeenLastCalledWith("i1", {
      number: null,
      uuid: "abc",
    });
    expect(screen.getByText("16 karakter yazın.")).toBeTruthy();
    expect(screen.queryByText("Fatura kilitli.")).toBeNull();
    await press("Kaydet");
    expect(screen.getByText("36 karakter yazın.")).toBeTruthy();
    await press("Kaydet");
    expect(
      screen.getByText(COMMERCIAL_DOCUMENT_TEXTS.eDocumentDialog.failed)
    ).toBeTruthy();
    expect(await accessibilityViolations()).toEqual([]);
  });

  test("a recorded e-document is shown, and is what the dialog starts from", async () => {
    const port = portOf(ROW);
    port.check.mockResolvedValue({
      ...CHECK,
      number: null,
      eDocumentNumber: "GIB2026000000007",
      eDocumentUuid: CHECK.uuid,
    });
    await show({}, {}, port);
    expect(screen.getByText("GIB2026000000007")).toBeTruthy();
    await choose(texts.record);
    expect(screen.getByLabelText<HTMLInputElement>("e-Belge no").value).toBe(
      "GIB2026000000007"
    );
    await press("Vazgeç");
    expect(screen.queryByTestId("e-document")).toBeNull();
  });
});
