import { formatMoney } from "@handijitcom/app-kit";
import type { Kurus } from "@handijitcom/decimal";
import {
  CommercialDocumentError,
  commercialDocumentError,
  breakdownRows,
  documentRecordLines,
  isCommercialDocumentError,
  mergeCommercialDocumentTexts,
  untaxedLines,
} from "@handijitcom/domain-commercial-document";
import type {
  CommercialDocument,
  CommercialDocumentTextOverrides,
  DocumentQuery,
  DocumentRecordRow,
  DocumentSortKey,
  DocumentStatus,
  DocumentSummary,
  DraftPatch,
  RecordRef,
} from "@handijitcom/domain-commercial-document";

import { pageOf } from "./record-list";
import type {
  RecordFilterValue,
  RecordItem,
  RecordList,
  RecordListQuery,
  RecordRow,
  RecordSave,
  RecordValues,
} from "./record-list";
import type { CommercialDocumentService } from "./service";

/** What an engine's filter may ask of the documents: what no filter of the package asks. */
type DocumentFilterQuery = Pick<
  DocumentQuery,
  | "asOf"
  | "direction"
  | "holdReason"
  | "lacksEDocument"
  | "outcome"
  | "rejectedNeedsEDocument"
  | "validUntilFrom"
  | "validUntilTo"
>;

/**
 * An engine's own filter: whether a row passes, which reads every matching document, or what it
 * asks of the documents (`query`), which reads only the page.
 */
type DocumentRecordFilter =
  | ((row: DocumentRecordRow & RecordRow, value: RecordFilterValue) => boolean)
  | { readonly query: (value: RecordFilterValue) => DocumentFilterQuery };

/** The documents as `@handijitcom/engine-kit`'s `RecordService`: `serviceRecordOps` takes it. */
type DocumentRecordService = {
  readonly list: (
    query: RecordListQuery
  ) => RecordList<DocumentRecordRow & RecordRow>;
  readonly get: (id: string) => (DocumentRecordRow & RecordRow) | null;
  /** Changes a draft's header; a new document comes from its source, never from here. */
  readonly save: (save: RecordSave, previous: RecordRow | null) => string;
  readonly remove: (item: RecordItem) => void;
  readonly restore: (item: RecordItem) => DocumentRecordRow & RecordRow;
};

type DocumentRecordOptions = {
  /** The document types the record holds; another type's document is not there for it. */
  readonly types: readonly string[];
  /**
   * The record the documents are made from (a work order, a receipt): its type (`<package>.<entity>`),
   * the row's field that holds its id and the filter that asks for it (default none).
   */
  readonly origin?: {
    readonly type: string;
    readonly field: string;
    readonly filter?: string;
  };
  /**
   * The engine's own columns, written over the package's (`open_amount` when the debt comes from
   * the engine's records). The list may be ordered by them too.
   */
  readonly row?: (
    document: DocumentSummary
  ) => Readonly<Record<string, unknown>>;
  /**
   * The ids of the documents the engine's own columns find for what was typed (a plate, a room):
   * the list's search answers them beside those its own words find.
   */
  readonly search?: (text: string) => readonly string[];
  /** Columns of the open record only, which cost too much for every row of a list. */
  readonly detail?: (
    document: CommercialDocument
  ) => Readonly<Record<string, unknown>>;
  /**
   * The engine's own filters by id (`unpaid`). `status`, `type`, `account` and `date` are the
   * package's.
   */
  readonly filters?: Readonly<Record<string, DocumentRecordFilter>>;
  /**
   * The draft's fields a save may write, by the record's name. Default the day, the due day and
   * the note; a save changes only those it gives.
   */
  readonly header?: Readonly<Record<string, keyof DraftPatch & string>>;
  /** The program's words over `COMMERCIAL_DOCUMENT_TEXTS`. */
  readonly texts?: CommercialDocumentTextOverrides;
};

/** The row's fields `list` orders by itself; any other is ordered from the rows. */
const SORTS: Readonly<Record<string, DocumentSortKey>> = {
  number: "number",
  document_type: "type",
  date: "date",
  due_date: "dueDate",
  party_name: "party",
  // An account goes by its name.
  account: "party",
  status: "status",
  currency: "currency",
  subtotal: "subtotal",
  vat_total: "vatTotal",
  withholding_total: "withholdingTotal",
  payable: "payable",
  e_document_number: "eDocumentNumber",
  finalized_at: "finalizedAt",
  created_at: "createdAt",
  updated_at: "updatedAt",
};

const HEADER = { date: "date", due_date: "dueDate", note: "note" } as const;

/** The chosen values of a choice or reference filter. */
const chosen = (value: RecordFilterValue | undefined): readonly string[] =>
  Array.isArray(value) ? (value as readonly string[]) : [];

/** Runs a write; its refusal names the record's fields instead of the draft's. */
const withRecordFields = <T>(
  names: Readonly<Record<string, string>>,
  write: () => T
): T => {
  try {
    return write();
  } catch (error) {
    if (!isCommercialDocumentError(error) || error.fields.length === 0)
      throw error;
    throw new CommercialDocumentError(error.message, error.code, {
      fields: error.fields.map((issue) => ({
        ...issue,
        field:
          Object.keys(names).find((name) => names[name] === issue.field) ??
          issue.field,
      })),
      details: error.details,
    });
  }
};

/**
 * Documents of one or more types as a record of the engine's own (`documentFields`): the list
 * with its search, filters and order, the open document, a draft's header saved (a final one is
 * refused), a draft removed and brought back. A save writes only the fields it gives.
 */
const documentRecordService = (
  documents: CommercialDocumentService,
  options: DocumentRecordOptions
): DocumentRecordService => {
  const { types, origin, header = HEADER, filters: own = {} } = options;
  if (types.length === 0)
    throw new TypeError("documentRecordService: pass at least one type");
  const texts = mergeCommercialDocumentTexts(options.texts);

  const rowOf = (document: DocumentSummary): DocumentRecordRow & RecordRow => ({
    id: document.id,
    version: document.version,
    created_at: document.createdAt,
    updated_at: document.updatedAt,
    deleted_at: null,
    document_type: document.type,
    number: document.number,
    date: document.date,
    due_date: document.dueDate,
    account: document.accountId,
    party_name: document.party?.name ?? null,
    status: document.status,
    currency: document.currency,
    subtotal: document.totals.subtotal,
    vat_total: document.totals.vatTotal,
    other_taxes: document.otherTaxes,
    other_tax_total: document.otherTaxes.reduce(
      (sum, { amount }) => sum + amount,
      0
    ) as Kurus,
    other_tax_text:
      document.otherTaxes
        .map(
          ({ name, amount }) =>
            `${name} ${formatMoney(amount, document.currency)}`
        )
        .join(", ") || null,
    withholding_total: document.totals.withholdingTotal,
    payable: document.totals.payable,
    open_amount: document.openAmount,
    ...(document.returnState === null
      ? {}
      : { return_state: document.returnState }),
    note: document.note,
    e_document_number: document.eDocumentNumber,
    e_document_uuid: document.eDocumentUuid,
    finalized_at: document.finalizedAt,
    ...(origin === undefined
      ? {}
      : {
          [origin.field]:
            document.origin?.type === origin.type ? document.origin.id : null,
        }),
    ...options.row?.(document),
  });
  const openRowOf = (document: CommercialDocument) => {
    const beforeSubtotal = breakdownRows(document, texts).filter(
      ({ kind }) => kind === "lines" || kind === "discount"
    );
    return {
      ...rowOf(document),
      lines: documentRecordLines(document, texts),
      ...(beforeSubtotal.length === 1
        ? {}
        : {
            before_discount: beforeSubtotal.map(({ label, amount }) => ({
              label,
              amount,
            })),
          }),
      untaxed: untaxedLines(document.lines),
      ...options.detail?.(document),
    };
  };
  const documentOf = (id: string): CommercialDocument | null => {
    const document = documents.get(id);
    return document !== null && types.includes(document.type) ? document : null;
  };

  const list: DocumentRecordService["list"] = (query) => {
    const { search, filters, sort, offset, limit } = query;
    let asked = types;
    let status: readonly DocumentStatus[] = [];
    let accountIds: readonly string[] = [];
    let origins: readonly RecordRef[] = [];
    let day: { readonly from?: string | null; readonly to?: string | null } =
      {};
    const wanted: DocumentFilterQuery = {};
    const passes: ((row: DocumentRecordRow & RecordRow) => boolean)[] = [];
    for (const [id, value] of Object.entries(filters)) {
      const test = own[id];
      if (typeof test === "function") passes.push((row) => test(row, value));
      else if (test !== undefined) Object.assign(wanted, test.query(value));
      else if (id === origin?.filter)
        origins = chosen(value).map((each) => ({
          type: origin.type,
          id: each,
        }));
      else if (id === "status") status = chosen(value) as DocumentStatus[];
      else if (id === "account") accountIds = chosen(value);
      else if (id === "date") day = value as typeof day;
      else if (id === "type") {
        const chosenTypes = chosen(value);
        if (chosenTypes.length > 0)
          asked = types.filter((type) => chosenTypes.includes(type));
      } else
        throw new TypeError(
          `documentRecordService: no filter "${id}"; give it in \`filters\``
        );
    }
    // A type the record does not hold: nothing, where an empty list would ask for every type.
    if (asked.length === 0) return { rows: [], total: 0 };
    const by = SORTS[sort.field];
    // A test of a row and an engine's column are known only from the rows: every one is read.
    const isWhole = passes.length > 0 || by === undefined;
    const page = documents.list({
      ...wanted,
      types: asked,
      search,
      ...(options.search === undefined || search.trim() === ""
        ? {}
        : { searchIds: options.search(search.trim()) }),
      status,
      accountIds,
      origins,
      ...(day.from == null ? {} : { dateFrom: day.from }),
      ...(day.to == null ? {} : { dateTo: day.to }),
      ...(by === undefined ? {} : { sort: { by, direction: sort.direction } }),
      ...(isWhole ? { limit: Number.MAX_SAFE_INTEGER } : { offset, limit }),
    });
    const rows = page.rows.map(rowOf);
    if (!isWhole) return { rows, total: page.total };
    const passed = rows.filter((row) => passes.every((test) => test(row)));
    return by === undefined
      ? pageOf(passed, query)
      : { rows: passed.slice(offset, offset + limit), total: passed.length };
  };

  /** The draft's changes: only the fields the save gives. */
  const patchOf = (values: RecordValues): DraftPatch =>
    Object.fromEntries(
      Object.entries(header).flatMap(([name, key]) =>
        Object.hasOwn(values, name) ? [[key, values[name]]] : []
      )
    );

  return {
    list,
    get: (id) => {
      const document = documentOf(id);
      return document === null ? null : openRowOf(document);
    },
    save: ({ version, values }, previous) => {
      if (previous === null)
        throw commercialDocumentError(texts, "RECORD_NOT_CREATED");
      return withRecordFields(
        header,
        () =>
          documents.updateDraft(previous.id, version as number, patchOf(values))
            .id
      );
    },
    remove: ({ id, version }) => {
      documents.removeDraft(id, version);
    },
    restore: ({ id, version }) =>
      openRowOf(documents.restoreDraft(id, version)),
  };
};

export { documentRecordService, withRecordFields };
export type {
  DocumentFilterQuery,
  DocumentRecordFilter,
  DocumentRecordOptions,
  DocumentRecordService,
};
