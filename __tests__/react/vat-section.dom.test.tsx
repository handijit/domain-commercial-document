import { AppKitProvider } from "@handijitcom/app-kit/react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { ReactElement } from "react";
import { describe, expect, test, vi } from "vitest";

import type { CalculationInput, LineInput } from "../../lib/index";
import { VatSection } from "../../lib/react";
import type { VatSectionProps } from "../../lib/react";
import { choose, settle, accessibilityViolations } from "../support/dom";
import { p, pct, q, tl } from "../support/units";

const card = (id: string, extra: Partial<LineInput> = {}): LineInput => ({
  item: { type: "product.item", id },
  quantity: q(1),
  unitPrice: p(100),
  vatRate: pct(20),
  ...extra,
});
const free = (extra: Partial<LineInput> = {}): LineInput => ({
  description: "Nakliye",
  quantity: q(1),
  unitPrice: p(50),
  vatRate: pct(20),
  ...extra,
});

/** The section on a screen of the program's own, which holds the draft. */
const Host = ({
  lines,
  start = {},
  seen,
  ...rest
}: Partial<VatSectionProps<CalculationInput>> & {
  lines: LineInput[];
  start?: Partial<CalculationInput>;
  seen?: (value: CalculationInput) => void;
}): ReactElement => {
  const [value, setValue] = useState<CalculationInput>({
    date: "2026-12-24",
    lines,
    ...start,
  });
  return (
    <AppKitProvider>
      <main>
        <VatSection
          value={value}
          onChange={(next) => {
            seen?.(next);
            setValue(next);
          }}
          defaultVatRate={pct(20)}
          {...rest}
        />
      </main>
    </AppKitProvider>
  );
};

const table = (): HTMLElement => screen.getByRole("region", { name: "KDV" });
const cell = (name: RegExp): HTMLElement =>
  within(table()).getByRole("button", { name });

/** Types an amount over a rate's VAT. */
const typeAmount = async (from: RegExp, text: string): Promise<void> => {
  fireEvent.click(cell(from));
  await settle();
  const input = within(table()).getByRole("textbox", { name: /KDV tutarı/ });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
  await settle();
};

/** Opens the exemption and the withholding, which wait until they are wanted. */
const openReasons = (): void => {
  fireEvent.click(
    screen.getByRole("button", { name: "İstisna ya da tevkifat" })
  );
};
const ratesOf = (seen: { mock: { lastCall?: unknown[] } }): unknown[] =>
  (seen.mock.lastCall?.[0] as CalculationInput).lines.map(
    ({ vatRate }) => vatRate
  );

describe("the VAT at the end of a document", () => {
  test("one line at one rate, and nothing to choose until it is wanted; accessible", async () => {
    render(<Host lines={[card("a"), card("b")]} />);
    expect(table().textContent).toBe("KDV40,00 TLİstisna ya da tevkifat");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(await accessibilityViolations()).toEqual([]);
    openReasons();
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
    expect(await accessibilityViolations()).toEqual([]);
    openReasons();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  test("a line a rate when there are several, a special base by its name, none for what has no VAT", () => {
    render(
      <Host
        lines={[
          card("a"),
          card("b", { vatRate: pct(10) }),
          card("c", { specialVatBase: tl(40), exemptionCode: "805" }),
          card("d", { vatRate: pct(0), exemptionCode: "301" }),
        ]}
      />
    );
    const text = table().textContent;
    expect(text).toMatch(
      /^KDV %1010,00 TLKDV %2020,00 TLKDV %20 \(özel matrah\)8,00 TLKDV istisnası/
    );
    expect(within(table()).queryByRole("button", { name: /Oran/ })).toBeNull();
  });

  test("nothing at all without a line, or where the page's totals say it", () => {
    const { unmount } = render(<Host lines={[]} />);
    expect(screen.queryByRole("region", { name: "KDV" })).toBeNull();
    unmount();
    const inTotals = render(
      <Host isInTotals isReadOnly lines={[card("a"), free()]} />
    );
    expect(screen.queryByRole("region", { name: "KDV" })).toBeNull();
    inTotals.unmount();
    render(
      <Host lines={[card("a", { vatRate: pct(0) })]} hasReasons={false} />
    );
    expect(table().textContent).toBe("KDV0,00 TL");
  });

  test("one rate for every line without a card", async () => {
    const seen = vi.fn();
    render(
      <Host
        seen={seen}
        lines={[card("a"), free(), free({ vatRate: pct(1) })]}
      />
    );
    expect(
      screen.getByRole("combobox", { name: /Kartsız/ }).textContent
    ).toContain("Satırlara göre");
    await choose("Kartsız satırların KDV oranı", "%10");
    expect(ratesOf(seen)).toEqual([pct(20), pct(10), pct(10)]);
  });

  test("a supplier's rate and amount, and the amount taken back", async () => {
    const seen = vi.fn();
    render(<Host seen={seen} isSupplier lines={[card("a"), card("b")]} />);
    expect(table().textContent).not.toContain("Matrah");
    await typeAmount(/KDV tutarı 40,00/, "40,03");
    expect(seen.mock.lastCall?.[0].vatCorrections).toEqual([
      { rate: pct(20), difference: 3, base: tl(200) },
    ]);
    expect(table().textContent).toContain("Hesaplanan 40,00 TL");
    await typeAmount(/KDV tutarı 40,03/, "");
    expect(seen.mock.lastCall?.[0].vatCorrections).toEqual([]);
    fireEvent.click(cell(/Oran %20/));
    await settle();
    fireEvent.click(screen.getByRole("option", { name: "%10" }));
    await settle();
    expect(ratesOf(seen)).toEqual([pct(10), pct(10)]);
  });

  test("over a lira off asks first; a lira does not", async () => {
    const seen = vi.fn();
    render(
      <Host
        seen={seen}
        isSupplier
        lines={[
          card("a"),
          card("b", { vatRate: pct(10) }),
          card("c", { specialVatBase: tl(40), exemptionCode: "805" }),
        ]}
      />
    );
    expect(table().textContent).toContain("Matrah");
    await typeAmount(/KDV tutarı 20,00/, "21,00");
    expect(seen).toHaveBeenCalledTimes(1);
    await typeAmount(/KDV tutarı 21,00/, "50,00");
    const dialog = (): HTMLElement => screen.getByTestId("vat-doubt");
    expect(dialog().textContent).toContain(
      "Hesaplanan 20,00 TL, siz 50,00 TL yazdınız. Doğru mu?"
    );
    expect(await accessibilityViolations()).toEqual([]);
    expect(seen).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog()).getByRole("button", { name: "Vazgeç" }));
    expect(screen.queryByTestId("vat-doubt")).toBeNull();
    expect(seen).toHaveBeenCalledTimes(1);
    // The cell shows what the document has again.
    await typeAmount(/KDV tutarı 21,00/, "50,00");
    fireEvent.click(within(dialog()).getByRole("button", { name: /Doğru/ }));
    await settle();
    expect(seen.mock.lastCall?.[0].vatCorrections).toEqual([
      { rate: pct(20), difference: tl(30), base: tl(100) },
    ]);
  });

  test("far off because some goods are at another rate: they are chosen, and nothing is left over", async () => {
    const seen = vi.fn();
    const goods = (description: string) =>
      free({ description, unitPrice: p(1000) });
    render(
      <Host
        seen={seen}
        isSupplier
        lines={[
          goods("Un"),
          goods("Şeker"),
          card("x", { itemCode: "K-1", vatRate: pct(1) }),
          card("y", { vatRate: pct(1) }),
        ]}
      />
    );
    await typeAmount(/KDV tutarı 400,00/, "300,00");
    const dialog = within(screen.getByTestId("vat-doubt"));
    // Only the goods of the rate in question.
    expect(dialog.getAllByRole("checkbox")).toHaveLength(2);
    const second = dialog.getByRole("checkbox", { name: "Şeker" });
    fireEvent.click(second);
    fireEvent.click(second);
    expect(dialog.queryByRole("status")).toBeNull();
    fireEvent.click(second);
    expect(dialog.getByRole("status").textContent).toContain("300,00 TL");
    await choose("Faturadaki oranı", "%1");
    expect(dialog.getByRole("status").textContent).toContain("210,00 TL");
    await choose("Faturadaki oranı", "%10");
    fireEvent.click(dialog.getByRole("button", { name: /Doğru/ }));
    await settle();
    expect(ratesOf(seen)).toEqual([pct(20), pct(10), pct(1), pct(1)]);
    expect(seen.mock.lastCall?.[0].vatCorrections).toEqual([]);
  });

  test("an emptied amount that was never corrected stays", async () => {
    const seen = vi.fn();
    render(<Host seen={seen} isSupplier lines={[card("a")]} />);
    await typeAmount(/KDV tutarı 20,00/, "");
    expect(seen.mock.lastCall?.[0].vatCorrections ?? []).toEqual([]);
    expect(table().textContent).toContain("20,00 TL");
  });

  test("exempt as a whole and back to the rates the lines had", async () => {
    const seen = vi.fn();
    const lines = [card("a", { vatRate: pct(10) }), free({ vatRate: pct(1) })];
    const { unmount } = render(<Host seen={seen} lines={lines} />);
    const back = async (): Promise<unknown[]> => {
      openReasons();
      await choose("KDV istisnası", "301");
      expect(seen.mock.lastCall?.[0].lines).toEqual(
        lines.map((line) => ({
          ...line,
          vatRate: 0,
          exemptionCode: "301",
          withholding: null,
        }))
      );
      // The whole document has the one reason: no second question for its lines at 0 %.
      expect(screen.queryByText(/istisna nedeni/)).toBeNull();
      fireEvent.click(
        screen.getAllByRole("button", { name: /Kaldır/ })[0] as HTMLElement
      );
      await settle();
      return ratesOf(seen);
    };
    expect(await back()).toEqual([pct(10), pct(1)]);
    unmount();
    // The program's own card says it better.
    render(<Host seen={seen} lines={lines} rateOf={() => pct(20)} />);
    expect(await back()).toEqual([pct(20), pct(1)]);
  });

  test("a saved exempt document taken back: the company's rate without a card, 0 % for a card nobody knows", async () => {
    const seen = vi.fn();
    const exempt = { vatRate: pct(0), exemptionCode: "301" };
    render(<Host seen={seen} lines={[card("a", exempt), free(exempt)]} />);
    fireEvent.click(screen.getByRole("button", { name: /Kaldır/ }));
    await settle();
    expect(ratesOf(seen)).toEqual([0, pct(20)]);
  });

  test("the reason of the lines at 0 % is asked at once, for them; the withholding when it is wanted", async () => {
    const seen = vi.fn();
    render(
      <Host seen={seen} lines={[card("a"), card("b", { vatRate: pct(0) })]} />
    );
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    await choose("KDV istisnası", "301");
    openReasons();
    await choose("KDV tevkifatı", "616");
    expect(seen.mock.lastCall?.[0].lines).toMatchObject([
      { vatRate: pct(20), withholding: { code: "616" } },
      { vatRate: 0, exemptionCode: "301" },
    ]);
    openReasons();
    // What the lines have stays in sight.
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
  });

  test("of several lines all are ticked, and the ones it is not for are unticked", async () => {
    const seen = vi.fn();
    render(
      <Host
        seen={seen}
        lines={[
          free({ description: "Bakım" }),
          free({ description: "Parça" }),
          card("k", { itemCode: "K-1" }),
          card("n"),
        ]}
      />
    );
    openReasons();
    await choose("KDV tevkifatı", "616");
    const boxes = () =>
      screen
        .getAllByRole("checkbox")
        .map((box) => [
          (box as HTMLInputElement).labels?.[0]?.textContent,
          (box as HTMLInputElement).checked,
        ]);
    expect(boxes()).toEqual([
      ["Bakım", true],
      ["Parça", true],
      ["K-1", true],
      ["4.", true],
    ]);
    const part = () => screen.getByRole("checkbox", { name: "Parça" });
    fireEvent.click(part());
    const withheld = () =>
      seen.mock.lastCall?.[0].lines.map(
        (line: LineInput) => line.withholding?.code ?? null
      );
    expect(withheld()).toEqual(["616", null, "616", "616"]);
    // Another code is for the lines that have one.
    await choose("KDV tevkifatı", "624");
    expect(withheld()).toEqual(["624", null, "624", "624"]);
    fireEvent.click(part());
    expect(withheld()).toEqual(["624", "624", "624", "624"]);
    // One line without VAT, and with it again.
    await choose("KDV istisnası", "301");
    expect(ratesOf(seen)).toEqual([0, 0, 0, 0]);
    fireEvent.click(part());
    expect(ratesOf(seen)).toEqual([0, pct(20), 0, 0]);
    expect(screen.getAllByRole("group")).toHaveLength(1);
    expect(await accessibilityViolations()).toEqual([]);
  });

  test("without the company's rate, the day's general one; reasons that differ are said to", async () => {
    const seen = vi.fn();
    const { unmount } = render(
      <AppKitProvider>
        <VatSection
          value={{
            date: "2026-12-24",
            lines: [free({ vatRate: pct(0), exemptionCode: "301" })],
          }}
          onChange={seen}
        />
      </AppKitProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: /Kaldır/ }));
    await settle();
    expect(ratesOf(seen)).toEqual([pct(20)]);
    unmount();
    render(
      <Host
        lines={[
          free({ vatRate: pct(0), exemptionCode: "301" }),
          free({ vatRate: pct(0), exemptionCode: "302" }),
        ]}
      />
    );
    expect(
      screen.getByRole<HTMLInputElement>("combobox", { name: /KDV istisnası/ })
        .placeholder
    ).toContain("Satırlara göre");
  });

  test("a supplier's line without VAT asks for no reason, but shows the one it has", () => {
    const zero = (exemptionCode: string) =>
      card("a", { vatRate: pct(0), exemptionCode });
    const { unmount } = render(<Host isSupplier lines={[zero("351")]} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    unmount();
    render(<Host isSupplier lines={[zero("301")]} />);
    expect(screen.getByRole<HTMLInputElement>("combobox").value).toContain(
      "301"
    );
  });

  test("a paper that is no invoice offers no reason but shows a line's own; nothing changes on a final one", () => {
    const { unmount } = render(<Host hasReasons={false} lines={[free()]} />);
    expect(
      screen.queryByRole("button", { name: "İstisna ya da tevkifat" })
    ).toBeNull();
    unmount();
    render(
      <Host
        hasReasons={false}
        isReadOnly
        isSupplier
        lines={[free({ withholding: { code: "616" } })]}
      />
    );
    expect(within(table()).queryByRole("button", { name: /Oran/ })).toBeNull();
    const shown = screen.getAllByRole("combobox");
    expect(shown).toHaveLength(1);
    expect((shown[0] as HTMLInputElement).disabled).toBe(true);
  });
});
