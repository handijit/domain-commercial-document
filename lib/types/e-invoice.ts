import type { Kurus, Pct2, Price4, Qty4 } from "@handijitcom/decimal";
import type {
  OtherTaxInput,
  OtvInput,
  WithholdingInput,
} from "@handijitcom/domain-tax";

// The shapes of the e-invoice export: a final sales invoice written as GİB's UBL-TR 1.2 invoice
// (an unsigned XML file the user uploads to his own integrator, who signs and sends it).
import type { CommercialDocumentTexts } from "../shared/texts";
import type { OtherTaxTotal, PartyInput } from "./model";

/**
 * GİB's scenarios (`ProfileID`) the export writes: an e-Fatura (`TEMELFATURA`, or
 * `TICARIFATURA` when the document asks for it) to a buyer registered in GİB's e-Fatura users
 * list, an e-Arşiv invoice (`EARSIVFATURA`) to anyone else.
 */
type EInvoiceProfile = "TEMELFATURA" | "TICARIFATURA" | "EARSIVFATURA";

/**
 * GİB's invoice types (`InvoiceTypeCode`) the export writes: a sale, a sale with VAT withholding
 * (tevkifat), a sale with a VAT exemption (istisna), a sale with a special VAT base (özel matrah)
 * and a return (iade).
 */
type EInvoiceType = "SATIS" | "TEVKIFAT" | "ISTISNA" | "OZELMATRAH" | "IADE";

/**
 * The company issuing the invoice (`data_company`): the supplier of the UBL invoice and the
 * party of its `cac:Signature`. GİB's schema needs the district and the province of its address;
 * a company identified by a TCKN (a sole proprietorship) needs its owner's first and last name.
 */
type EInvoiceSupplier = {
  /** The name the business is known by; the invoice carries `legalName` when it is given. */
  readonly name: string;
  /** The trade name (ticari unvan). */
  readonly legalName?: string | null;
  /** VKN (10 digits) or the TCKN (11 digits) of a sole proprietorship. */
  readonly taxNumber: string | null;
  /** The tax office (vergi dairesi). */
  readonly taxOffice: string | null;
  /** The owner's first name, for a TCKN. */
  readonly firstName?: string | null;
  /** The owner's last name, for a TCKN. */
  readonly lastName?: string | null;
  /** The street address; a line break is written as a comma. */
  readonly address: string | null;
  /** İlçe. */
  readonly district: string | null;
  /** İl. */
  readonly city: string | null;
  readonly postalCode?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
};

/** Who the invoice is issued to, as the export needs it besides the document. */
type EInvoiceBuyer = {
  /**
   * Whether the buyer is a registered e-Fatura user (the user's mark on the customer, `e-Fatura
   * mükellefi`): the invoice is then an e-Fatura, otherwise an e-Arşiv invoice.
   */
  readonly eInvoice: boolean;
  /**
   * The buyer's details; left out, the document's party (as it was on the document's day). A
   * host passes the customer's current card, so a fix on the card reaches the file.
   */
  readonly party?: PartyInput | null;
  /** A person's first name, for a TCKN (the schema's `cac:Person`). */
  readonly firstName?: string | null;
  /** A person's last name, for a TCKN. */
  readonly lastName?: string | null;
};

/** An invoice a return gives back (`cac:BillingReference`): its number and its day. */
type EInvoiceReturned = {
  readonly number: string;
  /** `YYYY-MM-DD`. */
  readonly date: string;
};

/** What `eInvoiceXml` and `eInvoiceIssues` take besides the document. */
type EInvoiceOptions = {
  readonly supplier: EInvoiceSupplier;
  readonly buyer: EInvoiceBuyer;
  /** The invoices a return gives back, from its chain; a return needs at least one. */
  readonly returned?: readonly EInvoiceReturned[];
  /**
   * The time zone the issue time is read in when the document has no time of its own (the
   * company's `time_zone`); default `Europe/Istanbul`.
   */
  readonly timeZone?: string;
  /** The program's words (`mergeCommercialDocumentTexts`); default the Turkish ones. */
  readonly texts?: CommercialDocumentTexts;
};

/** Why a document cannot be written as an e-invoice. */
type EInvoiceIssueCode =
  | "NOT_FINAL"
  | "CANCELLED"
  | "NOT_SALES_INVOICE"
  | "INTERNET_SALE"
  | "CURRENCY_DIGITS"
  | "RATE_REQUIRED"
  | "TAX_NOT_SUPPORTED"
  | "EXEMPTION_NOT_SUPPORTED"
  | "SPECIAL_BASE_REQUIRED"
  | "INVOICE_TYPE_NOT_SUPPORTED"
  | "INVOICE_TYPE_MIXED"
  | "INVOICE_TYPE_MISMATCH"
  | "RETURNED_REQUIRED"
  | "RETURNED_INVALID"
  | "SUPPLIER_TAX_NUMBER"
  | "SUPPLIER_NAME"
  | "SUPPLIER_TAX_OFFICE"
  | "SUPPLIER_ADDRESS"
  | "SUPPLIER_PERSON"
  | "BUYER_NAME"
  | "BUYER_TAX_NUMBER"
  | "BUYER_PERSON"
  | "BUYER_ADDRESS"
  | "BUYER_FOREIGN"
  | "LINE_UNIT"
  | "PORTAL_EINVOICE_BUYER";

/** One thing that stops a document from being written as an e-invoice, with a Turkish sentence. */
type EInvoiceIssue = {
  readonly code: EInvoiceIssueCode;
  /** The line's place from 1, or null for the document. */
  readonly line: number | null;
  /** What to correct: `supplier.district`, `buyer.taxNumber`, `lines.unitCode` … */
  readonly field: string;
  readonly message: string;
};

/** A document written as GİB's UBL-TR invoice. */
type EInvoiceFile = {
  /** The UBL-TR invoice, UTF-8, unsigned: the signer puts its signature in `ext:UBLExtensions`. */
  readonly xml: string;
  /** `<number>.xml`. */
  readonly fileName: string;
  readonly profile: EInvoiceProfile;
  readonly invoiceType: EInvoiceType;
  /** The invoice number (`cbc:ID`), the document's. */
  readonly number: string;
  /** The ETTN (`cbc:UUID`): the document's id, in capitals. */
  readonly uuid: string;
};

/** What `eArchivePortalSheet` takes besides the document: the file's options without the company. */
type EArchivePortalOptions = Omit<EInvoiceOptions, "supplier" | "timeZone">;

/** A field of GİB's e-Arşiv portal form: its label on the portal and the value typed there. */
type EArchivePortalField = {
  /** What the field is (`invoiceType`, `buyer.taxNumber`, `unitPrice` …). */
  readonly key: string;
  readonly label: string;
  /** The value as it is typed on the portal: amounts in Turkish digits, without the currency. */
  readonly value: string;
};

/** A line of the invoice as a row of the portal's Mal Hizmet Bilgileri. */
type EArchivePortalLine = {
  /** The line's place from 1. */
  readonly position: number;
  readonly fields: readonly EArchivePortalField[];
};

/**
 * A final sales invoice as GİB's e-Arşiv portal form, part by part in the form's order: Fatura
 * Bilgileri, Alıcı Bilgileri, Mal Hizmet Bilgileri, Toplamlar and Not.
 */
type EArchivePortalSheet = {
  /** What keeps the invoice from the portal as it is; empty when nothing does. */
  readonly issues: readonly EInvoiceIssue[];
  readonly invoice: readonly EArchivePortalField[];
  readonly buyer: readonly EArchivePortalField[];
  readonly lines: readonly EArchivePortalLine[];
  /** The portal works them out; they are there to compare. */
  readonly totals: readonly EArchivePortalField[];
  /** The note: the document's own and the codes the form has no field for; null when none. */
  readonly note: string | null;
};

/** A line of a received e-invoice: what the supplier calls the item and what it cost. */
type ReceivedInvoiceLine = {
  readonly name: string;
  readonly sellerCode: string | null;
  readonly buyerCode: string | null;
  readonly manufacturerCode: string | null;
  /** The item's barcode (GTIN) when the supplier wrote it. */
  readonly gtin: string | null;
  readonly quantity: Qty4;
  /** GİB's unit code (`C62`, `KGM`). */
  readonly unitCode: string | null;
  /** Without VAT, before the discount. */
  readonly unitPrice: Price4;
  readonly discountAmount: Kurus;
  /** The line's amount without VAT, after the discount. */
  readonly amount: Kurus;
  readonly vatRate: Pct2;
  /**
   * What VAT is taken on when that is less than the line's amount (özel matrah: gold less its
   * bullion, a used car less what it was bought for); null when it is the whole.
   */
  readonly specialVatBase: Kurus | null;
  /** The line's ÖTV, its other taxes and its VAT withholding, as a draft's line takes them. */
  readonly otv: OtvInput | null;
  readonly otherTaxes: readonly OtherTaxInput[];
  readonly withholding: WithholdingInput | null;
};

/** What `readReceivedInvoice` reads from a received e-invoice's file. */
type ReceivedInvoice = {
  readonly number: string;
  readonly uuid: string;
  readonly date: string;
  /** `TEMELFATURA`, `TICARIFATURA`, `EARSIVFATURA` … as the file has it. */
  readonly scenario: string;
  /** `SATIS`, `IADE`, `TEVKIFAT` … as the file has it. */
  readonly invoiceKind: string;
  readonly currency: string;
  readonly supplier: {
    readonly name: string;
    /** VKN or TCKN. */
    readonly taxNumber: string | null;
    readonly taxOffice: string | null;
  };
  readonly lines: readonly ReceivedInvoiceLine[];
  readonly totals: {
    readonly base: Kurus;
    readonly vat: Kurus;
    /** The taxes beside VAT, by name; a withheld one (stopaj) below zero. */
    readonly otherTaxes: readonly OtherTaxTotal[];
    /** The VAT withheld. */
    readonly withholding: Kurus;
    readonly payable: Kurus;
  };
};

export type {
  EArchivePortalField,
  EArchivePortalLine,
  EArchivePortalOptions,
  EArchivePortalSheet,
  EInvoiceBuyer,
  EInvoiceFile,
  EInvoiceIssue,
  EInvoiceIssueCode,
  EInvoiceOptions,
  EInvoiceProfile,
  EInvoiceReturned,
  EInvoiceSupplier,
  EInvoiceType,
  ReceivedInvoice,
  ReceivedInvoiceLine,
};
