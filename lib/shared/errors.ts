import { fillText } from "@handijitcom/app-kit";
import { isServiceError, ServiceError } from "@handijitcom/data";
import type {
  FieldIssue,
  JsonValue,
  ServiceErrorOptions,
} from "@handijitcom/data";

import type { CommercialDocumentTexts } from "./texts";

/**
 * Why an operation was refused (ORTAK §10):
 *
 * - `INVALID`: an input to correct (`fields` names each field, `details.issues` lists what stops
 *   a document from being final).
 * - `NOT_FOUND`: the document, line, series, account, item or card does not exist (any more).
 * - `CONFLICT`: a prefix, number, plate or TCKN another record holds, or an open revision.
 * - `WRONG_STATUS`: the document (or series) does not take the operation in its state.
 * - `BLOCKED`: something stands on the record (later documents, numbered documents) or the
 *   ledger the document posts to is not wired.
 * - `LIMIT_REACHED`: a series has no number left in the year.
 *
 * `details.reason` names the refusal (`CommercialDocumentRefusal`). A stale `version`, a
 * deleted row and a final document changed come through as `@handijitcom/data`'s
 * `VERSION_CONFLICT`, `DELETED` and `DOCUMENT_FINAL`.
 */
type CommercialDocumentErrorCode =
  | "INVALID"
  | "NOT_FOUND"
  | "CONFLICT"
  | "WRONG_STATUS"
  | "BLOCKED"
  | "LIMIT_REACHED";

/** The refusal behind an error, in its `details.reason`: a sentence of `texts.errors`. */
type CommercialDocumentRefusal = keyof CommercialDocumentTexts["errors"];

/** The code of each refusal that is not `INVALID`. */
const COMMERCIAL_DOCUMENT_REFUSAL_CODES: Readonly<
  Partial<
    Record<
      CommercialDocumentRefusal,
      Exclude<CommercialDocumentErrorCode, "INVALID">
    >
  >
> = Object.freeze({
  NOT_FOUND: "NOT_FOUND",
  LINE_NOT_FOUND: "NOT_FOUND",
  SERIES_NOT_FOUND: "NOT_FOUND",
  ACCOUNT_NOT_FOUND: "NOT_FOUND",
  ITEM_NOT_FOUND: "NOT_FOUND",
  VEHICLE_NOT_FOUND: "NOT_FOUND",
  DRIVER_NOT_FOUND: "NOT_FOUND",
  SERIES_PREFIX_TAKEN: "CONFLICT",
  NUMBER_TAKEN: "CONFLICT",
  VEHICLE_PLATE_TAKEN: "CONFLICT",
  DRIVER_TCKN_TAKEN: "CONFLICT",
  REVISION_EXISTS: "CONFLICT",
  DISCOUNT_NOT_ALLOWED: "WRONG_STATUS",
  DISCOUNT_ORDER_ONLY: "WRONG_STATUS",
  DISCOUNT_ORDER_INVOICED: "BLOCKED",
  NOT_DRAFT: "WRONG_STATUS",
  NOT_FINAL: "WRONG_STATUS",
  ALREADY_CANCELLED: "WRONG_STATUS",
  APPROVAL_REQUIRED: "WRONG_STATUS",
  NOT_PENDING: "WRONG_STATUS",
  SERIES_INACTIVE: "WRONG_STATUS",
  SERIES_OTHER_NODE: "WRONG_STATUS",
  SERIES_NOT_USED: "WRONG_STATUS",
  SOURCE_NOT_FINAL: "WRONG_STATUS",
  SOURCE_CLOSED: "WRONG_STATUS",
  QUOTE_NOT_CURRENT: "WRONG_STATUS",
  NOTHING_REMAINING: "WRONG_STATUS",
  NOTHING_TO_RETURN: "WRONG_STATUS",
  NOT_REVISABLE: "WRONG_STATUS",
  REVISION_CLOSED: "WRONG_STATUS",
  NOT_CLOSABLE: "WRONG_STATUS",
  NOT_CLOSED: "WRONG_STATUS",
  OUTCOME_NOT_ALLOWED: "WRONG_STATUS",
  ALREADY_REJECTED: "WRONG_STATUS",
  REJECT_NOT_ALLOWED: "WRONG_STATUS",
  DOCUMENT_HELD: "WRONG_STATUS",
  NEEDS_FIX: "WRONG_STATUS",
  UNDELIVERED_NOT_ALLOWED: "WRONG_STATUS",
  E_DOCUMENT_NOT_ALLOWED: "WRONG_STATUS",
  DISPATCH_NUMBER_NOT_ALLOWED: "WRONG_STATUS",
  DELIVERY_DATE_NOT_ALLOWED: "WRONG_STATUS",
  NOT_SALES_INVOICE: "WRONG_STATUS",
  RECORD_NOT_CREATED: "WRONG_STATUS",
  E_INVOICE_OFF: "BLOCKED",
  HAS_SUCCESSORS: "BLOCKED",
  OUTCOME_IN_USE: "BLOCKED",
  SERIES_IN_USE: "BLOCKED",
  LEDGER_MISSING: "BLOCKED",
  SERIES_FULL: "LIMIT_REACHED",
});

/**
 * A refusal with a sentence for the user (`message`, Turkish by default), a `code` (ORTAK §10),
 * the fields to correct and `details.reason`: `@handijitcom/data`'s `ServiceError`, so the data
 * process's bridge carries it to a screen with its class, code, fields and details. A
 * programmer's mistake (a wrong type, a fraction where a quantity belongs) is a `TypeError`.
 */
class CommercialDocumentError extends ServiceError<CommercialDocumentErrorCode> {
  constructor(
    message: string,
    code: CommercialDocumentErrorCode,
    options: ServiceErrorOptions = {}
  ) {
    super(message, code, options);
    this.name = "CommercialDocumentError";
  }
}

/** True for a `CommercialDocumentError`, also one from another copy or another process. */
const isCommercialDocumentError = (
  value: unknown
): value is CommercialDocumentError =>
  isServiceError(value, "CommercialDocumentError");

/**
 * A `CommercialDocumentError` for a refusal (`reason`, a sentence of `texts.errors`): its
 * sentence with the values filled in, the refusal's code, the fields and `details` with
 * `reason` beside the ones given.
 */
const commercialDocumentError = (
  texts: CommercialDocumentTexts,
  reason: CommercialDocumentRefusal,
  values: Readonly<Record<string, string | number>> = {},
  {
    fields = [],
    details = {},
  }: {
    fields?: readonly FieldIssue[];
    details?: Readonly<Record<string, JsonValue>>;
  } = {}
): CommercialDocumentError =>
  new CommercialDocumentError(
    fillText(texts.errors[reason], values),
    COMMERCIAL_DOCUMENT_REFUSAL_CODES[reason] ?? "INVALID",
    { fields, details: { reason, ...details } }
  );

export type { CommercialDocumentErrorCode, CommercialDocumentRefusal };
export {
  COMMERCIAL_DOCUMENT_REFUSAL_CODES,
  CommercialDocumentError,
  commercialDocumentError,
  isCommercialDocumentError,
};
