import { searchText, searchWords } from "@handijitcom/data";
import {
  commercialDocumentError,
  mergeCommercialDocumentTexts,
} from "@handijitcom/domain-commercial-document";
import type {
  CommercialDocumentTextOverrides,
  Series,
  SeriesInput,
} from "@handijitcom/domain-commercial-document";

import { withRecordFields } from "./document-record";
import { pageOf } from "./record-list";
import type {
  RecordItem,
  RecordList,
  RecordListQuery,
  RecordRow,
  RecordSave,
  RecordValues,
} from "./record-list";
import { E_FATURA } from "./series";
import type { CommercialDocumentService } from "./service";

/** The number series as `@handijitcom/engine-kit`'s `RecordService`. */
type SeriesRecordService = {
  readonly list: (query: RecordListQuery) => RecordList<RecordRow>;
  readonly get: (id: string) => RecordRow | null;
  readonly save: (save: RecordSave, previous: RecordRow | null) => string;
  /** Removes a series no document is numbered from. */
  readonly remove: (item: RecordItem) => void;
};

type SeriesRecordOptions = {
  /** The document types whose series the record holds; the first is a new series' by default. */
  readonly types: readonly string[];
  /** The program's words over `COMMERCIAL_DOCUMENT_TEXTS`. */
  readonly texts?: CommercialDocumentTextOverrides;
};

/** The record's fields and the series' own names for them, as a refusal names them. */
const NAMES = { document_type: "documentType" } as const;

const rowOf = (series: Series): RecordRow => ({
  id: series.id,
  version: series.version,
  deleted_at: null,
  prefix: series.prefix,
  name: series.name,
  document_type: series.documentType,
  is_default: series.isDefault,
  is_e_invoice: series.eDocumentType === E_FATURA,
  is_active: series.isActive,
});

/** Only the fields the save gives; an emptied text is refused by the series with its sentence. */
const patchOf = (values: RecordValues): Partial<SeriesInput> => ({
  ...(Object.hasOwn(values, "prefix")
    ? { prefix: String(values["prefix"] ?? "") }
    : {}),
  ...(Object.hasOwn(values, "name")
    ? { name: String(values["name"] ?? "") }
    : {}),
  ...(typeof values["is_default"] === "boolean"
    ? { isDefault: values["is_default"] }
    : {}),
  ...(typeof values["is_active"] === "boolean"
    ? { isActive: values["is_active"] }
    : {}),
});

/**
 * The number series of the program's documents as a record of the engine's own (`seriesFields`):
 * its prefix, name, default, whether registered e-Fatura users' invoices are numbered from it,
 * and whether it is in use. Its document type is set once. A save writes only the fields it gives.
 */
const seriesRecordService = (
  documents: Pick<CommercialDocumentService, "series">,
  options: SeriesRecordOptions
): SeriesRecordService => {
  const { types } = options;
  const [first] = types;
  if (first === undefined)
    throw new TypeError("seriesRecordService: pass at least one type");
  const texts = mergeCommercialDocumentTexts(options.texts);
  const { series } = documents;

  return {
    list: (query) => {
      const [filter] = Object.keys(query.filters);
      if (filter !== undefined)
        throw new TypeError(`seriesRecordService: no filter "${filter}"`);
      const words = searchWords(query.search);
      return pageOf(
        types
          .flatMap((documentType) => series.list({ documentType }))
          .filter((each) => {
            const text = ` ${searchText(each.prefix, each.name)}`;
            return words.every((word) => text.includes(` ${word}`));
          })
          .map(rowOf),
        query
      );
    },
    get: (id) => {
      const found = series.get(id);
      return found !== null && types.includes(found.documentType)
        ? rowOf(found)
        : null;
    },
    save: ({ version, values }, previous) =>
      withRecordFields(NAMES, () => {
        const patch = patchOf(values);
        const isEInvoice = values["is_e_invoice"];
        const type = values["document_type"] ?? null;
        if (previous === null)
          return series.create({
            prefix: "",
            name: "",
            ...patch,
            documentType: type === null ? first : String(type),
            eDocumentType: isEInvoice === true ? E_FATURA : null,
          }).id;
        if (type !== null && type !== previous["document_type"])
          throw commercialDocumentError(
            texts,
            "SERIES_TYPE_FIXED",
            {},
            {
              fields: [
                {
                  field: "document_type",
                  message: texts.errors.SERIES_TYPE_FIXED,
                },
              ],
            }
          );
        return series.update(previous.id, version as number, {
          ...patch,
          // Another e-document's series ("eirsaliye") stays what it is until the mark changes.
          ...(typeof isEInvoice !== "boolean" ||
          isEInvoice === previous["is_e_invoice"]
            ? {}
            : { eDocumentType: isEInvoice ? E_FATURA : null }),
        }).id;
      }),
    remove: ({ id, version }) => {
      series.remove(id, version);
    },
  };
};

export { seriesRecordService };
export type { SeriesRecordOptions, SeriesRecordService };
