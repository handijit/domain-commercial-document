import type { CommercialDocument } from "../types/model";
import type { DocumentRecordLine } from "../types/records";
import { lineAmountOf, unitNameOf } from "./print/document-data";
import { COMMERCIAL_DOCUMENT_TEXTS } from "./texts";
import type { CommercialDocumentTexts } from "./texts";

/**
 * A document's lines as its page lists them, the same prices and amounts as its printout: on the
 * document's own VAT basis, no VAT of their own. A line outside the price is left out.
 */
const documentRecordLines = (
  document: CommercialDocument,
  texts: CommercialDocumentTexts = COMMERCIAL_DOCUMENT_TEXTS
): readonly DocumentRecordLine[] =>
  document.lines
    .filter(({ inclusion }) => inclusion !== "excluded")
    .map((line) => ({
      id: line.id,
      description: line.description,
      quantity: line.quantity,
      unit: unitNameOf(line.unitCode, texts) || null,
      unit_price: line.unitPrice,
      amount: lineAmountOf(document, line),
      note: line.note,
    }));

export { documentRecordLines };
