import type { DataContext } from "@handijitcom/data/sqlite";
import {
  calculateCommercialDocument,
  validateDocument,
} from "@handijitcom/domain-commercial-document";
import type {
  DocumentCalculation,
  DocumentDiscount,
  CommercialDocument,
  DocumentIssue,
  DocumentEventRecord,
  DocumentLink,
  DocumentQuery,
  DocumentSummary,
  DocumentTypeDefinition,
  DraftInput,
  DraftPatch,
  FixIssue,
  HoldReason,
  QuoteDecision,
  RemainingLine,
  RevisionComparison,
  UndeliveredLine,
  UninvoicedDispatch,
} from "@handijitcom/domain-commercial-document";

import { createAccountMerge } from "./account-merge";
import type { MovePartyAccount } from "./account-merge";
import {
  compareRevisions,
  convert,
  linksOf,
  rebuildProgress,
  remainingLines,
  revise,
  uninvoicedDispatches,
} from "./chain";
import type { ConvertOptions, UninvoicedQuery } from "./chain";
import { createDriverApi, createVehicleApi } from "./cards";
import type { DriverApi, VehicleApi } from "./cards";
import { createContext } from "./context";
import type { CommercialDocumentServiceOptions } from "./context";
import {
  recordDeliveryDate,
  recordDispatchNumber,
  recordEDocument,
  recordFormNumber,
} from "./e-document";
import type { EDocumentInput } from "./e-document";
import {
  createDraft,
  exemptDraft,
  issuesOf,
  moveApproval,
  normalizeDraft,
  removeDraft,
  restoreDraft,
  updateDraft,
} from "./drafts";
import {
  eventsOf,
  excludeFromExport,
  markDiscussed,
  recordFollowUp,
  recordSent,
  recordUndelivered,
  returnToPreparer,
  setHold,
  undeliveredLines,
} from "./events";
import type { UndeliveredInput, UndeliveredQuery } from "./events";
import {
  addReference,
  cancel,
  finalize,
  reject,
  setClosed,
  setOutcome,
} from "./finalize";
import type { FinalizeOptions } from "./finalize";
import { setDocumentDiscount } from "./order-discount";
import type { DocumentDiscountChange } from "./order-discount";
import { getDocument, listDocuments } from "./read";
import { createSeriesApi } from "./series";
import type { SeriesApi } from "./series";

/**
 * The document module's service face (`CommercialDocumentService`, engine specification §14): what screens,
 * engines and other modules call; every write in one database transaction, under the optimistic
 * lock. Other modules never write the module's tables with SQL.
 */
type CommercialDocumentService = {
  /** The document types of the program: the built-in ones and a sector package's. */
  readonly types: () => readonly DocumentTypeDefinition[];
  readonly series: SeriesApi;
  /** Creates a draft (`taslak_olustur`); lines take what they leave out from their item source. */
  readonly createDraft: (input: DraftInput) => CommercialDocument;
  /** Changes a draft; `lines`, when given, replaces them (a line keeping its id changes). */
  readonly updateDraft: (
    id: string,
    version: number,
    patch: DraftPatch
  ) => CommercialDocument;
  /** Soft-deletes a draft. */
  /**
   * Writes GİB's exemption code on a draft's lines without VAT: those given, else those that do
   * not say why, else all of them.
   */
  readonly exempt: (
    id: string,
    version: number,
    code: string,
    lineIds?: readonly string[]
  ) => CommercialDocument;
  readonly removeDraft: (id: string, version: number) => void;
  /** Brings a soft-deleted draft back. */
  readonly restoreDraft: (id: string, version: number) => CommercialDocument;
  /** The calculation of a draft that is not saved (`hesapla`): what the editor shows per key. */
  readonly calculate: (input: DraftInput) => DocumentCalculation & {
    readonly issues: readonly DocumentIssue[];
  };
  /** What stops a saved draft from being final (`dogrula`); empty when nothing does. */
  readonly validate: (id: string) => DocumentIssue[];
  readonly requestApproval: (id: string, version: number) => CommercialDocument;
  readonly approve: (id: string, version: number) => CommercialDocument;
  readonly rejectApproval: (id: string, version: number) => CommercialDocument;
  /**
   * Makes a draft final in one transaction (`kesinlestir`): numbered from `seriesId` (or the
   * type's default series), or with the owner's `number` for a type its owner numbers (a
   * receipt: domain-treasury's makbuz number, catalog Ç26). A return may be numbered from the
   * series of the document it gives back (`EFT`, `SFT`). `scenario` is the e-document scenario
   * it is issued with, over the draft's.
   */
  readonly finalize: (
    id: string,
    version: number,
    options?: FinalizeOptions
  ) => CommercialDocument;
  /** Cancels a final document by reversal (`iptal_et`), today by default; a reason may be given. */
  readonly cancel: (
    id: string,
    input?: { reason?: string | null; date?: string }
  ) => CommercialDocument;
  /** A draft of another type from final documents, with what is left of their lines. */
  readonly convert: (
    sourceIds: readonly string[],
    targetType: string,
    options: ConvertOptions
  ) => CommercialDocument;
  /** A new revision of a final, open quote, as a draft. */
  readonly revise: (id: string) => CommercialDocument;
  readonly compareRevisions: (
    beforeId: string,
    afterId: string
  ) => RevisionComparison;
  /** Closes a final order, dispatch, quote or proforma by hand. */
  readonly close: (id: string, reason?: string | null) => CommercialDocument;
  /** Opens a document closed by hand again. */
  readonly reopen: (id: string) => CommercialDocument;
  /**
   * Records a decision on a final, open quote: accepted, rejected or lost end it, `considering`
   * leaves it open. Accepting a quote with options names the option (its selected one when
   * left out).
   */
  readonly setOutcome: (
    id: string,
    outcome: QuoteDecision,
    reason?: string | null,
    option?: string | null
  ) => CommercialDocument;
  /** Links two final documents for reference. */
  readonly addReference: (sourceId: string, targetId: string) => void;
  readonly get: (id: string) => CommercialDocument | null;
  readonly list: (query?: DocumentQuery) => {
    rows: DocumentSummary[];
    total: number;
  };
  /** A document's links, both ways (the invoice's dispatches, the order's invoices). */
  readonly links: (id: string) => DocumentLink[];
  /** A final document's lines with their progress and what is left for a target type. */
  readonly remaining: (
    documentId: string,
    targetType: string
  ) => RemainingLine[];
  /** The final dispatches with lines not yet invoiced. */
  readonly uninvoicedDispatches: (
    query: UninvoicedQuery
  ) => UninvoicedDispatch[];
  /** Rebuilds the derived progress (after a sync package, or to check). */
  readonly rebuildProgress: () => { checked: number; fixed: number };
  /** The vehicle cards of dispatches (`commercialdocument_vehicle`). */
  readonly vehicles: VehicleApi;
  /** The driver cards of dispatches (`commercialdocument_driver`). */
  readonly drivers: DriverApi;
  /**
   * Records that the receiver rejected a final invoice or return (e-document commercial
   * rejection): `rejected`, its posting reversed, `commercialdocument.rejected` with the stock to reverse.
   */
  readonly reject: (
    id: string,
    input: { reason: string; date: string }
  ) => CommercialDocument;
  /** Records what the receiver did not take of a final dispatch's lines (Teslim Edilmeyenler). */
  readonly recordUndelivered: (
    id: string,
    input: UndeliveredInput
  ) => CommercialDocument;
  /** The dispatch lines their receivers did not take. */
  readonly undelivered: (query?: UndeliveredQuery) => UndeliveredLine[];
  /** Gives drafts back to their preparer to fix (`needs_fix`) until they are saved again. */
  readonly returnToPreparer: (
    ids: readonly string[],
    issues: readonly Partial<FixIssue>[]
  ) => CommercialDocument[];
  /** Holds a draft back from being final, or releases it (`null`). */
  readonly setHold: (
    id: string,
    reason: HoldReason | null
  ) => CommercialDocument;
  /** Marks a quote's option as talked over with the customer. */
  readonly markDiscussed: (id: string, option: string) => CommercialDocument;
  /** Records that a final document was sent, and how. */
  readonly recordSent: (
    id: string,
    input: { channel: string; date?: string | null }
  ) => CommercialDocument;
  /** Records a follow-up of a final document once per key; answers whether it is new. */
  readonly recordFollowUp: (
    id: string,
    key: string,
    note?: string | null
  ) => boolean;
  /** Takes a final (or cancelled) document out of the accounting export. */
  readonly excludeFromExport: (
    id: string,
    reason?: string | null
  ) => CommercialDocument;
  /** A document's event ledger, oldest first. */
  readonly events: (id: string) => DocumentEventRecord[];
  /**
   * Records the e-Fatura or e-Arşiv invoice a final sales invoice or return was issued as (its
   * 16-character number and its ETTN, a blank one cleared), so the two are matched.
   */
  readonly recordEDocument: (
    id: string,
    input: EDocumentInput
  ) => CommercialDocument;
  /**
   * Records the number of the sevk irsaliyesi (an e-İrsaliye's or a printed form's) a final
   * dispatch's goods left with; null clears it.
   */
  readonly recordDispatchNumber: (
    id: string,
    number: string | null
  ) => CommercialDocument;
  /**
   * Records the day a final order's goods are now to be delivered (the buyer put it off); null goes
   * back to the order's own.
   */
  readonly recordDeliveryDate: (
    id: string,
    date: string | null
  ) => CommercialDocument;
  /**
   * 2.32: changes the discount of a final, open order without an invoice (null takes it off) and
   * answers the one before, to undo it with. A draft's is changed with `updateDraft`.
   */
  readonly setDocumentDiscount: (
    id: string,
    discount: DocumentDiscount | null
  ) => DocumentDiscountChange;
  /**
   * Records the number of the printed form a final document was written on; null
   * clears it.
   */
  readonly recordFormNumber: (
    id: string,
    number: string | null
  ) => CommercialDocument;
  /**
   * Moves the documents of one party account to another, for domain-party's `onAccountMerge`.
   * What a final document says stays as it was issued. Answers how many rows moved per
   * `table.column`.
   */
  readonly movePartyAccount: MovePartyAccount;
};

/**
 * The document module's service over the host's data context (`CommercialDocumentService`). The tables must
 * be migrated (`migrateCommercialDocumentSchema` after `@handijitcom/domain-party`'s).
 */
const createCommercialDocumentService = (
  data: DataContext,
  options: CommercialDocumentServiceOptions = {}
): CommercialDocumentService => {
  const ctx = createContext(data, options);
  return {
    types: () => ctx.types.list(),
    series: createSeriesApi(ctx),
    createDraft: (input) => createDraft(ctx, input),
    updateDraft: (id, version, patch) => updateDraft(ctx, id, version, patch),
    exempt: (id, version, code, lineIds) =>
      exemptDraft(ctx, id, version, code, lineIds),
    removeDraft: (id, version) => {
      removeDraft(ctx, id, version);
    },
    restoreDraft: (id, version) => restoreDraft(ctx, id, version),
    calculate: (input) => {
      const type = ctx.type(input.type);
      const draft = normalizeDraft(ctx, input, null);
      const calculation = calculateCommercialDocument(draft);
      return {
        ...calculation,
        issues: validateDocument(draft, type, {
          texts: ctx.texts,
          calculation,
        }),
      };
    },
    validate: (id) => issuesOf(ctx, ctx.documentRow(id)),
    requestApproval: (id, version) => moveApproval(ctx, id, version, "request"),
    approve: (id, version) => moveApproval(ctx, id, version, "approve"),
    rejectApproval: (id, version) => moveApproval(ctx, id, version, "reject"),
    finalize: (id, version, finalizeOptions) =>
      finalize(ctx, id, version, finalizeOptions),
    cancel: (id, input) => cancel(ctx, id, input),
    convert: (sourceIds, targetType, convertOptions) =>
      convert(ctx, sourceIds, targetType, convertOptions),
    revise: (id) => revise(ctx, id),
    compareRevisions: (beforeId, afterId) =>
      compareRevisions(ctx, beforeId, afterId),
    close: (id, reason = null) => setClosed(ctx, id, true, reason),
    reopen: (id) => setClosed(ctx, id, false, null),
    setOutcome: (id, outcome, reason = null, option = null) =>
      setOutcome(ctx, id, outcome, reason, option),
    addReference: (sourceId, targetId) => {
      addReference(ctx, sourceId, targetId);
    },
    get: (id) => getDocument(ctx, id),
    list: (query) => listDocuments(ctx, query),
    links: (id) => linksOf(ctx, id),
    remaining: (documentId, targetType) =>
      remainingLines(ctx, documentId, targetType),
    uninvoicedDispatches: (query) => uninvoicedDispatches(ctx, query),
    rebuildProgress: () => rebuildProgress(ctx),
    vehicles: createVehicleApi(ctx),
    drivers: createDriverApi(ctx),
    reject: (id, input) => reject(ctx, id, input),
    recordUndelivered: (id, input) => recordUndelivered(ctx, id, input),
    undelivered: (query) => undeliveredLines(ctx, query),
    returnToPreparer: (ids, issues) => returnToPreparer(ctx, ids, issues),
    setHold: (id, reason) => setHold(ctx, id, reason),
    markDiscussed: (id, option) => markDiscussed(ctx, id, option),
    recordSent: (id, input) => recordSent(ctx, id, input),
    recordFollowUp: (id, key, note = null) =>
      recordFollowUp(ctx, id, key, note),
    excludeFromExport: (id, reason = null) =>
      excludeFromExport(ctx, id, reason),
    events: (id) => eventsOf(ctx, id),
    recordEDocument: (id, input) => recordEDocument(ctx, id, input),
    recordDeliveryDate: (id, date) => recordDeliveryDate(ctx, id, date),
    recordDispatchNumber: (id, number) => recordDispatchNumber(ctx, id, number),
    setDocumentDiscount: (id, discount) =>
      setDocumentDiscount(ctx, id, discount),
    recordFormNumber: (id, number) => recordFormNumber(ctx, id, number),
    movePartyAccount: createAccountMerge(data),
  };
};

export { createCommercialDocumentService };
export type { CommercialDocumentService };
