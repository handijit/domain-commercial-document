// The shapes of the commercial documents. Every amount is a scaled integer of the data contract
// (ORTAK §4): amounts in the minor unit of the document's currency (`Kurus`), quantities in
// ten-thousandths of the item's base unit (`Qty4`), unit prices in ten-thousandths of the currency
// (`Price4`), percentages in hundredths of a percent (`Pct2`), exchange rates in millionths
// (`Rate6`). Days are `YYYY-MM-DD`, instants ISO 8601 UTC.
import type { SalesInvoiceReturnState } from "./records";
import type { Kurus, Pct2, Price4, Qty4, Rate6 } from "@handijitcom/decimal";
import type {
  OtherTaxInput,
  OtvInput,
  TaxBreakdownRow,
  TaxIssueCode,
  VatRounding,
  WithholdingInput,
} from "@handijitcom/domain-tax";

/**
 * What a document is in the chain: how its lines count against the lines they come from and
 * how a final one closes. A quote and a proforma offer, an order is delivered, a dispatch is
 * invoiced, an invoice is paid, a return takes back what was invoiced.
 */
type DocumentRole =
  | "quote"
  | "proforma"
  | "order"
  | "dispatch"
  | "invoice"
  | "return"
  | "receipt";
/** Whose side a document is on: we sell (satış) or we buy (alış). */
type DocumentDirection = "sales" | "purchase";
/** What a final document writes to its account: a debit (borç), a credit or nothing. */
type AccountEffect = "debit" | "credit" | "none";
/**
 * What a final document's stock lines mean to the stock engine: goods leave (`out`), arrive
 * (`in`), are held for the document (`reserve`, an order) or nothing. The package moves no
 * stock: it hands these lines to the engine's hook (`commercialdocument.finalized`, `commercialdocument.cancelled`).
 */
type StockEffect = "out" | "in" | "reserve" | "none";
/**
 * A kind of document (`belge.tur`). The package ships `BUILT_IN_DOCUMENT_TYPES`; a sector
 * package adds its own (a progress billing, a producer receipt) with `defineDocumentType`.
 */
type DocumentTypeDefinition = {
  /** Lower-case letters, digits and `_`, at most 40 (`sales_invoice`, `paket_insaat_hakedis`). */
  readonly id: string;
  /** The type's name a user reads (Turkish). */
  readonly label: string;
  /** The type's name in the engine specification (`satis_faturasi`). */
  readonly specName: string;
  readonly role: DocumentRole;
  readonly direction: DocumentDirection;
  readonly account: AccountEffect;
  /** The `@handijitcom/domain-party` movement kind a final document posts (`invoice`, `return`). */
  readonly movementKind: string | null;
  readonly stock: StockEffect;
  /** Whether a final document needs an account (it posts, or it is issued to someone). */
  readonly needsAccount: boolean;
  /** Whether a final document is revised into a new revision (a quote). */
  readonly revisable: boolean;
  /** The types a final document of this type is converted into (`donustur`). */
  readonly convertsTo: readonly string[];
  /** The e-document invoice type a document of this type always has (`IADE`), or null. */
  readonly invoiceKind: string | null;
  /**
   * Whether its VAT issues stop it (a zero rate without an exemption code, a withholding
   * without its code): an invoice and a return; not an offer, an order, a dispatch, nor an
   * expense voucher, which carries no VAT.
   */
  readonly taxDocument: boolean;
  /**
   * Who numbers a final document: a series of this package (`series`), or the record's owner
   * (`owner`): a receipt's number is `@handijitcom/domain-treasury`'s receipt number (the treasury owns
   * the receipt series), given to `finalize` as `number`.
   */
  readonly numberedBy: NumberedBy;
};
/** Who gives a type's numbers: a series of the package, or the owner of the record. */
type NumberedBy = "series" | "owner";
/** What `defineDocumentType` takes: everything but the id and the role has a default. */
type DocumentTypeInput = {
  readonly id: string;
  readonly label: string;
  readonly specName?: string;
  readonly role: DocumentRole;
  readonly direction?: DocumentDirection;
  readonly account?: AccountEffect;
  readonly movementKind?: string | null;
  readonly stock?: StockEffect;
  readonly needsAccount?: boolean;
  readonly revisable?: boolean;
  readonly convertsTo?: readonly string[];
  readonly invoiceKind?: string | null;
  readonly taxDocument?: boolean;
  readonly numberedBy?: NumberedBy;
};
/**
 * A document's state as a user sees it (data contract §1 "belge"): a draft changes freely; a
 * final one is numbered and never changes again; closed and cancelled follow from its events,
 * its chain and its payment.
 */
type DocumentStatus =
  | "draft"
  | "needs_fix"
  | "pending_approval"
  | "approved"
  | "final"
  | "closed"
  | "cancelled"
  | "rejected";
/** The states a document row stores (`durum`); later ones come from the ledgers. */
type StoredStatus = "draft" | "pending_approval" | "approved" | "final";
/**
 * How a quote ended: accepted, rejected, lost (kaybedildi), revised (superseded) or converted
 * into an order.
 */
type QuoteOutcome =
  "accepted" | "rejected" | "lost" | "superseded" | "converted";
/**
 * A decision recorded on a final quote (`setOutcome`): accepted, rejected and lost end it; the
 * customer still considering it (düşünüyor) leaves it open and may be recorded again.
 */
type QuoteDecision = "accepted" | "rejected" | "considering" | "lost";
/** Why a draft is held back from being final (taslak bekletme). */
type HoldReason = "payment_pending";
/** Whether a line is in the offer's price (dahil) or listed outside it (hariç). */
type LineInclusion = "included" | "excluded";
/** Why a final document is closed. */
type ClosedBy = "manual" | "delivered" | "invoiced" | "paid" | "outcome";
/** The kinds of a document's ledger event (`commercialdocument_event`). */
type DocumentEventKind =
  | "cancelled"
  | "closed"
  | "reopened"
  | "accepted"
  | "rejected"
  | "superseded"
  | "considering"
  | "lost"
  | "option_discussed"
  | "sent"
  | "follow_up"
  | "despatch_undelivered"
  | "returned_to_preparer"
  | "held"
  | "released"
  | "export_excluded";
/** How two documents are linked (`belge_baglantisi.tur`). */
type LinkKind = "conversion" | "return" | "revision" | "reference";
/**
 * Who the document is issued to, as it was on the document's day (`cari_anlik`): it stays as
 * printed when the contact changes, and it may be someone else than the account the document
 * posts to (a scholarship paid by a foundation, a course paid by a company).
 */
type Party = {
  readonly name: string;
  readonly taxNumber: string | null;
  readonly taxOffice: string | null;
  readonly address: string | null;
  readonly district: string | null;
  readonly city: string | null;
  readonly country: string | null;
  readonly postalCode: string | null;
  readonly email: string | null;
  readonly phone: string | null;
};
/** A party as given: the name, and any of the rest. */
type PartyInput = {
  readonly name: string;
} & Partial<Omit<Party, "name">>;
/** How goods travel on a dispatch (`sevk_bilgisi`). */
type Shipment = {
  readonly plate: string | null;
  readonly driverName: string | null;
  readonly driverId: string | null;
  readonly carrier: string | null;
  /** The actual moment of shipment (`fiili sevk zamanı`), ISO 8601 UTC. */
  readonly shippedAt: string | null;
};
/**
 * The internet sale fields of an e-Arşiv invoice (internet satışı): where it was sold, how and
 * when it was paid, who carries it and when it was sent.
 */
type InternetSale = {
  /** The web address the sale was made on. */
  readonly webAddress: string;
  /** How it was paid (the payment method's code or name, as the program writes it). */
  readonly paymentMethod: string;
  /** The day it was paid. */
  readonly paymentDate: string;
  /** The carrier's name (taşıyıcı unvanı), or null. */
  readonly carrierName: string | null;
  /** The carrier's VKN (10 digits) or TCKN (11), or null. */
  readonly carrierTaxNumber: string | null;
  /** The day the goods were sent (gönderim tarihi), or null. */
  readonly shippedOn: string | null;
};
/** The internet sale fields as given: the three of the sale, and any of the carrier's. */
type InternetSaleInput = Pick<
  InternetSale,
  "webAddress" | "paymentMethod" | "paymentDate"
> &
  Partial<Pick<InternetSale, "carrierName" | "carrierTaxNumber" | "shippedOn">>;
/**
 * An option of a quote (teklif seçeneği): a set of lines priced on its own beside the lines
 * every option shares. At most four on a quote.
 */
type QuoteOptionInput = {
  /** Letters, digits, `_` and `-`, at most 20; what a line's `option` names. */
  readonly key: string;
  readonly name: string;
  /** Talked over with the customer (konuşulan seçenek). */
  readonly discussed?: boolean;
};
/** An option of a quote as read, with its totals (the shared lines and its own). */
type QuoteOption = {
  readonly key: string;
  readonly name: string;
  readonly discussed: boolean;
  /** The quote's `selectedOption`. */
  readonly selected: boolean;
  readonly totals: DocumentTotals;
};
/** Why a draft was given back to whoever prepared it (`returnToPreparer`), field by field. */
type FixIssue = {
  readonly code: string | null;
  /** The line's place from 0, or null for the header. */
  readonly line: number | null;
  readonly field: string;
  readonly message: string;
};
/** A polymorphic reference (data contract §3.2): `<package short name>.<entity>` and its id. */
type RecordRef = {
  readonly type: string;
  readonly id: string;
};
/** The document discount (belge altı iskonto): an amount, or a share of the lines. */
type DocumentDiscount =
  | {
      readonly amount: Kurus;
    }
  | {
      readonly rate: Pct2;
    };
/**
 * How much of a line's `discountAmount` is its source document's own discount (2.32): a page and a
 * paper show it under the lines, where the source did, never on the line.
 */
type CarriedDiscount = {
  readonly amount: Kurus;
  /** The rate the source's discount was given as; null for an amount, or for two together. */
  readonly rate: Pct2 | null;
  /** The role of the document it comes from. */
  readonly from: DocumentRole;
};
/**
 * What the supplier's invoice has beside the VAT worked out on the lines of a rate: its own VAT
 * less this one, a few kuruş either way. It was said of the lines as they were: once the rate's
 * base (`base`) is another, it counts no more. It is the paper's, so it goes with no document
 * made from it.
 */
type VatCorrection = {
  readonly rate: Pct2;
  readonly difference: Kurus;
  /** What the rate's lines came to without VAT when the supplier's amount was written. */
  readonly base: Kurus;
};
/** The program's own record of a price's origin (`LineInput.priceBasis`). */
type PriceBasis = Readonly<Record<string, unknown>>;
/** One line as given to a draft. Fields an item source knows are filled from it when absent. */
type LineInput = {
  /** A line of the draft being changed keeps its id; left out, a new line. */
  readonly id?: string;
  /** The item (kalem): a product, a variant, a service, any engine's own (`urun.variant`). */
  readonly item?: RecordRef | null;
  readonly itemCode?: string | null;
  readonly description?: string;
  /** In the item's base unit. */
  readonly quantity: Qty4;
  /** GİB's unit code (`C62`, `KGM`, `@handijitcom/tr-codes`). */
  readonly unitCode?: string | null;
  readonly unitPrice?: Price4;
  /** Sequential discounts (`iskonto1_orani` … `iskonto3_orani`), at most three. */
  readonly discountRates?: readonly Pct2[];
  /**
   * An amount off the line after its rates. A line with a `sourceLineId` takes the chain's:
   * its share of the source line's amount discounts, whatever is given here.
   */
  readonly discountAmount?: Kurus;
  /** 2.32: the chain's, as `discountAmount` is: what is given here is not saved. */
  readonly carriedDiscount?: CarriedDiscount | null;
  readonly vatRate?: Pct2;
  readonly exemptionCode?: string | null;
  /**
   * The line's special VAT base (özel matrah, KDV Kanunu madde 23), without VAT and after the
   * line's own discounts: what is left of the price after the bullion's value or the purchase
   * price. VAT is taken on it, and `exemptionCode` is GİB's special base code (801–812). A return
   * line with a `sourceLineId` takes the chain's: its share of the source line's base, whatever
   * is given here. Null or left out: the line has none.
   */
  readonly specialVatBase?: Kurus | null;
  /**
   * What the unit price was worked out from (the day's gold rate and its hour, the grams, the
   * labour), as the program keeps it: a JSON object the package stores, carries on to the
   * documents made from the line and never reads. Null or left out: none.
   */
  readonly priceBasis?: PriceBasis | null;
  readonly otv?: OtvInput | null;
  readonly withholding?: WithholdingInput | null;
  readonly stopajRate?: Pct2 | null;
  readonly stopajCode?: string | null;
  readonly otherTaxes?: readonly OtherTaxInput[];
  /** Whether the line moves stock when its type does; default the item source's, else false. */
  readonly tracksStock?: boolean;
  /** The stock engine's warehouse the line moves (`stok.warehouse`). */
  readonly warehouse?: RecordRef | null;
  /** The line of a final document this one comes from (`kaynak_satir_id`). */
  readonly sourceLineId?: string | null;
  /** When the line is to be delivered (`teslim_tarihi`), an order line's own date. */
  readonly deliveryDate?: string | null;
  /** The lot the line's goods are of (`lot_no`), as printed; the stock engine's lot code. */
  readonly lotCode?: string | null;
  /** The serial numbers of the line's goods (`seri_no`), one a unit of its quantity. */
  readonly serialNumbers?: readonly string[];
  /**
   * The record the line was made from, when the document gathers several (a batch invoice of
   * work orders or accruals: `isemri.work_order`, `tahakkuk.accrual`).
   */
  readonly origin?: RecordRef | null;
  readonly note?: string | null;
  /** `@handijitcom/domain-treasury`'s cost centre the line is booked to (masraf merkezi). */
  readonly costCenterId?: string | null;
  /** `@handijitcom/domain-treasury`'s project the line is booked to. */
  readonly projectId?: string | null;
  /** An offer's line in its price (default) or listed outside it (`excluded`: out of totals). */
  readonly inclusion?: LineInclusion;
  /** The quote option the line belongs to; null for a line every option shares. */
  readonly option?: string | null;
};
/** A draft to create (`taslak_olustur`). */
type DraftInput = {
  readonly type: string;
  readonly date: string;
  /** `HH:MM`. */
  readonly time?: string | null;
  readonly dueDate?: string | null;
  /** The series to number it from; left out, the type's default series on this node. */
  readonly seriesId?: string | null;
  /** The `@handijitcom/domain-party` account the document posts to. */
  readonly accountId?: string | null;
  /** Who it is issued to; left out, from the `partyOf` port for the account. */
  readonly party?: PartyInput | null;
  /** ISO 4217 or a `@handijitcom/tr-codes` unit; default `TRY`. */
  readonly currency?: string;
  /** The document's fixed rate for a foreign currency. */
  readonly rate?: Rate6 | null;
  readonly rateDate?: string | null;
  readonly pricesIncludeVat?: boolean;
  readonly vatRounding?: VatRounding;
  readonly documentDiscount?: DocumentDiscount | null;
  /**
   * 2.32: the discount the sources gave on their whole is not carried on to this document. False or
   * left out: each line has its share of it.
   */
  readonly dropsCarriedDiscount?: boolean;
  /**
   * Where the supplier's VAT is not the one worked out, a rate each; only on a document a
   * supplier wrote (`takesSupplierVat`). A rate no line has is left out.
   */
  readonly vatCorrections?: readonly VatCorrection[];
  /** The e-document invoice type (`fatura_tipi`: `SATIS`, `TEVKIFAT`, `ISTISNA`…). */
  readonly invoiceKind?: string | null;
  /** The e-document scenario (`senaryo`: `TEMELFATURA`, `TICARIFATURA`, `EARSIVFATURA`…). */
  readonly scenario?: string | null;
  readonly validUntil?: string | null;
  /** When the goods are to be delivered (`teslim_tarihi`); a line may have its own. */
  readonly deliveryDate?: string | null;
  readonly deliveryTerms?: string | null;
  readonly paymentMethod?: string | null;
  readonly channel?: string | null;
  readonly channelOrderNo?: string | null;
  readonly shipment?: Partial<Shipment> | null;
  /** An `access` scope (branch, unit) the document belongs to. */
  readonly scopeId?: string | null;
  /** The record the document was made from (`isemri.work_order`, `tahakkuk.accrual`). */
  readonly origin?: RecordRef | null;
  /** An outside identity (Stok Takip's transfer uuid, a marketplace's order). */
  readonly externalRef?: string | null;
  readonly note?: string | null;
  /** The internet sale fields of an e-Arşiv invoice. */
  readonly internetSale?: InternetSaleInput | null;
  /** The template the document is printed with (a `@handijitcom/doc-template` template's id). */
  readonly templateId?: string | null;
  /** A quote's options (at most four); its lines name theirs. */
  readonly options?: readonly QuoteOptionInput[] | null;
  /** The option the quote's totals are of; null for the first. */
  readonly selectedOption?: string | null;
  readonly lines: readonly LineInput[];
};
/** What `updateDraft` takes: the fields to change; `lines`, when given, replaces them all. */
type DraftPatch = Partial<Omit<DraftInput, "type">>;
/** A stored line with its calculated amounts (`belge_satiri`). */
type DocumentLine = {
  readonly id: string;
  readonly documentId: string;
  /** From 1, in the document's order (`sira`). */
  readonly position: number;
  readonly item: RecordRef | null;
  readonly itemCode: string | null;
  readonly description: string;
  readonly quantity: Qty4;
  readonly unitCode: string | null;
  readonly unitPrice: Price4;
  readonly discountRates: readonly Pct2[];
  readonly discountAmount: Kurus;
  /** How much of `discountAmount` is the source document's own discount; null for none. */
  readonly carriedDiscount: CarriedDiscount | null;
  readonly vatRate: Pct2;
  readonly exemptionCode: string | null;
  /** The special VAT base as entered (özel matrah), or null when VAT is on the whole amount. */
  readonly specialVatBase: Kurus | null;
  /** What the unit price was worked out from, as given; null for none. */
  readonly priceBasis: PriceBasis | null;
  readonly otv: OtvInput | null;
  readonly withholding: WithholdingInput | null;
  readonly stopajRate: Pct2 | null;
  readonly stopajCode: string | null;
  readonly otherTaxes: readonly OtherTaxInput[];
  readonly tracksStock: boolean;
  readonly warehouse: RecordRef | null;
  readonly sourceLineId: string | null;
  readonly deliveryDate: string | null;
  readonly lotCode: string | null;
  readonly serialNumbers: readonly string[];
  readonly origin: RecordRef | null;
  readonly note: string | null;
  readonly costCenterId: string | null;
  readonly projectId: string | null;
  readonly inclusion: LineInclusion;
  readonly option: string | null;
  /** `miktar × birim_fiyat`, rounded. */
  readonly grossAmount: Kurus;
  readonly lineDiscount: Kurus;
  /** The line's share of the document discount (`dagitilan_iskonto`). */
  readonly allocatedDiscount: Kurus;
  /** The tax base (`matrah`). */
  readonly baseAmount: Kurus;
  readonly otvAmount: Kurus;
  readonly otherTaxAmount: Kurus;
  readonly vatAmount: Kurus;
  readonly withholdingAmount: Kurus;
  readonly stopajAmount: Kurus;
  /** `matrah + ÖTV + other taxes + KDV` (`satir_toplami`). */
  readonly lineTotal: Kurus;
  /** `lineTotal − tevkifat − stopaj`. */
  readonly payableAmount: Kurus;
  readonly version: number;
};
/** A document's totals (`belge.satir_toplami` … `odenecek_tutar`), in its currency. */
type DocumentTotals = {
  readonly lineTotal: Kurus;
  readonly discountTotal: Kurus;
  readonly documentDiscount: Kurus;
  /** Σ matrah. */
  readonly subtotal: Kurus;
  readonly otvTotal: Kurus;
  readonly otherTaxTotal: Kurus;
  readonly vatTotal: Kurus;
  readonly withholdingTotal: Kurus;
  readonly stopajTotal: Kurus;
  readonly grandTotal: Kurus;
  /** `genel_toplam − tevkifat − stopaj` (`odenecek_tutar`): what the account owes. */
  readonly payable: Kurus;
};
/** The totals in lira at the document's rate (for a TRY document, the same amounts). */
type BaseTotals = {
  readonly subtotal: Kurus;
  readonly otvTotal: Kurus;
  readonly otherTaxTotal: Kurus;
  readonly vatTotal: Kurus;
  readonly withholdingTotal: Kurus;
  readonly stopajTotal: Kurus;
  readonly grandTotal: Kurus;
  readonly payable: Kurus;
};
/** What a tax beside VAT comes to on a document. */
type OtherTaxTotal = {
  /** The tax as a reader knows it: "Konaklama vergisi", "ÖTV". */
  readonly name: string;
  /** What it adds to the document, below zero for one that is withheld (stopaj). */
  readonly amount: Kurus;
};
/** A document as read: the row, its lines, its breakdown and its state. */
type CommercialDocument = {
  readonly id: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly type: string;
  readonly role: DocumentRole;
  readonly direction: DocumentDirection;
  /** The effective state. */
  readonly status: DocumentStatus;
  /** The state the row stores. */
  readonly storedStatus: StoredStatus;
  readonly seriesId: string | null;
  /** The number: the series' (or, for an owner-numbered type, its owner's); null for a draft. */
  readonly number: string | null;
  readonly revisionNo: number;
  /** The revision this one revises, or null. */
  readonly revisionOf: string | null;
  readonly date: string;
  readonly time: string | null;
  readonly dueDate: string | null;
  readonly accountId: string | null;
  readonly party: Party | null;
  readonly currency: string;
  readonly rate: Rate6 | null;
  readonly rateDate: string | null;
  readonly pricesIncludeVat: boolean;
  readonly vatRounding: VatRounding;
  readonly documentDiscountInput: DocumentDiscount | null;
  /** Whether a final order's discount was changed since (`setDocumentDiscount`). */
  readonly isDiscountChanged: boolean;
  readonly dropsCarriedDiscount: boolean;
  /** What the supplier's VAT is beside the one worked out, a rate each; empty for none. */
  readonly vatCorrections: readonly VatCorrection[];
  readonly invoiceKind: string | null;
  readonly scenario: string | null;
  readonly validUntil: string | null;
  /** When the goods are to be delivered: an order's day changes as agreed (`recordDeliveryDate`). */
  readonly deliveryDate: string | null;
  readonly deliveryTerms: string | null;
  readonly paymentMethod: string | null;
  readonly channel: string | null;
  readonly channelOrderNo: string | null;
  readonly shipment: Shipment | null;
  readonly scopeId: string | null;
  readonly origin: RecordRef | null;
  readonly externalRef: string | null;
  /** The number of the printed form it was written on (`recordFormNumber`), or null. */
  readonly formNumber: string | null;
  readonly note: string | null;
  readonly totals: DocumentTotals;
  /**
   * The taxes beside VAT and its withholding, each name once, so that `subtotal + vatTotal + Σ
   * amount − withholdingTotal` is `payable`; a row of a list has them too.
   */
  readonly otherTaxes: readonly OtherTaxTotal[];
  /** The lira totals: stored when the document is final, worked out for a draft. */
  readonly baseTotals: BaseTotals | null;
  readonly lines: readonly DocumentLine[];
  /** The tax breakdown (`belge_vergisi`): stored when final, worked out for a draft. */
  readonly taxes: readonly TaxBreakdownRow[];
  /** The ledger movement the final document posted, or null. */
  readonly movementId: string | null;
  /** What is still unpaid of a final invoice's posting (from domain-party), or null. */
  readonly openAmount: Kurus | null;
  /**
   * How far a final order or dispatch was carried on, its lines together; null for any other
   * document. A row of a list has it too, so a list tells a part delivered order without asking
   * for its lines.
   */
  readonly progress: DocumentProgress | null;
  /** How much of a final invoice was given back by its returns; null for any other document. */
  readonly returnState: SalesInvoiceReturnState | null;
  readonly finalizedAt: string | null;
  readonly outcome: QuoteOutcome | null;
  readonly closedBy: ClosedBy | null;
  readonly cancelledAt: string | null;
  readonly cancelReason: string | null;
  /** Who wrote the document first (the preparer, `olusturan`). */
  readonly createdBy: string | null;
  readonly internetSale: InternetSale | null;
  readonly templateId: string | null;
  /** Why a draft is held back from being final, or null. */
  readonly holdReason: HoldReason | null;
  /** What the preparer is to fix (`needs_fix`), or null. */
  readonly fixIssues: readonly FixIssue[] | null;
  /** A quote's options with their totals; empty when it has none. */
  readonly options: readonly QuoteOption[];
  /**
   * A quote's chosen option: the accepted one, else the selected; null without options and when
   * none is chosen (then `setOutcome("accepted")` without an option and `convert` refuse
   * `OPTION_REQUIRED`).
   */
  readonly selectedOption: string | null;
  /**
   * The option the document's totals, base totals and breakdown are of: `selectedOption`, else
   * the first; null without options. Each option's totals are in `options`.
   */
  readonly pricedOption: string | null;
  /** A quote's last decision (`setOutcome`), and its reason. */
  readonly decision: QuoteDecision | null;
  readonly decisionReason: string | null;
  /** When the document was last sent (`recordSent`), or null. */
  readonly sentAt: string | null;
  /** Taken out of the accounting export (`excludeFromExport`, aktarımdan çıkar). */
  readonly exportExcluded: boolean;
  /** When the receiver rejected the document (e-document commercial rejection), and why. */
  readonly rejectedAt: string | null;
  readonly rejectReason: string | null;
  /**
   * The number of the e-Fatura or e-Arşiv invoice issued for this document (on GİB's portal or
   * through an integrator), as the user recorded it (`recordEDocument`), or null.
   */
  readonly eDocumentNumber: string | null;
  /** The ETTN (UUID) of that e-document, in capitals, or null. */
  readonly eDocumentUuid: string | null;
};
/** A row of the document list. */
type DocumentSummary = Omit<CommercialDocument, "lines" | "taxes">;
/** What a list of documents is ordered by. */
type DocumentSortKey =
  | "number"
  | "type"
  | "date"
  | "dueDate"
  | "party"
  | "status"
  | "currency"
  | "subtotal"
  | "vatTotal"
  | "withholdingTotal"
  | "payable"
  | "eDocumentNumber"
  | "finalizedAt"
  | "createdAt"
  | "updatedAt";
/** What `list` takes. */
type DocumentQuery = {
  readonly types?: readonly string[];
  readonly direction?: DocumentDirection;
  readonly status?: readonly DocumentStatus[];
  readonly accountId?: string;
  /** Documents of any of these accounts; none (or an empty list) is every account. Taken
   * together with `accountId` when both are given. */
  readonly accountIds?: readonly string[];
  readonly dateFrom?: string;
  readonly dateTo?: string;
  /** Folded words matched at the start of the number's, the party's and the note's words. */
  readonly search?: string;
  /** Documents `search` finds whatever their own words are: those a host finds by its own (a plate). */
  readonly searchIds?: readonly string[];
  /** The record a document was made from: its own origin, or a live line's (a batch invoice). */
  readonly origin?: RecordRef;
  /** The same for any of these records; none (or an empty list) is every document. */
  readonly origins?: readonly RecordRef[];
  /**
   * The order: text the Turkish way, a state by its place in a document's life, a document
   * without the value last either way; ties newest first. Default newest first (date, number).
   */
  readonly sort?: {
    readonly by: DocumentSortKey;
    readonly direction: "asc" | "desc";
  };
  /** Drafts held back for this reason (Tahsilat Bekleyenler: `payment_pending`). */
  readonly holdReason?: HoldReason;
  /**
   * `true`: the final documents that are not cancelled and have no e-document's number recorded;
   * `false`: every other one.
   */
  readonly lacksEDocument?: boolean;
  /** Whether a document its receiver rejected still counts for `lacksEDocument`. Default true. */
  readonly rejectedNeedsEDocument?: boolean;
  /**
   * How a quote ended, any of these. One without an outcome is `waiting`, or `expired` once its
   * last valid day is before `asOf`; without `asOf` nothing is expired.
   */
  readonly outcome?: readonly (QuoteOutcome | "waiting" | "expired")[];
  /** The day `outcome` tells an expired quote from a waiting one on. */
  readonly asOf?: string;
  /** The last valid day from this day on; a document without one is left out. */
  readonly validUntilFrom?: string;
  /** The last valid day up to this day; a document without one is left out. */
  readonly validUntilTo?: string;
  readonly limit?: number;
  readonly offset?: number;
};
/** A number series (`numara_serisi`). */
type Series = {
  readonly id: string;
  readonly version: number;
  /** Three capital letters or digits: the number's first part (GİB: `[A-Z0-9]{3}`). */
  readonly prefix: string;
  readonly name: string;
  readonly documentType: string;
  /** The e-document kind the series is for (`efatura`, `earsiv`, `eirsaliye`…), or null. */
  readonly eDocumentType: string | null;
  readonly channel: string | null;
  readonly scopeId: string | null;
  /** The node that issues its numbers (data contract §11.5); only it may. */
  readonly nodeId: string;
  readonly isDefault: boolean;
  readonly isActive: boolean;
};
/** What `series.create` takes. */
type SeriesInput = {
  readonly prefix: string;
  readonly name: string;
  readonly documentType: string;
  readonly eDocumentType?: string | null;
  readonly channel?: string | null;
  readonly scopeId?: string | null;
  readonly isDefault?: boolean;
  readonly isActive?: boolean;
};
/** How far a final line has been carried on (`teslim_edilen_miktar`, `faturalanan_miktar`). */
type LineProgress = {
  readonly lineId: string;
  readonly quantity: Qty4;
  readonly delivered: Qty4;
  readonly invoiced: Qty4;
  readonly returned: Qty4;
  /**
   * What the receiver did not take of a dispatch line (`despatch_undelivered`): it is neither
   * delivered against its order nor left to invoice. Present only when above zero.
   */
  readonly undelivered?: Qty4;
};
/** The quantities of a final order's or dispatch's lines added up (`LineProgress`). */
type DocumentProgress = {
  readonly quantity: Qty4;
  readonly delivered: Qty4;
  readonly invoiced: Qty4;
  readonly returned: Qty4;
  /** What the receiver did not take of a dispatch. */
  readonly undelivered: Qty4;
};
/** A final line still open for a conversion: what is left of it for the target. */
type RemainingLine = LineProgress & {
  readonly documentId: string;
  readonly position: number;
  readonly description: string;
  /** What may still be carried into the asked role; null when the role has no limit. */
  readonly remaining: Qty4 | null;
};
/** A link between two documents (`belge_baglantisi`). */
type DocumentLink = {
  readonly id: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly kind: LinkKind;
  readonly createdAt: string;
};
/** A dispatch with lines not yet invoiced (faturalanmamış irsaliye). */
type UninvoicedDispatch = {
  readonly documentId: string;
  readonly type: string;
  readonly number: string | null;
  readonly date: string;
  readonly accountId: string | null;
  readonly partyName: string | null;
  /** Days from the dispatch's date to the asked day. */
  readonly daysOpen: number;
  readonly lines: readonly {
    readonly lineId: string;
    readonly description: string;
    readonly quantity: Qty4;
    readonly invoiced: Qty4;
    readonly remaining: Qty4;
  }[];
};
/**
 * A line the stock engine moves when the document is final (and takes back when it is
 * cancelled), with the line's identity as the source of the movement (`commercialdocument.line`).
 */
type StockLine = {
  readonly lineId: string;
  readonly item: RecordRef;
  readonly warehouse: RecordRef | null;
  readonly effect: Exclude<StockEffect, "none">;
  readonly quantity: Qty4;
  readonly unitCode: string | null;
  /** The line it comes from (an order line whose reservation a delivery releases), or null. */
  readonly sourceLineId: string | null;
  /**
   * How much of `sourceLineId`'s reservation this line releases (`commercialdocument.finalized`) or takes
   * back (`commercialdocument.cancelled`): its quantity when the source is an open order's stock line, 0 when the
   * source holds no reservation (an offer, a purchase order, a dispatch or an invoice line, an
   * order closed by hand, whose close released its rest already). The engine moves reservations
   * by this and by the `reserve` lines only, never by `sourceLineId` alone.
   */
  readonly release: Qty4;
  /** The line's lot (`lot_no`), for the engine's lot movement; null when none is written. */
  readonly lotCode: string | null;
  /** The line's serial numbers (`seri_no`), for the engine's serial movements. */
  readonly serialNumbers: readonly string[];
};
/** One thing that stops a document from being final, with a Turkish sentence. */
type DocumentIssueCode =
  | TaxIssueCode
  | "TYPE_UNKNOWN"
  | "DATE_INVALID"
  | "DUE_BEFORE_DATE"
  | "VALID_UNTIL_BEFORE_DATE"
  | "ACCOUNT_REQUIRED"
  | "PARTY_REQUIRED"
  | "LINES_REQUIRED"
  | "LINE_DESCRIPTION_REQUIRED"
  | "LINE_QUANTITY_ZERO"
  | "UNIT_UNKNOWN"
  | "STOCK_ITEM_REQUIRED"
  | "DELIVERY_BEFORE_DATE"
  | "SERIAL_COUNT_MISMATCH"
  | "SERIAL_DUPLICATE";
type DocumentIssue = {
  readonly code: DocumentIssueCode;
  readonly line: number | null;
  readonly field: string;
  readonly message: string;
};
/** A line's changes between two revisions. */
type RevisionLineChange = {
  readonly key: string;
  readonly description: string;
  readonly change: "added" | "removed" | "changed";
  readonly before: {
    readonly quantity: Qty4;
    readonly unitPrice: Price4;
    readonly lineTotal: Kurus;
  } | null;
  readonly after: {
    readonly quantity: Qty4;
    readonly unitPrice: Price4;
    readonly lineTotal: Kurus;
  } | null;
};
/** What `compareRevisions` answers. */
type RevisionComparison = {
  readonly lines: readonly RevisionLineChange[];
  readonly grandTotalBefore: Kurus;
  readonly grandTotalAfter: Kurus;
  /** `after − before`. */
  readonly grandTotalDifference: Kurus;
};
/**
 * What an item source answers for an item (kalem kaynağı arayüzü, ön muhasebe Ö4): the package
 * knows no product table; an engine registers a source for each item type it offers.
 */
type ItemInfo = {
  readonly code: string | null;
  readonly name: string;
  readonly unitCode: string | null;
  readonly unitPrice?: Price4 | null;
  readonly vatRate?: Pct2 | null;
  readonly exemptionCode?: string | null;
  readonly otv?: OtvInput | null;
  readonly withholding?: WithholdingInput | null;
  readonly stopajRate?: Pct2 | null;
  /** Whether the item is kept in stock (a good, not a service). */
  readonly tracksStock: boolean;
};
/** An item source of one item type (`urun.variant`, `uye.service`). */
type ItemSource = {
  readonly get: (id: string) => ItemInfo | null;
};
/** A vehicle card (araç): the plate a dispatch's shipment is driven under. */
type Vehicle = {
  readonly id: string;
  readonly version: number;
  /** A civil Turkish plate written `34 ABC 123`. */
  readonly plate: string;
};
/** A driver card (şoför): the name and TCKN a dispatch's shipment names. */
type Driver = {
  readonly id: string;
  readonly version: number;
  readonly name: string;
  /** 11 digits with their check digits. */
  readonly tckn: string;
};
/** What the receiver did not take of a dispatch's line (Teslim Edilmeyenler). */
type UndeliveredLine = {
  readonly eventId: string;
  readonly documentId: string;
  readonly number: string | null;
  readonly date: string;
  readonly accountId: string | null;
  readonly partyName: string | null;
  readonly lineId: string;
  readonly position: number;
  readonly description: string;
  readonly quantity: Qty4;
  readonly reason: string | null;
  /** The day the receiver's answer is recorded for. */
  readonly recordedOn: string | null;
};
/** A row of a document's event ledger (`commercialdocument_event`). */
type DocumentEventRecord = {
  readonly id: string;
  readonly kind: DocumentEventKind;
  readonly reason: string | null;
  readonly date: string | null;
  readonly lineId: string | null;
  readonly quantity: Qty4 | null;
  readonly option: string | null;
  /** A channel or a hold reason, by kind. */
  readonly value: string | null;
  /** A follow-up's key (`recordFollowUp`). */
  readonly key: string | null;
  readonly createdAt: string;
  readonly createdBy: string | null;
};

export type {
  CarriedDiscount,
  AccountEffect,
  BaseTotals,
  ClosedBy,
  CommercialDocument,
  DocumentDirection,
  DocumentDiscount,
  DocumentEventKind,
  DocumentEventRecord,
  DocumentIssue,
  DocumentIssueCode,
  DocumentLine,
  DocumentLink,
  DocumentQuery,
  DocumentRole,
  DocumentSortKey,
  DocumentStatus,
  DocumentSummary,
  DocumentTotals,
  DocumentTypeDefinition,
  DocumentTypeInput,
  DraftInput,
  DraftPatch,
  Driver,
  FixIssue,
  HoldReason,
  InternetSale,
  InternetSaleInput,
  ItemInfo,
  ItemSource,
  LineInclusion,
  LineInput,
  DocumentProgress,
  LineProgress,
  LinkKind,
  NumberedBy,
  OtherTaxTotal,
  Party,
  PartyInput,
  PriceBasis,
  QuoteDecision,
  QuoteOption,
  QuoteOptionInput,
  QuoteOutcome,
  RecordRef,
  RemainingLine,
  RevisionComparison,
  RevisionLineChange,
  Series,
  SeriesInput,
  Shipment,
  StockEffect,
  StockLine,
  StoredStatus,
  UndeliveredLine,
  UninvoicedDispatch,
  Vehicle,
  VatCorrection,
};
