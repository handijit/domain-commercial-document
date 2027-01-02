import { AppKitProvider } from "@handijitcom/app-kit/react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef, useState } from "react";
import type { ReactElement } from "react";
import { describe, expect, test, vi } from "vitest";

import { BUILT_IN_DOCUMENT_TYPES } from "../../lib/index";
import type {
  DocumentTypeDefinition,
  DraftInput,
  LineInput,
} from "../../lib/index";
import {
  CommercialDocumentEditor,
  CommercialDocumentTextsProvider,
  EDITOR_COLUMNS,
  columnOf,
  documentTotals,
  useCommercialDocumentTexts,
} from "../../lib/react";
import type {
  CommercialDocumentEditorHandle,
  CommercialDocumentEditorProps,
} from "../../lib/react";
import { choose, accessibilityViolations } from "../support/dom";
import { p, pct, q } from "../support/units";

const invoiceType = BUILT_IN_DOCUMENT_TYPES.find(
  (each) => each.id === "sales_invoice"
) as DocumentTypeDefinition;

const START: DraftInput = {
  type: "sales_invoice",
  date: "2026-11-10",
  accountId: "a1",
  party: { name: "Ada" },
  lines: [
    {
      id: "l1",
      description: "Vida",
      quantity: q(2),
      unitCode: "C62",
      unitPrice: p(100),
      vatRate: pct(20),
      discountRates: [pct(10)],
    },
  ],
};

/** The editor over a draft it holds, as a host would. */
const Host = (
  props: Partial<CommercialDocumentEditorProps> & {
    start?: DraftInput;
    seen?: (value: DraftInput) => void;
  }
): ReactElement => {
  const { start = START, seen, ...rest } = props;
  const [value, setValue] = useState(start);
  return (
    <AppKitProvider>
      <CommercialDocumentEditor
        value={value}
        onChange={(next) => {
          seen?.(next);
          setValue(next);
        }}
        type={invoiceType}
        {...rest}
      />
    </AppKitProvider>
  );
};

const cell = (row: number, column: number): HTMLElement =>
  document.querySelector(
    `[data-cell="${String(row)}:${String(column)}"]`
  ) as HTMLElement;

/** Types a value into a grid cell and commits it with Tab; the grid hands it on a tick later. */
const type = async (
  row: number,
  column: number,
  text: string
): Promise<void> => {
  const target = cell(row, column);
  fireEvent.click(target);
  fireEvent.keyDown(target, { key: "F2" });
  const input = target.querySelector("input") as HTMLInputElement;
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Tab" });
  await act(async () => {
    await Promise.resolve();
  });
};

describe("the document editor", () => {
  test("shows the lines, the live totals and that the draft is ready; accessible", async () => {
    const onSubmit = vi.fn();
    // The program puts the editor in its page's main landmark.
    render(
      <main>
        <Host onSubmit={onSubmit} />
      </main>
    );
    expect(
      screen.getByRole("heading", { name: "Satış faturası" })
    ).toBeTruthy();
    expect(await screen.findByText("Belge kesinleşmeye hazır.")).toBeTruthy();
    expect(screen.getByText("Genel toplam")).toBeTruthy();
    // The rate is in the breakdown and in the VAT's own table, on no line.
    expect(screen.getByText(/^KDV %/)).toBeTruthy();
    expect(screen.getByRole("region", { name: "KDV" })).toBeTruthy();
    expect(await accessibilityViolations()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /Kaydet/ }));
    expect(onSubmit).toHaveBeenCalledWith(START);
  });

  test("a line has no VAT of its own to type, and its amount is before it", () => {
    render(<Host />);
    expect(EDITOR_COLUMNS).toEqual([
      "description",
      "quantity",
      "unitCode",
      "unitPrice",
      "discount",
    ]);
    // Two at 100 with 10 % off.
    expect(cell(0, 5).textContent).toBe("180,00 TL");
    expect(cell(0, 6).textContent).toBe("Sil");
  });

  test("a line added has the program's VAT rate, then the one chosen at the end", async () => {
    const seen = vi.fn();
    render(
      <Host
        seen={seen}
        start={{ ...START, lines: [] }}
        defaultVatRate={pct(10)}
        rateOf={() => null}
      />
    );
    const add = () =>
      fireEvent.click(
        screen.getAllByRole("button", { name: /Satır ekle/ })[0] as HTMLElement
      );
    add();
    expect(seen.mock.lastCall?.[0].lines[0].vatRate).toBe(pct(10));
    await choose("Kartsız satırların KDV oranı", "%1");
    add();
    expect(
      seen.mock.lastCall?.[0].lines.map((line: LineInput) => line.vatRate)
    ).toEqual([pct(1), pct(1)]);
  });

  test("an issue of the VAT takes the user to the choice at the end", async () => {
    render(
      <Host
        onSubmit={() => undefined}
        start={{
          ...START,
          lines: [{ ...START.lines?.[0], vatRate: pct(0) } as LineInput],
        }}
      />
    );
    const issues = await screen.findByRole("region", {
      name: "Düzeltilecekler",
    });
    fireEvent.click(within(issues).getAllByRole("button")[0] as HTMLElement);
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", { name: /KDV istisnası/ })
    );
  });

  test("a page with the submit button submits by the ref, checked all the same", () => {
    const [onSaveDraft, onSubmit] = [vi.fn(), vi.fn()];
    const editor = createRef<CommercialDocumentEditorHandle>();
    const pressSubmit = () =>
      fireEvent.keyDown(screen.getByRole("button", { name: /Taslağı/ }), {
        key: "Enter",
        ctrlKey: true,
      });
    const props = { ref: editor, isSubmitHidden: true, onSaveDraft, onSubmit };
    const { unmount } = render(
      <Host {...props} start={{ ...START, lines: [] }} />
    );
    expect(screen.queryByRole("button", { name: /^Kaydet/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Taslağı kaydet/ })).toBeTruthy();
    act(() => {
      void editor.current?.submit();
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Düzeltilecekler")).toBeTruthy();
    unmount();
    const ready = render(<Host {...props} />);
    act(() => {
      void editor.current?.submit();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    pressSubmit();
    expect(onSubmit).toHaveBeenCalledTimes(2);
    ready.unmount();
    // A final document is not submitted by its shortcut either.
    render(<Host {...props} isFinal />);
    pressSubmit();
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  test("a draft kept with its issues, issued in its own words, lines added by the host's form", () => {
    const [onSaveDraft, onSubmit] = [vi.fn(), vi.fn()];
    const start = { ...START, lines: [] };
    render(
      <Host
        start={start}
        onSaveDraft={onSaveDraft}
        onSubmit={onSubmit}
        submitLabel="Faturayı kes"
        addForm={<p>Ürün seçin</p>}
      />
    );
    expect(screen.getByText("Ürün seçin")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Satır ekle/ })).toBeNull();
    // An unfinished draft is no mistake: nothing is missing until it is issued.
    expect(screen.queryByText("Düzeltilecekler")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Taslağı kaydet/ }));
    expect(onSaveDraft).toHaveBeenCalledWith(start);
    fireEvent.click(screen.getByRole("button", { name: /Faturayı kes/ }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Düzeltilecekler")).toBeTruthy();
  });

  test.each([
    [1, "-5", "Eksi değer girilemez."],
    [3, "-300", "Eksi değer girilemez."],
    [1, "900000000000", "Bu sayı çok büyük."],
    [4, "150", "İskonto 0 ile 100 arasında olmalı."],
    [4, "-10", "İskonto 0 ile 100 arasında olmalı."],
  ])(
    "a value no document takes is refused in its cell, and the invoice stays: column %i, %s",
    async (column, text, message) => {
      const seen = vi.fn();
      const lines = [START.lines[0], START.lines[0]].map((line, index) => ({
        ...(line as LineInput),
        id: `l${String(index)}`,
      }));
      render(<Host seen={seen} start={{ ...START, lines }} />);
      await type(0, column, text);
      expect(await screen.findByText(new RegExp(message))).toBeTruthy();
      expect(seen).not.toHaveBeenCalled();
      expect(cell(0, 5).textContent).toBe("180,00 TL");
    }
  );

  test("a line is removed by its button; a final document has none", () => {
    const seen = vi.fn();
    const lines = [
      START.lines[0] as LineInput,
      { ...(START.lines[0] as LineInput), id: "l2", description: "Somun" },
    ];
    const { unmount } = render(
      <Host seen={seen} start={{ ...START, lines }} />
    );
    fireEvent.click(screen.getByRole("button", { name: "1. satırı sil" }));
    expect(
      seen.mock.lastCall?.[0].lines.map((line: LineInput) => line.id)
    ).toEqual(["l2"]);
    unmount();
    render(<Host isFinal />);
    expect(screen.queryByRole("button", { name: /satırı sil/ })).toBeNull();
  });

  test("cells edited from the keyboard; a cell that is no number refused", async () => {
    const seen = vi.fn();
    render(<Host seen={seen} />);
    await type(0, 1, "3");
    expect(seen.mock.lastCall?.[0].lines[0].quantity).toBe(q(3));
    await type(0, 0, "Somun");
    await type(0, 2, "kgm");
    await type(0, 3, "12,5");
    await type(0, 4, "");
    expect(seen.mock.lastCall?.[0].lines[0]).toMatchObject({
      description: "Somun",
      unitCode: "KGM",
      unitPrice: p(12.5),
      discountRates: [],
    });
    // A unit goes by its name; one the texts do not name stays the code it is typed as.
    expect(cell(0, 2).textContent).toContain("kg");
    await type(0, 2, "Adet");
    expect(seen.mock.lastCall?.[0].lines[0].unitCode).toBe("C62");
    await type(0, 2, "zz");
    expect(cell(0, 2).textContent).toContain("ZZ");
    await type(0, 4, "5");
    await type(0, 2, "");
    expect(seen.mock.lastCall?.[0].lines[0]).toMatchObject({
      discountRates: [pct(5)],
      unitCode: null,
    });
    await type(0, 1, "abc");
    expect(await screen.findByText(/Sayı girin/)).toBeTruthy();
  });

  test("lines added and removed; issues take the user to the cell or the header", async () => {
    const onHeaderIssue = vi.fn();
    const onSubmit = vi.fn();
    render(
      <Host
        start={{ ...START, party: null, lines: [] }}
        onHeaderIssue={onHeaderIssue}
        onSubmit={onSubmit}
        title="Fatura"
        header={<p>Başlık</p>}
        problem="Kaydedilemedi."
      />
    );
    expect(screen.getByText("Başlık")).toBeTruthy();
    expect(screen.getByText("Kaydedilemedi.")).toBeTruthy();
    fireEvent.click(
      screen.getAllByRole("button", { name: /Satır ekle/ })[0] as HTMLElement
    );
    expect(
      await screen.findByText(/1\. satır: Satıra bir açıklama girin\./)
    ).toBeTruthy();
    const issues = screen.getByRole("region", { name: "Düzeltilecekler" });
    fireEvent.click(
      within(issues).getAllByRole("button", {
        name: /1\. satır/,
      })[0] as HTMLElement
    );
    expect(document.activeElement).toBe(cell(0, 0));
    fireEvent.click(within(issues).getByRole("button", { name: /unvan/ }));
    expect(onHeaderIssue).toHaveBeenCalledWith(
      expect.objectContaining({ code: "PARTY_REQUIRED" })
    );
    fireEvent.click(screen.getByRole("button", { name: /Kaydet/ }));
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Satır ekle/ }));
    expect(document.querySelectorAll('[data-cell$=":0"]')).toHaveLength(2);
    fireEvent.click(cell(1, 0));
    fireEvent.keyDown(cell(1, 0), { key: "Backspace", ctrlKey: true });
    expect(document.querySelectorAll('[data-cell$=":0"]')).toHaveLength(1);
  });

  test("a document without a line leads to where one is added", async () => {
    const onHeaderIssue = vi.fn();
    const empty = { ...START, lines: [] };
    const missing = () =>
      within(screen.getByRole("region", { name: "Düzeltilecekler" })).getByRole(
        "button",
        { name: /en az bir satır/ }
      );
    const opened = vi.fn();
    const { unmount } = render(
      <Host
        start={empty}
        onHeaderIssue={onHeaderIssue}
        addForm={<input aria-label="Ürün ara" onClick={opened} />}
      />
    );
    fireEvent.click(missing());
    expect(document.activeElement).toBe(screen.getByLabelText("Ürün ara"));
    expect(opened).toHaveBeenCalledOnce();
    unmount();
    // Without a form of the host's a line is added, as "Satır ekle" does.
    render(<Host start={empty} onHeaderIssue={onHeaderIssue} />);
    fireEvent.click(missing());
    expect(
      await screen.findByText(/1\. satır: Satıra bir açıklama/)
    ).toBeTruthy();
    expect(onHeaderIssue).not.toHaveBeenCalled();
  });

  /** A handler whose answer comes when the test says so. */
  const waiting = () => {
    const answers: (() => void)[] = [];
    const handler = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          answers.push(resolve);
        })
    );
    const answer = (): Promise<void> =>
      act(async () => {
        answers.shift()?.();
        await Promise.resolve();
      });
    return { handler, answer };
  };
  const button = (name: RegExp) =>
    screen.getByRole<HTMLButtonElement>("button", { name });

  test("a draft or an invoice on its way takes no second press, nor does the other button", async () => {
    const [draft, invoice] = [waiting(), waiting()];
    render(
      <Host
        onSaveDraft={draft.handler}
        onSubmit={invoice.handler}
        submitLabel="Faturayı kes"
      />
    );
    fireEvent.click(button(/Faturayı kes/));
    expect(button(/Faturayı kes/).getAttribute("aria-busy")).toBe("true");
    expect(button(/Taslağı kaydet/).disabled).toBe(true);
    fireEvent.click(button(/Faturayı kes/));
    fireEvent.click(button(/Taslağı kaydet/));
    // The keys go through the same lock.
    fireEvent.keyDown(cell(0, 0), { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(cell(0, 0), { key: "s", ctrlKey: true });
    expect(invoice.handler).toHaveBeenCalledTimes(1);
    expect(draft.handler).not.toHaveBeenCalled();
    await invoice.answer();
    expect(button(/Faturayı kes/).getAttribute("aria-busy")).not.toBe("true");

    fireEvent.click(button(/Taslağı kaydet/));
    expect(button(/Taslağı kaydet/).getAttribute("aria-busy")).toBe("true");
    expect(button(/Faturayı kes/).disabled).toBe(true);
    fireEvent.click(button(/Taslağı kaydet/));
    fireEvent.click(button(/Faturayı kes/));
    expect(draft.handler).toHaveBeenCalledTimes(1);
    expect(invoice.handler).toHaveBeenCalledTimes(1);
    await draft.answer();
    fireEvent.click(button(/Faturayı kes/));
    expect(invoice.handler).toHaveBeenCalledTimes(2);
    await invoice.answer();
  });

  test("a page's own button waits for the same answer and shares the lock", async () => {
    const [draft, invoice] = [waiting(), waiting()];
    const editor = createRef<CommercialDocumentEditorHandle>();
    render(
      <Host
        ref={editor}
        isSubmitHidden
        onSaveDraft={draft.handler}
        onSubmit={invoice.handler}
      />
    );
    let first: unknown;
    act(() => {
      first = editor.current?.submit();
    });
    expect(first).toBeInstanceOf(Promise);
    expect(button(/Taslağı kaydet/).disabled).toBe(true);
    expect(editor.current?.submit()).toBeUndefined();
    expect(invoice.handler).toHaveBeenCalledTimes(1);
    await invoice.answer();
    await first;
    expect(button(/Taslağı kaydet/).disabled).toBe(false);
  });

  test("lines the host adds or removes keep their keys; without a type or a submit", async () => {
    const Outer = (): ReactElement => {
      const [value, setValue] = useState<DraftInput>({ ...START, lines: [] });
      return (
        <AppKitProvider>
          <button
            type="button"
            onClick={() =>
              setValue((v) => ({
                ...v,
                lines: [...v.lines, { quantity: q(1) }],
              }))
            }
          >
            ekle
          </button>
          <button
            type="button"
            onClick={() => setValue((v) => ({ ...v, lines: v.lines.slice(1) }))}
          >
            çıkar
          </button>
          <CommercialDocumentEditor
            value={value}
            onChange={setValue}
            type={null}
          />
        </AppKitProvider>
      );
    };
    render(<Outer />);
    fireEvent.click(screen.getByText("ekle"));
    fireEvent.click(screen.getByText("ekle"));
    expect(document.querySelectorAll('[data-cell$=":0"]')).toHaveLength(2);
    fireEvent.click(screen.getByText("çıkar"));
    expect(document.querySelectorAll('[data-cell$=":0"]')).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Kaydet/ })).toBeNull();
    expect(await screen.findByText(/Belge türü tanınmıyor/)).toBeTruthy();
    await type(0, 4, "");
    expect(cell(0, 4).textContent).toBe("");
    await type(0, 4, "5");
    expect(cell(0, 4).textContent).toContain("5");
    await type(0, 2, "");
    await type(0, 0, "Yeni");
    expect(cell(0, 0).textContent).toBe("Yeni");
  });

  test("a foreign draft's totals with its lira payable and withholding; the program's words", async () => {
    const texts = useCommercialDocumentTexts;
    void texts;
    render(
      <CommercialDocumentTextsProvider texts={{ editor: { submit: "Sakla" } }}>
        <Host
          onSubmit={() => undefined}
          start={{
            ...START,
            currency: "USD",
            rate: 35_000_000 as never,
            lines: [
              {
                description: "Hizmet",
                quantity: q(1),
                unitPrice: p(100),
                vatRate: pct(20),
                withholding: { code: "616", numerator: 5, denominator: 10 },
                discountAmount: 100 as never,
              },
            ],
          }}
        />
      </CommercialDocumentTextsProvider>
    );
    expect(await screen.findByText("Ödenecek tutar")).toBeTruthy();
    expect(screen.getByText("TL karşılığı")).toBeTruthy();
    expect(screen.getByText(/\(5\/10\)/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Sakla/ })).toBeTruthy();
  });

  test("a sector's type is named by its label", () => {
    const sector = { ...invoiceType, id: "hakedis", label: "Hakediş" };
    render(<Host type={sector} />);
    expect(screen.getByRole("heading", { name: "Hakediş" })).toBeTruthy();
  });

  test("the column of an issue's field; totals as a list", () => {
    expect(
      [
        "lines[0].discountAmount",
        "discountRates",
        "exemptionCode",
        "quantity",
        "note",
      ].map(columnOf)
    ).toEqual(["discount", "discount", null, "quantity", "description"]);
    act(() => undefined);
  });
});

void documentTotals;
