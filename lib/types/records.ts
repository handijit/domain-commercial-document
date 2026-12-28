import type { Kurus, Price4, Qty4 } from "@handijitcom/decimal";

import type { EInvoiceIssue } from "./e-invoice";
import type { DocumentStatus, OtherTaxTotal } from "./model";

/**
 * A document as its record answers it (`/sqlite`'s `documentRecordService`) and as the invoice's
 * page and list read it: its header and amounts under the record's field names. An engine's own
 * columns stand beside these.
 */
type DocumentRecordRow = {
  readonly id: string;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: null;
  /** The document type (`sales_invoice`, `sales_return` …). */
  readonly document_type: string;
  readonly number: string | null;
  readonly date: string;
  readonly due_date: string | null;
  /** The party's account. */
  readonly account: string | null;
  readonly party_name: string | null;
  readonly status: DocumentStatus;
  readonly currency: string;
  readonly subtotal: Kurus;
  readonly vat_total: Kurus;
  /** The taxes beside VAT, by name; a withheld one (stopaj) below zero. */
  readonly other_taxes: readonly OtherTaxTotal[];
  /** Σ `other_taxes`: `subtotal + vat_total + other_tax_total − withholding_total` is `payable`. */
  readonly other_tax_total: Kurus;
  /** `other_taxes` in words, for a list, a report or an export; null when there is none. */
  readonly other_tax_text: string | null;
  readonly withholding_total: Kurus;
  readonly payable: Kurus;
  /**
   * What is unpaid: the ledger's when the document posted, else null; an engine whose debt comes
   * from its own records writes its own over it.
   */
  readonly open_amount: Kurus | null;
  /** How much of a final invoice was given back; `invoiceBadge` says it before its money. */
  readonly return_state?: SalesInvoiceReturnState;
  readonly note: string | null;
  readonly e_document_number: string | null;
  readonly e_document_uuid: string | null;
  readonly finalized_at: string | null;
  /** The open record's only: its lines as its page lists them. */
  readonly lines?: readonly DocumentRecordLine[];
  /**
   * The open record's only, when it has a discount: what the lines come to before it and each
   * discount, signed, without VAT. They add up to `subtotal`.
   */
  readonly before_discount?: readonly {
    readonly label: string;
    readonly amount: Kurus;
  }[];
  /** The open record's only: its lines without VAT. */
  readonly untaxed?: UntaxedLines;
};

/** A line of the open record, as the printout says it: one price, on the document's own VAT basis. */
type DocumentRecordLine = {
  readonly id: string;
  readonly description: string;
  readonly quantity: Qty4;
  /** The unit in words ("adet", "metre"); null when it has none. */
  readonly unit: string | null;
  readonly unit_price: Price4;
  /** What the line costs after its own discounts, on the same basis as the price. */
  readonly amount: Kurus;
  readonly note: string | null;
};

/** What some lines say of having no VAT (`untaxedLines`). */
type UntaxedLines = {
  /** The lines at 0 %. */
  readonly count: number;
  /** Those of them without GİB's exemption code: a tax document is not issued with one. */
  readonly unsaid: number;
  /** The one code they all have, or null. */
  readonly code: string | null;
  /** Each of them, in the document's order; a line that is not kept yet has no id. */
  readonly lines: readonly {
    readonly id: string | null;
    readonly description: string;
    readonly code: string | null;
  }[];
};

/** What an invoice's page shows of its e-invoice. */
type SalesInvoiceCheck = {
  /** An e-Fatura (a customer registered in GİB's e-Fatura users list) or an e-Arşiv invoice. */
  readonly kind: "efatura" | "earsiv";
  /** What is missing for the file; empty when it can be written. */
  readonly issues: readonly EInvoiceIssue[];
  /** The file's number and ETTN. */
  readonly number: string | null;
  readonly uuid: string;
  /** The recorded e-document. */
  readonly eDocumentNumber: string | null;
  readonly eDocumentUuid: string | null;
};

/** How much of an invoice its final, live returns gave back. */
type SalesInvoiceReturnState = "none" | "partial" | "full";

/** An invoice's return, or the invoice a return gives back. */
type RelatedInvoice = {
  readonly id: string;
  readonly number: string;
};

export type {
  DocumentRecordLine,
  DocumentRecordRow,
  RelatedInvoice,
  SalesInvoiceCheck,
  SalesInvoiceReturnState,
  UntaxedLines,
};
