import { expect } from "vitest";
import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import type { DataContext } from "@handijitcom/data/sqlite";
import {
  createPartyStore,
  migratePartySchema,
} from "@handijitcom/domain-party/sqlite";
import type { PartyStore } from "@handijitcom/domain-party/sqlite";

import type {
  CommercialDocumentEvent,
  ItemInfo,
  LineInput,
} from "../../lib/index";
import {
  createCommercialDocumentService,
  migrateCommercialDocumentSchema,
} from "../../lib/sqlite";
import type {
  CommercialDocumentService,
  CommercialDocumentServiceOptions,
} from "../../lib/sqlite";
import { p, pct, q } from "./units";

/** The products of the item source `product.item`. */
const PRODUCTS: Readonly<Record<string, ItemInfo>> = {
  vida: {
    code: "V-01",
    name: "Vida 4x40",
    unitCode: "C62",
    unitPrice: p(125.5),
    vatRate: pct(20),
    tracksStock: true,
  },
  boya: {
    code: "B-01",
    name: "Boya",
    unitCode: "LTR",
    unitPrice: p(80),
    vatRate: pct(20),
    tracksStock: true,
  },
  montaj: {
    code: "M-01",
    name: "Montaj",
    unitCode: "C62",
    unitPrice: p(250),
    vatRate: pct(20),
    tracksStock: false,
  },
};

/** An id no record has. */
const MISSING = "01900000-0000-7000-8000-000000000000";

/** A line of a product, with any field given over it. */
const product = (
  id: string,
  quantity: number,
  extra: Partial<LineInput> = {}
): LineInput => ({
  item: { type: "product.item", id },
  quantity: q(quantity),
  ...extra,
});

/** The series every test file has: one default local series a type the package numbers. */
const SERIES: readonly (readonly [string, string])[] = [
  ["TEK", "quote"],
  ["PRO", "proforma"],
  ["SSP", "sales_order"],
  ["ASP", "purchase_order"],
  ["SIR", "sales_dispatch"],
  ["AIR", "purchase_dispatch"],
  ["SFT", "sales_invoice"],
  ["AFT", "purchase_invoice"],
  ["SIF", "sales_return"],
  ["AIF", "purchase_return"],
  ["SMM", "freelance_receipt"],
  ["GPU", "expense_voucher"],
];

type World = {
  db: DatabaseSync;
  data: DataContext;
  party: PartyStore;
  service: CommercialDocumentService;
  events: CommercialDocumentEvent[];
  /** A customer's TRY account. */
  ali: string;
  /** A supplier's TRY account. */
  supplier: string;
  /** An account's balance (debit − credit) in its currency's minor unit. */
  balanceOf: (accountId: string) => number;
  /** A service over the same file with other options. */
  make: (
    options?: CommercialDocumentServiceOptions
  ) => CommercialDocumentService;
};

/** A file with the data, party and document tables, two accounts, the series and a service. */
const setup = (options: CommercialDocumentServiceOptions = {}): World => {
  const db = new DatabaseSync(":memory:");
  migrateDataTables(db);
  migratePartySchema(db);
  migrateCommercialDocumentSchema(db);
  let clock = Date.UTC(2026, 10, 1);
  const data = createDataContext(db, {
    now: () => (clock += 1000),
    actor: () => "ayse",
  });
  const party = createPartyStore(data);
  const events: CommercialDocumentEvent[] = [];
  const make = (
    more: CommercialDocumentServiceOptions = {}
  ): CommercialDocumentService =>
    createCommercialDocumentService(data, {
      ledger: party.ledger,
      items: { "product.item": { get: (id) => PRODUCTS[id] ?? null } },
      onEvent: (event) => events.push(event),
      partyOf: (accountId) => {
        const account = party.accounts.get(accountId as never);
        const contact =
          account === null ? null : party.contacts.get(account.contactId);
        return contact === null
          ? null
          : {
              name: contact.name,
              taxNumber: contact.taxNumber || null,
              city: contact.city || null,
            };
      },
      ...options,
      ...more,
    });
  const service = make();
  for (const [prefix, documentType] of SERIES)
    service.series.create({
      prefix,
      name: prefix,
      documentType,
      isDefault: true,
    });
  const ali = party.accounts.ensure(
    party.contacts.save({ kind: "customer", name: "Ali Veli" }).id
  ).id;
  const supplier = party.accounts.ensure(
    party.contacts.save({ kind: "supplier", name: "Tedarik AŞ" }).id
  ).id;
  return {
    db,
    data,
    party,
    service,
    events,
    ali,
    supplier,
    balanceOf: (accountId) =>
      party.ledger.balance(accountId as never).balance as number,
    make,
  };
};

export { MISSING, product, PRODUCTS, setup };
export type { World };

/** The data contract's own refusals, matched by their code. */
const DATA_CODES = new Set([
  "VERSION_CONFLICT",
  "DELETED",
  "NOT_DELETED",
  "DOCUMENT_FINAL",
]);

/** Matches a refusal: the package's by its `details.reason`, data's by its code. */
const refusal = (reason: string): unknown =>
  DATA_CODES.has(reason)
    ? expect.objectContaining({ code: reason })
    : expect.objectContaining({
        details: expect.objectContaining({ reason }),
      });

export { refusal };
