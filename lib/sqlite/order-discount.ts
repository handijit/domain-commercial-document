import { fillText, formatMoney } from "@handijitcom/app-kit";
import type { Kurus } from "@handijitcom/decimal";
import type {
  CommercialDocument,
  DocumentDiscount,
} from "@handijitcom/domain-commercial-document";
import type { DocumentLineResult } from "@handijitcom/domain-tax";

import { finalRow } from "./chain";
import type { Context } from "./context";
import {
  calculationOf,
  discountValues,
  documentAmounts,
  draftInputOf,
  lineAmounts,
} from "./drafts";
import { getDocument, LIVE_FINAL } from "./read";
import type { AgreedDiscount, DocumentRow } from "./rows";
import { toDiscount } from "./rows";

// The discount of an approved order (2.32): a customer bargains after the order is final. An order
// posts nothing and is no tax document, so its discount may change until it is invoiced. The final
// row stays as it was issued; what the new discount makes of it is kept beside it, in a bond column
// that every reading of the order lays over the row (`withAgreedDiscount`).

/** What `setDocumentDiscount` answers. */
type DocumentDiscountChange = {
  readonly document: CommercialDocument;
  /** The discount before; given back to `setDocumentDiscount`, it undoes the change. */
  readonly before: DocumentDiscount | null;
};

const isSame = (
  a: DocumentDiscount | null,
  b: DocumentDiscount | null
): boolean => {
  const [one, other] = [discountValues(a), discountValues(b)];
  return (
    one.discount_amount === other.discount_amount &&
    one.discount_rate === other.discount_rate
  );
};

/** Refuses an order whose discount can no longer change, and says why. */
const checkChangeable = (
  ctx: Context,
  row: DocumentRow
): CommercialDocument => {
  if (ctx.type(row.type).role !== "order") ctx.fail("DISCOUNT_ORDER_ONLY");
  const invoice = ctx
    .all<{ id: string; type: string; number: string }>(
      `SELECT DISTINCT d.id, d.type, d.number FROM commercialdocument_line s
         JOIN commercialdocument_line t ON t.source_line_id = s.id AND t.deleted_at IS NULL
         JOIN commercialdocument_document d ON d.id = t.document_id
        WHERE s.document_id = ? AND ${LIVE_FINAL}
        ORDER BY d.finalized_at, d.id`,
      row.id
    )
    .find(({ type }) => ctx.type(type).role === "invoice");
  if (invoice !== undefined)
    ctx.fail("DISCOUNT_ORDER_INVOICED", { number: invoice.number }, [], {
      documentId: invoice.id,
      documentType: invoice.type,
      number: invoice.number,
    });
  const document = getDocument(ctx, row.id) as CommercialDocument;
  if (document.status !== "final")
    ctx.fail(
      "DISCOUNT_NOT_ALLOWED",
      { status: ctx.texts.statuses[document.status] },
      [],
      { status: document.status }
    );
  return document;
};

/**
 * Changes the discount of a final, open order without an invoice (null takes it off): its totals
 * and VAT are worked out again, and what is made from it later carries the new one. More than the
 * order's lines come to is refused, with the limit.
 */
const setDocumentDiscount = (
  ctx: Context,
  id: string,
  discount: DocumentDiscount | null
): DocumentDiscountChange =>
  ctx.data.transaction(() => {
    const row = finalRow(ctx, id);
    const { documentDiscountInput: before } = checkChangeable(ctx, row);
    const lines = ctx.linesOf(id);
    const input = draftInputOf(row, lines);
    const plain = calculationOf({ ...input, documentDiscount: null });
    const limit = plain.result.lines.reduce((sum, { net }) => sum + net, 0);
    if (
      discount !== null &&
      ("rate" in discount ? discount.rate > 10_000 : discount.amount > limit)
    ) {
      const values = { limit: formatMoney(limit as Kurus, row.currency) };
      const message = fillText(ctx.texts.errors.DISCOUNT_TOO_LARGE, values);
      ctx.fail(
        "DISCOUNT_TOO_LARGE",
        values,
        [{ field: "documentDiscount", message }],
        { limit }
      );
    }
    let agreed: AgreedDiscount | null = null;
    // Back to the discount it was issued with: the order is as it was issued.
    if (!isSame(discount, toDiscount(row))) {
      const calculation = calculationOf({
        ...input,
        documentDiscount: discount,
      });
      agreed = {
        document: {
          ...discountValues(discount),
          ...documentAmounts(calculation),
        },
        lines: Object.fromEntries(
          lines.map((line, index) => [
            line.id,
            lineAmounts(calculation.result.lines[index] as DocumentLineResult),
          ])
        ),
        taxes: calculation.result.taxes.map((tax) => ({
          tax_type: tax.type,
          code: tax.code,
          tax_rate: tax.rate,
          numerator: tax.numerator,
          denominator: tax.denominator,
          exemption_code: tax.exemptionCode,
          base_amount: tax.base,
          amount: tax.amount,
          adjustment: tax.adjustment,
        })),
      };
    }
    ctx.stores.document.link(
      id,
      "agreed_discount_json",
      agreed === null ? null : JSON.stringify(agreed)
    );
    return { document: getDocument(ctx, id) as CommercialDocument, before };
  });

export { setDocumentDiscount };
export type { DocumentDiscountChange };
