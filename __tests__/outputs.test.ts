import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { outputs } from "./support/outputs";

describe("the outputs of ordinary documents", () => {
  test("the layouts, the printed pages, the UBL files and the portal sheets are the recorded ones, byte for byte", () => {
    const expected = JSON.parse(
      readFileSync(
        new URL("./fixtures/outputs/outputs.json", import.meta.url),
        "utf8"
      )
    ) as unknown;
    expect(outputs()).toEqual(expected);
  });
});
