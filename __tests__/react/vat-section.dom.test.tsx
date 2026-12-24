import { AppKitProvider } from "@handijitcom/app-kit/react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { ReactElement } from "react";
import { describe, expect, test, vi } from "vitest";

import type { CalculationInput, LineInput } from "../../lib/index";
import { VatSection } from "../../lib/react";
import type { VatSectionProps } from "../../lib/react";
import { choose, settle, violationsInBothThemes } from "../support/dom";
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

describe("the VAT at the end of a document", () => {
  test("a row a rate and the choices for the lines together; accessible", async () => {
    render(
      <Host
        lines={[
          card("a"),
          card("b", { vatRate: pct(10) }),
          card("c", { specialVatBase: tl(40), exemptionCode: "805" }),
        ]}
      />
    );
    const text = table().textContent;
    expect(text).toContain("%20 (özel matrah)");
    expect(text).toContain("20,00 TL");
    expect(text).toContain("10,00 TL");
    // Nothing of a sale is typed over, and there is no line without a card.
    expect(within(table()).queryByRole("button", { name: /Oran/ })).toBeNull();
    expect(screen.queryByText("Kartsız satırların KDV oranı")).toBeNull();
    expect(await violationsInBothThemes()).toEqual([]);
  });

  test("no line, and lines of a special base alone, ask for nothing", () => {
    const { unmount } = render(<Host lines={[]} />);
    expect(table().textContent).toContain("Satır eklenince KDV burada");
    expect(screen.queryByRole("combobox")).toBeNull();
    unmount();
    render(
      <Host
        lines={[card("c", { specialVatBase: tl(40), exemptionCode: "805" })]}
      />
    );
    expect(screen.queryByRole("combobox")).toBeNull();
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
    expect(
      seen.mock.lastCall?.[0].lines.map((line: LineInput) => line.vatRate)
    ).toEqual([pct(20), pct(10), pct(10)]);
  });

  test("a supplier's rate and amount, and the amount taken back", async () => {
    const seen = vi.fn();
    render(<Host seen={seen} isSupplier lines={[card("a"), card("b")]} />);
    await typeAmount(/KDV tutarı 40,00/, "40,03");
    expect(seen.mock.lastCall?.[0].vatCorrections).toEqual([
      { rate: pct(20), difference: 3 },
    ]);
    expect(table().textContent).toContain("Hesaplanan 40,00 TL");
    await typeAmount(/KDV tutarı 40,03/, "");
    expect(seen.mock.lastCall?.[0].vatCorrections).toEqual([]);
    fireEvent.click(cell(/Oran %20/));
    await settle();
    fireEvent.click(screen.getByRole("option", { name: "%10" }));
    await settle();
    expect(
      seen.mock.lastCall?.[0].lines.map((line: LineInput) => line.vatRate)
    ).toEqual([pct(10), pct(10)]);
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
      return seen.mock.lastCall?.[0].lines.map(
        (line: LineInput) => line.vatRate
      );
    };
    expect(await back()).toEqual([pct(10), pct(1)]);
    unmount();
    // The program's own card says it better.
    render(<Host seen={seen} lines={lines} rateOf={() => pct(20)} />);
    expect(await back()).toEqual([pct(20), pct(1)]);
  });

  test("a saved exempt document taken back: the default without a card, 0 % for a card nobody knows", async () => {
    const seen = vi.fn();
    const exempt = { vatRate: pct(0), exemptionCode: "301" };
    render(<Host seen={seen} lines={[card("a", exempt), free(exempt)]} />);
    fireEvent.click(screen.getByRole("button", { name: /Kaldır/ }));
    await settle();
    expect(
      seen.mock.lastCall?.[0].lines.map((line: LineInput) => line.vatRate)
    ).toEqual([0, pct(20)]);
  });

  test("the reason of the lines at 0 % and the withholding of the others", async () => {
    const seen = vi.fn();
    render(
      <Host seen={seen} lines={[card("a"), card("b", { vatRate: pct(0) })]} />
    );
    await choose("KDV %0 satırların istisna nedeni", "301");
    await choose("KDV tevkifatı", "616");
    expect(seen.mock.lastCall?.[0].lines).toMatchObject([
      { vatRate: pct(20), withholding: { code: "616" } },
      { vatRate: 0, exemptionCode: "301" },
    ]);
  });

  test("a paper that is no invoice asks for no reason until a line has one; nothing on a final one", () => {
    const { unmount } = render(<Host hasReasons={false} lines={[free()]} />);
    expect(screen.queryByText("KDV tevkifatı")).toBeNull();
    unmount();
    const again = render(
      <Host
        hasReasons={false}
        lines={[free({ withholding: { code: "616" } })]}
      />
    );
    expect(
      screen.getByRole("combobox", { name: /^KDV tevkifatı/ })
    ).toBeTruthy();
    again.unmount();
    render(<Host isReadOnly isSupplier lines={[free()]} />);
    expect(within(table()).queryByRole("button", { name: /Oran/ })).toBeNull();
    for (const field of screen.getAllByRole("combobox"))
      expect((field as HTMLButtonElement).disabled).toBe(true);
  });
});
