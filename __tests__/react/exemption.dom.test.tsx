import { ProgramRefusalError } from "@handijitcom/app-kit";
import { AppKitProvider } from "@handijitcom/app-kit/react";
import { ToastHub } from "@handijitcom/ui";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { EXEMPTION_OPTIONS, untaxedLines } from "../../lib/index";
import {
  ExemptionDialog,
  ExemptionField,
  SalesInvoicePage,
} from "../../lib/react";
import type { SalesInvoicePort, SalesInvoiceRow } from "../../lib/react";
import { accessibilityViolations } from "../support/dom";
import { pct, tl } from "../support/units";

const [FIRST, SECOND] = EXEMPTION_OPTIONS as unknown as [
  { value: string; label: string },
  { value: string; label: string },
];
const DIALOG = "invoice-exemption-dialog";

const untaxed = (...codes: (string | null)[]) =>
  untaxedLines(
    codes.map((exemptionCode, index) => ({
      id: `l${String(index + 1)}`,
      description: `Hizmet ${String(index + 1)}`,
      vatRate: pct(0),
      exemptionCode,
    }))
  );
const DRAFT: SalesInvoiceRow = {
  id: "i1",
  document_type: "sales_invoice",
  number: null,
  date: "2026-12-18",
  due_date: null,
  account: "a1",
  party_name: "Ayşe Yılmaz",
  status: "draft",
  currency: "TRY",
  subtotal: tl(400),
  vat_total: tl(0),
  withholding_total: tl(0),
  payable: tl(400),
  open_amount: null,
  note: null,
  e_document_number: null,
};
const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
const refused = (fields: { field: string; message: string }[]) =>
  new ProgramRefusalError({
    ok: false,
    code: "INVALID",
    message: "Fatura kilitli.",
    fields,
  } as never);

const show = async (row: Partial<SalesInvoiceRow>, canExempt = true) => {
  const port = {
    get: vi.fn<SalesInvoicePort["get"]>(() =>
      Promise.resolve({ ...DRAFT, ...row })
    ),
    print: vi.fn<SalesInvoicePort["print"]>(),
    issue: vi.fn<NonNullable<SalesInvoicePort["issue"]>>(() =>
      Promise.resolve()
    ),
    ...(canExempt
      ? {
          exempt: vi.fn<NonNullable<SalesInvoicePort["exempt"]>>(() =>
            Promise.resolve()
          ),
        }
      : {}),
  };
  const nextStep = vi.fn(() => null);
  render(
    <AppKitProvider>
      <ToastHub />
      <main>
        <SalesInvoicePage
          id="i1"
          eInvoice={false}
          port={port}
          onBack={vi.fn()}
          nextStep={nextStep}
        />
      </main>
    </AppKitProvider>
  );
  await settle();
  return { port, nextStep };
};
/** The last button of the name: the dialog's, once it is open over the page. */
const press = async (name: string) => {
  fireEvent.click(
    screen.getAllByRole("button", { name }).at(-1) as HTMLElement
  );
  await settle();
};
const choose = async (label: string) => {
  fireEvent.click(screen.getByRole("combobox", { name: /KDV istisna kodu/u }));
  await settle();
  fireEvent.click(await screen.findByRole("option", { name: label }));
  await settle();
};
const openExemption = async () => {
  await press("Diğer işlemler");
  fireEvent.click(screen.getByRole("menuitem", { name: "KDV istisna kodu" }));
  await settle();
};

test("issuing asks once for the lines without a code, and goes on with it", async () => {
  const { port } = await show({ untaxed: untaxed(null, FIRST.value, null) });
  await press("Faturayı kes");
  const dialog = screen.getByTestId(DIALOG);
  expect(dialog.textContent).toContain("nedeni yazılmamış 2 satıra yazılır.");
  expect(dialog.textContent).not.toContain(FIRST.label);
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  expect(await accessibilityViolations(dialog)).toEqual([]);
  await press("Faturayı kes");
  expect(dialog.textContent).toContain("KDV istisna kodunu seçin.");
  expect(port.issue).not.toHaveBeenCalled();
  await choose(SECOND.label);
  port.issue.mockRejectedValueOnce(
    refused([{ field: "exemption", message: "Kod geçersiz." }])
  );
  await press("Faturayı kes");
  expect(dialog.textContent).toContain("Kod geçersiz.");
  port.issue.mockRejectedValueOnce(refused([]));
  await press("Faturayı kes");
  expect(dialog.textContent).toContain("Fatura kilitli.");
  await press("Faturayı kes");
  expect(port.issue).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "i1" }),
    SECOND.value
  );
  expect(screen.queryByTestId(DIALOG)).toBeNull();
  expect(screen.getAllByText("Fatura kesildi.")).not.toEqual([]);
  expect(port.get).toHaveBeenCalledTimes(2);
});

test.each([untaxed(), untaxed(FIRST.value), undefined])(
  "nothing is asked when every line says it",
  async (lines) => {
    const { port, nextStep } = await show(
      lines === undefined ? {} : { untaxed: lines }
    );
    port.issue.mockRejectedValueOnce(refused([]));
    await press("Faturayı kes");
    expect(screen.getAllByText("Fatura kilitli.")).not.toEqual([]);
    await press("Faturayı kes");
    expect(port.issue).toHaveBeenLastCalledWith(expect.anything(), null);
    expect(screen.queryByTestId(DIALOG)).toBeNull();
    expect(nextStep).not.toHaveBeenCalled();
  }
);

test("a draft's lines take their codes one by one", async () => {
  const { port } = await show({
    untaxed: untaxed(FIRST.value, null, null),
  });
  await openExemption();
  const checks = () =>
    screen.getAllByRole<HTMLInputElement>("checkbox").map((box) => box.checked);
  // Those that wait are chosen; the one that says it is there with its code.
  expect(checks()).toEqual([false, true, true]);
  expect(
    screen.getByRole("checkbox", { name: `Hizmet 1 · ${FIRST.value}` })
  ).toBeTruthy();
  await choose(SECOND.label);
  const tick = (name: RegExp) => {
    fireEvent.click(screen.getByRole("checkbox", { name }));
  };
  tick(/^Hizmet 2/u);
  tick(/^Hizmet 3/u);
  await press("Kaydet");
  expect(screen.getByTestId(DIALOG).textContent).toContain(
    "En az bir satır seçin."
  );
  expect(port.exempt).not.toHaveBeenCalled();
  tick(/^Hizmet 1/u);
  await press("Kaydet");
  expect(port.exempt).toHaveBeenCalledWith(
    expect.objectContaining({ id: "i1" }),
    SECOND.value,
    ["l1"]
  );
  expect(screen.getByText("KDV istisna kodu yazıldı.")).toBeTruthy();
});

test("one wrong code is opened as it is, over its lines", async () => {
  await show({ untaxed: untaxed(FIRST.value) });
  await openExemption();
  expect(
    within(screen.getByTestId(DIALOG)).getByRole<HTMLInputElement>("combobox")
      .value
  ).toContain(FIRST.label);
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  await press("Vazgeç");
  expect(screen.queryByTestId(DIALOG)).toBeNull();
});

test("the code's own action is offered only where it can be written", async () => {
  await show({ untaxed: untaxed(null) }, false);
  expect(screen.queryByText("KDV istisna kodu")).toBeNull();
});

test("a form that invoices as it saves asks in itself, only when it has to", () => {
  const field = (lines: ReturnType<typeof untaxed>) =>
    render(
      <ExemptionField
        untaxed={lines}
        value={null}
        onChange={vi.fn()}
        error="Seçin."
      />
    ).container.textContent;
  expect(field(untaxed(FIRST.value))).toBe("");
  expect(field(untaxed(null))).toContain("KDV istisna kodu");
});

test("several invoices that are not kept yet are asked together", async () => {
  const onSubmit = vi.fn(() => Promise.resolve());
  const onDone = vi.fn();
  render(
    <AppKitProvider>
      <ToastHub />
      <ExemptionDialog
        untaxed={untaxedLines([{}, {}, { vatRate: pct(20) }])}
        submitLabel="Faturaları kes"
        savedMessage="Faturalar kesildi."
        onSubmit={onSubmit}
        onClose={vi.fn()}
        onDone={onDone}
      />
    </AppKitProvider>
  );
  await settle();
  await choose(FIRST.label);
  await press("Faturaları kes");
  expect(onSubmit).toHaveBeenCalledWith(FIRST.value, []);
  expect(onDone).toHaveBeenCalledOnce();
});
