import { act, fireEvent, screen } from "@testing-library/react";
import axe from "axe-core";

/**
 * The axe rules jsdom cannot judge: it lays nothing out and paints no colour, so contrast and
 * the target size are the program's browser test's.
 */
const UNMEASURABLE = {
  "color-contrast": { enabled: false },
  "target-size": { enabled: false },
};

/**
 * The accessibility violations of what is on screen, scanned in the light and the dark theme
 * (`<html data-theme>`): "<rule>: <element>" per offending node, empty when clean.
 */
const violationsInBothThemes = async (
  root: Element = document.body
): Promise<string[]> => {
  const found: string[] = [];
  for (const theme of ["light", "dark"]) {
    document.documentElement.setAttribute("data-theme", theme);
    const result = await axe.run(root, { rules: UNMEASURABLE });
    for (const violation of result.violations)
      for (const node of violation.nodes)
        found.push(`${theme} ${violation.id}: ${node.html}`);
  }
  document.documentElement.removeAttribute("data-theme");
  return found;
};

/** Lets what a choice or a cell hands on a tick later arrive. */
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

/** Picks an option of a list box by its text, or by what it starts with. */
const choose = async (field: string, option: string): Promise<void> => {
  fireEvent.click(
    screen.getByRole("combobox", { name: new RegExp(`^${field}`) })
  );
  await settle();
  const options = screen.getAllByRole("option");
  fireEvent.click(
    (options.find(({ textContent }) => textContent === option) ??
      options.find(({ textContent }) =>
        textContent.startsWith(option)
      )) as HTMLElement
  );
  await settle();
};

export { choose, settle, violationsInBothThemes };
