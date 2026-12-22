import { ProgramRefusalError } from "@handijitcom/app-kit";
import { AppKitProvider } from "@handijitcom/app-kit/react";
import { ToastHub } from "@handijitcom/ui";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { DispatchNumberDialog } from "../../lib/react";

type Save = (number: string | null) => Promise<void>;

const show = async (
  number: string | null,
  onSave = vi.fn<Save>(() => Promise.resolve())
) => {
  const onSaved = vi.fn();
  render(
    <AppKitProvider>
      <ToastHub />
      <DispatchNumberDialog
        number={number}
        onSave={onSave}
        onSaved={onSaved}
        onClose={vi.fn()}
      />
    </AppKitProvider>
  );
  await screen.findByTestId("dispatch-number");
  const input = screen.getByLabelText("İrsaliye / e-İrsaliye no");
  const save = async (value: string): Promise<void> => {
    fireEvent.change(input, { target: { value } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Kaydet" }));
      await Promise.resolve();
    });
  };
  return { input: input as HTMLInputElement, onSave, onSaved, save };
};

describe("DispatchNumberDialog", () => {
  test.each([
    [" A-1 ", "A-1"],
    ["  ", null],
  ])("writes %j as %j", async (typed, written) => {
    const { onSave, onSaved, save } = await show(typed === "  " ? "A-0" : null);
    await save(typed);
    expect(onSave).toHaveBeenLastCalledWith(written);
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
  });

  test("a refusal stands by the field, any other failure over the form", async () => {
    const onSave = vi
      .fn<Save>(() => Promise.resolve())
      .mockRejectedValueOnce(
        new ProgramRefusalError({
          code: "INVALID",
          message: "Düzeltin.",
          fields: [{ field: "number", message: "Çok uzun." }],
        } as never)
      )
      .mockRejectedValueOnce(new Error("broken"));
    const { input, onSaved, save } = await show("A-1", onSave);
    expect(input.value).toBe("A-1");
    await save("A-2");
    expect(await screen.findByText("Çok uzun.")).toBeTruthy();
    await save("A-3");
    expect(
      await screen.findByText(
        "İrsaliye numarası kaydedilemedi. Yeniden deneyin."
      )
    ).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });
});
