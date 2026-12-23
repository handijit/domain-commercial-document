import { isDocumentNumber } from "@handijitcom/domain-commercial-document";
import { isDay } from "@handijitcom/domain-tax";
import type { CommercialDocument } from "@handijitcom/domain-commercial-document";

import { finalRow } from "./chain";
import type { Context } from "./context";
import { getDocument } from "./read";

// The e-document a final sales invoice was issued as (an e-Fatura or e-Arşiv invoice on GİB's
// portal or through an integrator), recorded by the user so the program's invoice and the
// e-document are matched: its number and its ETTN, written on the document's bond columns.

/** GİB's ETTN: a UUID written 8-4-4-4-12 (`UUIDCheck` of GİB's schematron). */
const UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

/** What `recordEDocument` takes: the e-document's number and ETTN; null (or blank) clears one. */
type EDocumentInput = {
  readonly number: string | null;
  readonly uuid: string | null;
};

/** A typed value without spaces, in capitals; null when none is written. */
const cleaned = (value: string | null): string | null => {
  const text = (value ?? "").replace(/\s+/g, "").toUpperCase();
  return text === "" ? null : text;
};

/**
 * Records the e-document of a final sales invoice or sales return (not cancelled or rejected):
 * its 16-character number (`ABC2026000000001`) and its ETTN. A blank value clears one; the same
 * values again change nothing.
 */
const recordEDocument = (
  ctx: Context,
  id: string,
  input: EDocumentInput
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = finalRow(ctx, id);
    const type = ctx.type(row.type);
    if (
      type.direction !== "sales" ||
      (type.role !== "invoice" && type.role !== "return")
    )
      ctx.fail("E_DOCUMENT_NOT_ALLOWED");
    const number = cleaned(input.number);
    const uuid = cleaned(input.uuid);
    const fields = [
      ...(number === null || isDocumentNumber(number)
        ? []
        : [{ field: "number", message: ctx.texts.validation.eDocumentNumber }]),
      ...(uuid === null || UUID.test(uuid)
        ? []
        : [{ field: "uuid", message: ctx.texts.validation.eDocumentUuid }]),
    ];
    if (fields.length > 0) ctx.fail("INVALID_INPUT", {}, fields);
    ctx.stores.document.link(id, "edocument_number", number);
    ctx.stores.document.link(id, "edocument_uuid", uuid);
    return getDocument(ctx, id) as CommercialDocument;
  });

/**
 * Records the number of the printed form a final document was written on (an invoice of the
 * printer's own numbered sheets); null or a blank one clears it.
 */
const recordFormNumber = (
  ctx: Context,
  id: string,
  number: string | null
): CommercialDocument =>
  ctx.data.transaction(() => {
    finalRow(ctx, id);
    const text = (number ?? "").trim();
    if (text.length > 40)
      ctx.fail("INVALID_INPUT", {}, [
        { field: "number", message: ctx.texts.validation.formNumber },
      ]);
    ctx.stores.document.link(id, "form_number", text === "" ? null : text);
    return getDocument(ctx, id) as CommercialDocument;
  });

/**
 * Records the number of the sevk irsaliyesi a final dispatch's goods left with, as the user reads it:
 * an e-İrsaliye's (GİB's 16 characters) is kept as the e-document's, any other as the printed
 * form's, so a dispatch has one of the two; null or a blank one clears it.
 */
const recordDispatchNumber = (
  ctx: Context,
  id: string,
  number: string | null
): CommercialDocument =>
  ctx.data.transaction(() => {
    const type = ctx.type(finalRow(ctx, id).type);
    if (type.role !== "dispatch" || type.stock !== "out")
      ctx.fail("DISPATCH_NUMBER_NOT_ALLOWED");
    const typed = cleaned(number);
    const isEDocument = typed !== null && isDocumentNumber(typed);
    ctx.stores.document.link(
      id,
      "edocument_number",
      isEDocument ? typed : null
    );
    return recordFormNumber(ctx, id, isEDocument ? null : number);
  });

/**
 * Records the day a final order's goods are now to be delivered, as agreed since it was made final;
 * null goes back to the order's own.
 */
const recordDeliveryDate = (
  ctx: Context,
  id: string,
  date: string | null
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = finalRow(ctx, id);
    if (ctx.type(row.type).role !== "order")
      ctx.fail("DELIVERY_DATE_NOT_ALLOWED");
    const problem =
      date === null
        ? null
        : !isDay(date)
          ? ctx.texts.validation.date
          : date < row.date
            ? ctx.texts.issues.DELIVERY_BEFORE_DATE
            : null;
    if (problem !== null)
      ctx.fail("INVALID_INPUT", {}, [
        { field: "deliveryDate", message: problem },
      ]);
    ctx.stores.document.link(id, "agreed_delivery_date", date);
    return getDocument(ctx, id) as CommercialDocument;
  });

export {
  recordDeliveryDate,
  recordDispatchNumber,
  recordEDocument,
  recordFormNumber,
};
export type { EDocumentInput };
