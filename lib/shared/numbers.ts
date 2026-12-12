// The document number (engine specification §4.4 rule 15): a series prefix of three, the year
// of four and a running number of nine digits, 16 characters with no space. GİB's e-document
// schematron holds an invoice's and a dispatch's number to `^[A-Z0-9]{3}20[0-9]{2}[0-9]{9}$`
// (`InvoiceIDCheck`, docs/SOURCES.md); every document of the package is numbered the same way.

/** The prefix of a series: three capital letters or digits. */
const SERIES_PREFIX = /^[A-Z0-9]{3}$/;

/** A document number as GİB checks it: prefix, a year of this century, nine digits. */
const DOCUMENT_NUMBER = /^[A-Z0-9]{3}20[0-9]{2}[0-9]{9}$/;

/** The largest running number nine digits hold. */
const MAX_RUNNING_NUMBER = 999_999_999;

/** Whether `value` is a series prefix (`ABC`). */
const isSeriesPrefix = (value: unknown): value is string =>
  typeof value === "string" && SERIES_PREFIX.test(value);

/** Whether `value` is a 16-character document number GİB accepts. */
const isDocumentNumber = (value: unknown): value is string =>
  typeof value === "string" && DOCUMENT_NUMBER.test(value);

/**
 * The number of the `running`th document of a series in a year: `ABC` + `2026` + `000000001`.
 * A prefix, a year or a running number out of range is a programmer's mistake (`TypeError`).
 */
const formatDocumentNumber = (
  prefix: string,
  year: number,
  running: number
): string => {
  if (!isSeriesPrefix(prefix))
    throw new TypeError(
      `formatDocumentNumber: a prefix is three capital letters or digits, received ${JSON.stringify(prefix)}`
    );
  if (!Number.isInteger(year) || year < 2000 || year > 2099)
    throw new TypeError(
      `formatDocumentNumber: the year is 2000 to 2099, received ${String(year)}`
    );
  if (!Number.isInteger(running) || running < 1 || running > MAX_RUNNING_NUMBER)
    throw new TypeError(
      `formatDocumentNumber: the running number is 1 to ${String(MAX_RUNNING_NUMBER)}, received ${String(running)}`
    );
  return `${prefix}${String(year)}${String(running).padStart(9, "0")}`;
};

/** A document number's parts, or null when it is not one. */
const parseDocumentNumber = (
  value: unknown
): { prefix: string; year: number; running: number } | null =>
  isDocumentNumber(value)
    ? {
        prefix: value.slice(0, 3),
        year: Number(value.slice(3, 7)),
        running: Number(value.slice(7)),
      }
    : null;

export {
  formatDocumentNumber,
  isDocumentNumber,
  isSeriesPrefix,
  MAX_RUNNING_NUMBER,
  parseDocumentNumber,
};
