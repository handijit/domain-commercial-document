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
 * The accessibility violations of what is on screen: "<rule>: <element>" per offending node, empty
 * when clean. One scan: the theme changes colours only, which are not judged here.
 */
const accessibilityViolations = async (
  root: Element = document.body
): Promise<string[]> => {
  const { violations } = await axe.run(root, { rules: UNMEASURABLE });
  return violations.flatMap(({ id, nodes }) =>
    nodes.map(({ html }) => `${id}: ${html}`)
  );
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

export { choose, settle, accessibilityViolations };
