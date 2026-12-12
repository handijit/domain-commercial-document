/**
 * The record types of this package (`<short name>.<entity>`, ORTAK §2) as other modules name
 * them in their polymorphic references: the ledger movement's source (`commercialdocument.document`), the stock
 * engine's movement and slip (`commercialdocument.line`, `commercialdocument.document`), an attachment's entity.
 */
const COMMERCIAL_DOCUMENT_RECORD_TYPES = Object.freeze({
  document: "commercialdocument.document",
  line: "commercialdocument.line",
  series: "commercialdocument.series",
} as const);

export { COMMERCIAL_DOCUMENT_RECORD_TYPES };
