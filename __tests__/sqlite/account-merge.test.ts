import { expect, test } from "vitest";

import { product, setup } from "../support/world";

test("an account's documents move to the one it is merged into, as they were issued", () => {
  const { service, ali, supplier, data } = setup();
  const draft = service.createDraft({
    type: "sales_invoice",
    date: "2026-11-12",
    accountId: ali,
    lines: [product("vida", 2)],
  });
  const issued = service.finalize(draft.id, draft.version);
  const other = service.createDraft({
    type: "sales_invoice",
    date: "2026-11-12",
    accountId: supplier,
    lines: [product("vida", 1)],
  });

  expect(service.movePartyAccount(ali, supplier, "mükerrer")).toEqual({
    "commercialdocument_document.account_id": 1,
  });

  const { accountId, ...same } = service.get(issued.id) as typeof issued;
  const { accountId: _before, ...before } = issued;
  expect(accountId).toBe(supplier);
  expect({ ...same, openAmount: null }).toEqual({
    ...before,
    openAmount: null,
  });
  expect(service.get(other.id)).toEqual(other);
  expect(
    data.db
      .prepare(
        "SELECT reason FROM data_journal WHERE row_id = ? ORDER BY rowid DESC LIMIT 1"
      )
      .get(issued.id)
  ).toEqual({ reason: "mükerrer" });
  expect(service.movePartyAccount(ali, supplier)).toEqual({
    "commercialdocument_document.account_id": 0,
  });
  expect(() => service.movePartyAccount(supplier, supplier)).toThrow(TypeError);
});
