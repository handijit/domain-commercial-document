import { DatabaseSync } from "node:sqlite";

import {
  createDataContext,
  migrateDataTables,
  readCompany,
} from "@handijitcom/data/sqlite";
import type { AccountId } from "@handijitcom/domain-party";
import {
  createPartyStore,
  migratePartySchema,
} from "@handijitcom/domain-party/sqlite";
import { describe, expect, test } from "vitest";

import {
  createCommercialDocumentService,
  createSalesInvoices,
  migrateCommercialDocumentSchema,
} from "../lib/sqlite";

// The README's quick start, as written there.

describe("the README", () => {
  test("quick start: an invoice made final and posted", () => {
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    migratePartySchema(db);
    migrateCommercialDocumentSchema(db);
    const data = createDataContext(db);
    const party = createPartyStore(data);
    const accountId = party.accounts.ensure(
      party.contacts.save({ kind: "customer", name: "Ada Gıda" }).id
    ).id;
    const documents = createCommercialDocumentService(data, {
      ledger: party.ledger,
    });
    documents.series.create({
      prefix: "SFT",
      name: "Satış faturası",
      documentType: "sales_invoice",
      isDefault: true,
    });
    const draft = documents.createDraft({
      type: "sales_invoice",
      date: "2026-11-10",
      accountId,
      party: { name: "Ada Gıda" },
      lines: [
        {
          description: "Vida",
          quantity: 20_000 as never,
          unitCode: "C62",
          unitPrice: 1_255_000 as never,
          vatRate: 2000 as never,
        },
      ],
    });
    const invoice = documents.finalize(draft.id, draft.version);
    expect(invoice.number).toBe("SFT2026000000001");
    expect(invoice.totals.payable).toBe(30_120);
    expect(party.ledger.balance(accountId).balance).toBe(30_120);
  });

  test("sales invoices of a program: the ports take domain-party's and data's records as they are", () => {
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    migratePartySchema(db);
    migrateCommercialDocumentSchema(db);
    const data = createDataContext(db);
    const party = createPartyStore(data);
    const documents = createCommercialDocumentService(data, {
      ledger: party.ledger,
    });
    const invoices = createSalesInvoices(documents, {
      contactOf: (id) => {
        const account = party.accounts.get(id as AccountId);
        return account === null ? null : party.contacts.get(account.contactId);
      },
      company: () => readCompany(data),
      eInvoice: true,
    });
    invoices.ensureSeries();
    const contact = party.contacts.save({
      kind: "customer",
      name: "Ada Gıda",
      eInvoiceStatus: "einvoice",
    });
    const draft = documents.createDraft({
      type: "sales_invoice",
      date: "2026-12-21",
      accountId: party.accounts.ensure(contact.id).id,
      party: { name: "Ada Gıda" },
      lines: [
        {
          description: "Vida",
          quantity: 20_000 as never,
          unitPrice: 1_255_000 as never,
          vatRate: 2000 as never,
        },
      ],
    });
    const invoice = invoices.issue(draft.id, draft.version);
    expect(invoice.number).toBe("EFT2026000000001");
    expect(invoices.check(invoice.id).kind).toBe("efatura");
    const back = invoices.returnDraft(invoice.id, { date: "2026-12-22" });
    expect(invoices.issue(back.id, back.version).number).toBe(
      "EFT2026000000002"
    );
  });
});
