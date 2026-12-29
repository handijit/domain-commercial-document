import { fillText } from "@handijitcom/app-kit";
import type { FieldIssue, Row } from "@handijitcom/data";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import type { Kurus, Pct2, Price4, Qty4 } from "@handijitcom/decimal";
import {
  calculateCommercialDocument,
  isExemption,
  storedRate,
  liveVatCorrections,
  takesSupplierVat,
  untaxedLines,
  validateDocument,
} from "@handijitcom/domain-commercial-document";
import type {
  CarriedDiscount,
  DocumentCalculation,
  CommercialDocument,
  DocumentIssue,
  DocumentDiscount,
  DocumentRole,
  DocumentTypeDefinition,
  DraftInput,
  DraftPatch,
  InternetSale,
  LineInclusion,
  LineInput,
  PartyInput,
  PriceBasis,
  RecordRef,
  UntaxedLines,
} from "@handijitcom/domain-commercial-document";
import { isDay } from "@handijitcom/domain-tax";
import type { DocumentLineResult } from "@handijitcom/domain-tax";
import { isTckn, isVkn } from "@handijitcom/tr";
import { isCurrencyCode } from "@handijitcom/tr-codes";

import { carriedLines } from "./carry";
import type { Context } from "./context";
import { getDocument, isVoid } from "./read";
import type { DocumentRow, LineRow } from "./rows";
import {
  ref,
  toDiscount,
  toInternetSale,
  toLine,
  toOptions,
  toParty,
  toRate,
  toShipment,
  toVatCorrections,
} from "./rows";

const RECORD_TYPE = /^[a-z][a-z0-9]*\.[a-z][a-z0-9_]*$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const OPTION_KEY = /^[A-Za-z0-9_-]{1,20}$/;
/** The roles that offer: only their lines may be listed outside the price. */
const OFFERS: ReadonlySet<DocumentRole> = new Set<DocumentRole>([
  "quote",
  "proforma",
]);

/** Null, or a plain object JSON keeps (no cycle, no BigInt). */
const isPriceBasis = (value: unknown): boolean => {
  if (value === null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  try {
    return JSON.stringify(value).startsWith("{");
  } catch {
    return false;
  }
};

/** A line with every field it is stored with. */
type NormalLine = {
  /** Left out for a new line. */
  readonly id?: string;
  readonly item: RecordRef | null;
  readonly itemCode: string | null;
  readonly description: string;
  readonly quantity: Qty4;
  readonly unitCode: string | null;
  readonly unitPrice: Price4;
  readonly discountRates: readonly Pct2[];
  readonly discountAmount: Kurus;
  readonly carriedDiscount: CarriedDiscount | null;
  readonly vatRate: Pct2;
  readonly exemptionCode: string | null;
  readonly specialVatBase: Kurus | null;
  readonly priceBasis: PriceBasis | null;
  readonly otv: LineInput["otv"];
  readonly withholding: LineInput["withholding"];
  readonly stopajRate: Pct2 | null;
  readonly stopajCode: string | null;
  readonly otherTaxes: NonNullable<LineInput["otherTaxes"]>;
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
};

/** A draft with every header field it is stored with. */
type NormalDraft = Omit<DraftInput, "lines" | "party"> & {
  readonly party: PartyInput | null;
  readonly lines: readonly NormalLine[];
};

/** What the service fixes on a draft besides the user's fields (a revision's place). */
type DraftPlace = {
  readonly seriesId?: string | null;
  readonly revisionNo?: number;
  readonly revisionOf?: string | null;
};

const text = (value: string | null | undefined): string | null =>
  value === undefined || value === null || value.trim() === ""
    ? null
    : value.trim();

const isRef = (value: unknown): value is RecordRef =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as RecordRef).type === "string" &&
  RECORD_TYPE.test((value as RecordRef).type) &&
  typeof (value as RecordRef).id === "string" &&
  (value as RecordRef).id !== "";

/** Whether a text is longer than `max` once trimmed (null and undefined are not). */
const tooLong = (value: string | null | undefined, max: number): boolean =>
  (value ?? "").trim().length > max;

/** Whether a value is a non-blank text of at most `max` characters. */
const filled = (value: unknown, max: number): boolean =>
  typeof value === "string" && value.trim() !== "" && !tooLong(value, max);

/** The refusals of a draft's header and lines: shapes a user can fix in a field. */
const checkShape = (
  ctx: Context,
  input: NormalDraft | DraftInput,
  { direction, role }: Pick<DocumentTypeDefinition, "direction" | "role">
): void => {
  const { validation } = ctx.texts;
  const fields: FieldIssue[] = [];
  const bad = (field: string, message: string) => {
    fields.push({ field, message });
  };
  const sale = input.internetSale ?? null;
  if (sale !== null) {
    if (!filled(sale.webAddress, 200))
      bad("internetSale.webAddress", validation.required);
    if (!filled(sale.paymentMethod, 40))
      bad("internetSale.paymentMethod", validation.required);
    if (!isDay(sale.paymentDate))
      bad("internetSale.paymentDate", validation.date);
    if (tooLong(sale.carrierName, 200))
      bad("internetSale.carrierName", validation.tooLong);
    const carrier = (sale.carrierTaxNumber ?? "").trim();
    if (carrier !== "" && !isVkn(carrier) && !isTckn(carrier))
      bad("internetSale.carrierTaxNumber", validation.taxNumber);
    if ((sale.shippedOn ?? null) !== null && !isDay(sale.shippedOn))
      bad("internetSale.shippedOn", validation.date);
  }
  if (tooLong(input.templateId, 64)) bad("templateId", validation.tooLong);
  if (
    (input.vatCorrections ?? []).length > 0 &&
    !takesSupplierVat({ direction, role })
  )
    bad("vatCorrections", validation.vatCorrection);
  const options = input.options ?? [];
  const keys = options.map((option) => option.key);
  const unknown = (option: string) =>
    fillText(ctx.texts.errors.OPTION_UNKNOWN, { option });
  if (options.length > 0 && role !== "quote")
    bad("options", validation.optionOnlyQuote);
  if (options.length > 4) bad("options", validation.tooManyOptions);
  options.forEach((option, index) => {
    if (
      typeof option.key !== "string" ||
      !OPTION_KEY.test(option.key) ||
      keys.indexOf(option.key) !== index
    )
      bad(`options.${String(index)}.key`, validation.optionKey);
    if (!filled(option.name, 80))
      bad(`options.${String(index)}.name`, validation.required);
  });
  const selected = input.selectedOption ?? null;
  if (selected !== null && !keys.includes(selected))
    bad("selectedOption", unknown(selected));
  if (!isDay(input.date)) bad("date", validation.date);
  for (const field of [
    "dueDate",
    "validUntil",
    "rateDate",
    "deliveryDate",
  ] as const) {
    const value = input[field];
    if (value !== null && value !== undefined && !isDay(value))
      bad(field, validation.date);
  }
  if (input.time !== null && input.time !== undefined && !TIME.test(input.time))
    bad("time", validation.time);
  if (input.currency !== undefined && !isCurrencyCode(input.currency))
    bad("currency", validation.currency);
  if (
    input.origin !== null &&
    input.origin !== undefined &&
    !isRef(input.origin)
  )
    bad("origin", validation.recordRef);
  if (
    input.party !== null &&
    input.party !== undefined &&
    typeof input.party.name !== "string"
  )
    bad("party.name", validation.required);
  input.lines.forEach((line, index) => {
    if ((line.discountRates ?? []).length > 3)
      bad(`lines.${String(index)}.discountRates`, validation.tooManyDiscounts);
    if (line.item !== null && line.item !== undefined && !isRef(line.item))
      bad(`lines.${String(index)}.item`, validation.recordRef);
    if (
      line.warehouse !== null &&
      line.warehouse !== undefined &&
      !isRef(line.warehouse)
    )
      bad(`lines.${String(index)}.warehouse`, validation.recordRef);
    if (
      line.origin !== null &&
      line.origin !== undefined &&
      !isRef(line.origin)
    )
      bad(`lines.${String(index)}.origin`, validation.recordRef);
    if (
      line.deliveryDate !== null &&
      line.deliveryDate !== undefined &&
      !isDay(line.deliveryDate)
    )
      bad(`lines.${String(index)}.deliveryDate`, validation.date);
    if (
      line.serialNumbers !== undefined &&
      (!Array.isArray(line.serialNumbers) ||
        line.serialNumbers.some(
          (serial) => typeof serial !== "string" || serial.trim() === ""
        ))
    )
      bad(`lines.${String(index)}.serialNumbers`, validation.serial);
    if (!isPriceBasis(line.priceBasis ?? null))
      bad(`lines.${String(index)}.priceBasis`, validation.priceBasis);
    const option = line.option ?? null;
    if (option !== null && !keys.includes(option))
      bad(`lines.${String(index)}.option`, unknown(option));
    const inclusion = line.inclusion ?? "included";
    if (inclusion !== "included" && inclusion !== "excluded")
      bad(`lines.${String(index)}.inclusion`, validation.inclusion);
    if (inclusion === "excluded" && !OFFERS.has(role))
      bad(`lines.${String(index)}.inclusion`, validation.excludedOnlyOffer);
    for (const field of ["costCenterId", "projectId"] as const)
      if (tooLong(line[field], 64))
        bad(`lines.${String(index)}.${field}`, validation.tooLong);
  });
  if (fields.length > 0) ctx.fail("INVALID_INPUT", {}, fields);
};

/** A line with what its item source knows filled in where the line leaves it out. */
const normalizeLine = (ctx: Context, line: LineInput): NormalLine => {
  const item = line.item ?? null;
  const source = item === null ? undefined : ctx.items[item.type];
  const info =
    item === null || source === undefined
      ? null
      : (source.get(item.id) ??
        ctx.fail("ITEM_NOT_FOUND", { item: `${item.type}/${item.id}` }));
  return {
    ...(line.id === undefined ? {} : { id: line.id }),
    item,
    itemCode: text(line.itemCode) ?? info?.code ?? null,
    description: (line.description ?? info?.name ?? "").trim(),
    quantity: line.quantity,
    unitCode: text(line.unitCode) ?? info?.unitCode ?? null,
    unitPrice: line.unitPrice ?? info?.unitPrice ?? (0 as Price4),
    discountRates: [...(line.discountRates ?? [])],
    discountAmount: line.discountAmount ?? (0 as Kurus),
    // The chain's alone (`carriedLines`).
    carriedDiscount: null,
    vatRate: line.vatRate ?? info?.vatRate ?? (0 as Pct2),
    exemptionCode:
      line.exemptionCode === undefined
        ? (info?.exemptionCode ?? null)
        : line.exemptionCode,
    specialVatBase: line.specialVatBase ?? null,
    priceBasis: line.priceBasis ?? null,
    otv: line.otv === undefined ? (info?.otv ?? null) : line.otv,
    withholding:
      line.withholding === undefined
        ? (info?.withholding ?? null)
        : line.withholding,
    stopajRate:
      line.stopajRate === undefined
        ? (info?.stopajRate ?? null)
        : line.stopajRate,
    stopajCode: text(line.stopajCode),
    otherTaxes: line.otherTaxes ?? [],
    tracksStock: line.tracksStock ?? info?.tracksStock ?? false,
    warehouse: line.warehouse ?? null,
    sourceLineId: line.sourceLineId ?? null,
    deliveryDate: line.deliveryDate ?? null,
    lotCode: text(line.lotCode),
    serialNumbers: (line.serialNumbers ?? []).map((serial) => serial.trim()),
    origin: line.origin ?? null,
    note: text(line.note),
    costCenterId: text(line.costCenterId),
    projectId: text(line.projectId),
    inclusion: line.inclusion ?? "included",
    option: text(line.option),
  };
};

/** A line's carried discount as it is stored. */
const carriedValues = (
  carried: CarriedDiscount | null
): Record<string, unknown> => ({
  carried_discount: carried?.amount ?? 0,
  carried_discount_rate: carried?.rate ?? null,
  carried_discount_from: carried?.from ?? null,
});

type LineAmounts = Pick<
  LineRow,
  | "gross_amount"
  | "line_discount"
  | "allocated_discount"
  | "base_amount"
  | "otv_amount"
  | "other_tax_amount"
  | "vat_amount"
  | "withholding_amount"
  | "stopaj_amount"
  | "line_total"
  | "payable_amount"
>;

type DocumentAmounts = Pick<
  DocumentRow,
  | "line_total"
  | "discount_total"
  | "document_discount"
  | "subtotal"
  | "otv_total"
  | "other_tax_total"
  | "vat_total"
  | "withholding_total"
  | "stopaj_total"
  | "grand_total"
  | "payable_amount"
  | "subtotal_base"
  | "otv_total_base"
  | "other_tax_total_base"
  | "vat_total_base"
  | "withholding_total_base"
  | "stopaj_total_base"
  | "grand_total_base"
  | "payable_base"
>;

/** The amounts the calculation gives a line. */
const lineAmounts = (result: DocumentLineResult): LineAmounts => ({
  gross_amount: result.gross,
  line_discount: result.lineDiscount,
  allocated_discount: result.allocatedDiscount,
  base_amount: result.base,
  otv_amount: result.otv,
  other_tax_amount: result.otherTax,
  vat_amount: result.vat,
  withholding_amount: result.withholding,
  stopaj_amount: result.stopaj,
  line_total: result.total,
  payable_amount: result.payable,
});

/** The amounts the calculation gives a document, and its lira totals. */
const documentAmounts = ({
  totals,
  baseTotals,
}: Pick<DocumentCalculation, "baseTotals" | "totals">): DocumentAmounts => ({
  line_total: totals.lineTotal,
  discount_total: totals.discountTotal,
  document_discount: totals.documentDiscount,
  subtotal: totals.subtotal,
  otv_total: totals.otvTotal,
  other_tax_total: totals.otherTaxTotal,
  vat_total: totals.vatTotal,
  withholding_total: totals.withholdingTotal,
  stopaj_total: totals.stopajTotal,
  grand_total: totals.grandTotal,
  payable_amount: totals.payable,
  subtotal_base: baseTotals?.subtotal ?? null,
  otv_total_base: baseTotals?.otvTotal ?? null,
  other_tax_total_base: baseTotals?.otherTaxTotal ?? null,
  vat_total_base: baseTotals?.vatTotal ?? null,
  withholding_total_base: baseTotals?.withholdingTotal ?? null,
  stopaj_total_base: baseTotals?.stopajTotal ?? null,
  grand_total_base: baseTotals?.grandTotal ?? null,
  payable_base: baseTotals?.payable ?? null,
});

/** A document's own discount as it is stored. */
const discountValues = (
  discount: DocumentDiscount | null
): Pick<DocumentRow, "discount_amount" | "discount_rate"> => ({
  discount_amount:
    discount !== null && "amount" in discount ? discount.amount : null,
  discount_rate: discount !== null && "rate" in discount ? discount.rate : null,
});

/** The line rows a draft's lines make: what was entered and what the calculation gave. */
const lineValues = (
  line: NormalLine,
  result: DocumentLineResult,
  position: number
): Record<string, unknown> => {
  const otv = line.otv ?? null;
  const withholding = line.withholding ?? null;
  return {
    position,
    item_type: line.item?.type ?? null,
    item_id: line.item?.id ?? null,
    item_code: line.itemCode,
    description: line.description,
    quantity: line.quantity,
    unit_code: line.unitCode,
    unit_price: line.unitPrice,
    discount1_rate: line.discountRates[0] ?? null,
    discount2_rate: line.discountRates[1] ?? null,
    discount3_rate: line.discountRates[2] ?? null,
    discount_amount: line.discountAmount,
    ...carriedValues(line.carriedDiscount),
    vat_rate: line.vatRate,
    exemption_code: line.exemptionCode,
    special_vat_base: line.specialVatBase,
    price_basis_json: line.priceBasis,
    otv_kind: otv?.kind ?? null,
    otv_rate: otv?.kind === "percent" ? otv.rate : null,
    otv_per_unit: otv?.kind === "fixed" ? otv.perUnit : null,
    otv_code: otv?.code ?? null,
    withholding_code: withholding?.code ?? null,
    withholding_numerator: withholding?.numerator ?? null,
    withholding_denominator: withholding?.denominator ?? null,
    stopaj_rate: line.stopajRate,
    stopaj_code: line.stopajCode,
    other_taxes_json: line.otherTaxes,
    tracks_stock: line.tracksStock ? 1 : 0,
    warehouse_type: line.warehouse?.type ?? null,
    warehouse_id: line.warehouse?.id ?? null,
    source_line_id: line.sourceLineId,
    delivery_date: line.deliveryDate,
    lot_code: line.lotCode,
    serial_numbers_json: line.serialNumbers,
    origin_type: line.origin?.type ?? null,
    origin_id: line.origin?.id ?? null,
    note: line.note,
    cost_center_id: line.costCenterId,
    project_id: line.projectId,
    inclusion: line.inclusion,
    option_key: line.option,
    ...lineAmounts(result),
  };
};

const party = (value: PartyInput | null) => ({
  party_name: value === null ? null : value.name.trim(),
  party_tax_number: text(value?.taxNumber),
  party_tax_office: text(value?.taxOffice),
  party_address: text(value?.address),
  party_district: text(value?.district),
  party_city: text(value?.city),
  party_country: text(value?.country),
  party_postal_code: text(value?.postalCode),
  party_email: text(value?.email),
  party_phone: text(value?.phone),
});

/** The internet sale fields as stored: trimmed, the carrier's left out as null. */
const internetSaleOf = (
  sale: NonNullable<DraftInput["internetSale"]> | null
): InternetSale | null =>
  sale === null
    ? null
    : {
        webAddress: sale.webAddress.trim(),
        paymentMethod: sale.paymentMethod.trim(),
        paymentDate: sale.paymentDate,
        carrierName: text(sale.carrierName),
        carrierTaxNumber: text(sale.carrierTaxNumber),
        shippedOn: sale.shippedOn ?? null,
      };

/** The document row's values of a normal draft and its calculation (the totals included). */
const headerValues = (
  draft: NormalDraft,
  calculation: DocumentCalculation
): Record<string, unknown> => {
  const currency = draft.currency ?? BASE_CURRENCY;
  const shipment = draft.shipment ?? null;
  const options = draft.options ?? [];
  // What the supplier wrote of lines that changed since is not kept.
  const corrections = liveVatCorrections(draft);
  return {
    date: draft.date,
    time: draft.time ?? null,
    due_date: draft.dueDate ?? null,
    account_id: draft.accountId ?? null,
    ...party(draft.party),
    currency,
    rate: storedRate(currency, draft.rate),
    rate_date: currency === BASE_CURRENCY ? null : (draft.rateDate ?? null),
    prices_include_vat: draft.pricesIncludeVat === true ? 1 : 0,
    vat_rounding: draft.vatRounding ?? "line",
    ...discountValues(draft.documentDiscount ?? null),
    drops_carried_discount: draft.dropsCarriedDiscount === true ? 1 : 0,
    invoice_kind: text(draft.invoiceKind),
    scenario: text(draft.scenario),
    valid_until: draft.validUntil ?? null,
    delivery_date: draft.deliveryDate ?? null,
    delivery_terms: text(draft.deliveryTerms),
    payment_method: text(draft.paymentMethod),
    channel: text(draft.channel),
    channel_order_no: text(draft.channelOrderNo),
    shipment_json:
      shipment === null
        ? null
        : {
            plate: text(shipment.plate),
            driverName: text(shipment.driverName),
            driverId: text(shipment.driverId),
            carrier: text(shipment.carrier),
            shippedAt: shipment.shippedAt ?? null,
          },
    scope_id: text(draft.scopeId),
    origin_type: draft.origin?.type ?? null,
    origin_id: draft.origin?.id ?? null,
    external_ref: text(draft.externalRef),
    note: text(draft.note),
    internet_sale_json: internetSaleOf(draft.internetSale ?? null),
    template_id: text(draft.templateId),
    options_json:
      options.length === 0
        ? null
        : options.map((option) => ({
            key: option.key,
            name: option.name.trim(),
            discussed: option.discussed === true,
          })),
    selected_option: draft.selectedOption ?? null,
    vat_corrections_json: corrections.length === 0 ? null : corrections,
    ...documentAmounts(calculation),
  };
};

/** The calculation of a draft (its lines as stored or as normalized). */
const calculationOf = (
  draft: Omit<DraftInput, "type" | "lines"> & {
    readonly lines: readonly LineInput[];
  }
): DocumentCalculation =>
  calculateCommercialDocument({
    date: draft.date,
    currency: draft.currency ?? BASE_CURRENCY,
    rate: draft.rate ?? null,
    pricesIncludeVat: draft.pricesIncludeVat === true,
    vatRounding: draft.vatRounding ?? "line",
    documentDiscount: draft.documentDiscount ?? null,
    vatCorrections: draft.vatCorrections ?? [],
    lines: draft.lines,
    options: draft.options ?? null,
    selectedOption: draft.selectedOption ?? null,
  });

/** A stored line as a line input that keeps its id (an update that leaves the lines). */
const lineInputOf = (row: LineRow): LineInput => {
  const line = toLine(row);
  return {
    id: line.id,
    item: line.item,
    itemCode: line.itemCode,
    description: line.description,
    quantity: line.quantity,
    unitCode: line.unitCode,
    unitPrice: line.unitPrice,
    discountRates: line.discountRates,
    discountAmount: line.discountAmount,
    carriedDiscount: line.carriedDiscount,
    vatRate: line.vatRate,
    exemptionCode: line.exemptionCode,
    specialVatBase: line.specialVatBase,
    priceBasis: line.priceBasis,
    otv: line.otv,
    withholding: line.withholding,
    stopajRate: line.stopajRate,
    stopajCode: line.stopajCode,
    otherTaxes: line.otherTaxes,
    tracksStock: line.tracksStock,
    warehouse: line.warehouse,
    sourceLineId: line.sourceLineId,
    deliveryDate: line.deliveryDate,
    lotCode: line.lotCode,
    serialNumbers: line.serialNumbers,
    origin: line.origin,
    note: line.note,
    costCenterId: line.costCenterId,
    projectId: line.projectId,
    inclusion: line.inclusion,
    option: line.option,
  };
};

/** A line input without its id: a copy that becomes a new line. */
const withoutId = (line: LineInput): LineInput => {
  const { id, ...copy } = line;
  void id;
  return copy;
};

/** A stored document as the draft input it was saved from. */
const draftInputOf = (
  row: DocumentRow,
  lines: readonly LineRow[]
): DraftInput & { party: PartyInput | null } => ({
  type: row.type,
  date: row.date,
  time: row.time,
  dueDate: row.due_date,
  seriesId: row.series_id,
  accountId: row.account_id,
  party: toParty(row),
  currency: row.currency,
  rate: toRate(row),
  rateDate: row.rate_date,
  pricesIncludeVat: row.prices_include_vat === 1,
  vatRounding: row.vat_rounding as DraftInput["vatRounding"] & string,
  documentDiscount: toDiscount(row),
  dropsCarriedDiscount: row.drops_carried_discount === 1,
  vatCorrections: toVatCorrections(row),
  invoiceKind: row.invoice_kind,
  scenario: row.scenario,
  validUntil: row.valid_until,
  deliveryDate: row.delivery_date,
  deliveryTerms: row.delivery_terms,
  paymentMethod: row.payment_method,
  channel: row.channel,
  channelOrderNo: row.channel_order_no,
  shipment: toShipment(row),
  scopeId: row.scope_id,
  origin: ref(row.origin_type, row.origin_id),
  externalRef: row.external_ref,
  note: row.note,
  internetSale: toInternetSale(row),
  templateId: row.template_id,
  options: toOptions(row),
  selectedOption: row.selected_option,
  lines: lines.map(lineInputOf),
});

/**
 * The draft as stored: its shape checked, the party from the `partyOf` port when it names an
 * account and no party, the account checked with the ledger, each line filled from its item
 * source, each source line checked to be a final document's in the draft's currency and on its
 * VAT basis and the amounts a line from one carries worked out (`carriedLines`).
 */
const normalizeDraft = (
  ctx: Context,
  input: DraftInput,
  documentId: string | null
): NormalDraft => {
  const type = ctx.type(input.type);
  const { role } = type;
  checkShape(ctx, input, type);
  const account = input.accountId ?? null;
  if (account !== null) {
    const ledger = ctx.ledger() ?? ctx.fail("LEDGER_MISSING");
    if (ledger.account(account as never) === null)
      ctx.fail("ACCOUNT_NOT_FOUND");
  }
  const given = input.party;
  const partyValue =
    given === undefined
      ? account !== null && ctx.partyOf !== null
        ? ctx.partyOf(account)
        : null
      : given;
  const lines = input.lines.map((line) => normalizeLine(ctx, line));
  // A copied price and a carried discount are amounts in the source's currency, on its VAT basis.
  const currency = input.currency ?? BASE_CURRENCY;
  const basis = input.pricesIncludeVat === true ? 1 : 0;
  for (const line of lines) {
    if (line.sourceLineId === null) continue;
    const source = ctx.get<{
      document_id: string;
      status: string;
      currency: string;
      prices_include_vat: number;
    }>(
      `SELECT l.document_id, d.status, d.currency, d.prices_include_vat FROM commercialdocument_line l JOIN commercialdocument_document d ON d.id = l.document_id
        WHERE l.id = ? AND l.deleted_at IS NULL AND d.deleted_at IS NULL`,
      line.sourceLineId
    );
    if (
      source === undefined ||
      source.status !== "final" ||
      source.document_id === documentId ||
      isVoid(ctx, source.document_id)
    )
      ctx.fail("SOURCE_NOT_FINAL");
    if (source.currency !== currency || source.prices_include_vat !== basis)
      ctx.fail("SOURCE_MIXED");
  }
  // A line from a source line takes its share of the source's amount discounts, and a return's
  // its share of the source's special base.
  return {
    ...input,
    party: partyValue,
    lines: carriedLines(ctx, role, lines, input),
  };
};

/**
 * Writes the lines of a draft: kept lines changed, new ones added, the rest soft-deleted.
 * Answers whether any line row changed.
 */
const writeLines = (
  ctx: Context,
  documentId: string,
  lines: readonly NormalLine[],
  results: readonly DocumentLineResult[]
): boolean => {
  let changed = false;
  const existing = new Map(ctx.linesOf(documentId).map((row) => [row.id, row]));
  const kept = new Set<string>();
  lines.forEach((line, index) => {
    const values = lineValues(
      line,
      results[index] as DocumentLineResult,
      index + 1
    );
    if (line.id === undefined) {
      ctx.stores.line.insert({ document_id: documentId, ...values });
      changed = true;
      return;
    }
    const row = existing.get(line.id) ?? ctx.fail("LINE_NOT_FOUND");
    kept.add(row.id);
    if (
      ctx.stores.line.update(row.id, row.version, values).version !==
      row.version
    )
      changed = true;
  });
  for (const row of existing.values())
    if (!kept.has(row.id)) {
      ctx.stores.line.remove(row.id, row.version);
      changed = true;
    }
  return changed;
};

/** Creates a draft (`taslak_olustur`). */
const createDraft = (
  ctx: Context,
  input: DraftInput,
  place: DraftPlace = {}
): CommercialDocument =>
  ctx.data.transaction(() => {
    const type = ctx.type(input.type);
    const draft = normalizeDraft(ctx, input, null);
    const calculation = calculationOf(draft);
    const row = ctx.stores.document.insert({
      type: type.id,
      direction: type.direction,
      status: "draft",
      series_id: place.seriesId ?? input.seriesId ?? null,
      number: null,
      revision_no: place.revisionNo ?? 0,
      revision_of: place.revisionOf ?? null,
      ...headerValues(
        { ...draft, invoiceKind: type.invoiceKind ?? draft.invoiceKind },
        calculation
      ),
      movement_id: null,
      finalized_at: null,
      created_by: ctx.data.actor(),
      hold_reason: null,
      fix_issues_json: null,
    });
    writeLines(ctx, row.id as string, draft.lines, calculation.result.lines);
    return getDocument(ctx, row.id as string) as CommercialDocument;
  });

/** A draft's row, refused unless it may still change (a draft or an approved document). */
const changeableRow = (ctx: Context, id: string): DocumentRow => {
  const row = ctx.documentRow(id);
  if (row.status !== "draft" && row.status !== "approved")
    ctx.fail("NOT_DRAFT", {
      status: ctx.texts.statuses[row.status as "final"],
    });
  return row;
};

/**
 * Changes a draft under the optimistic lock; `lines`, when given, replaces them all (a line that
 * keeps its id is changed in place). An approved document changed goes back to a draft.
 */
const updateDraft = (
  ctx: Context,
  id: string,
  version: number,
  patch: DraftPatch
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = changeableRow(ctx, id);
    const current = draftInputOf(row, ctx.linesOf(id));
    const accountChanged =
      patch.accountId !== undefined && patch.accountId !== row.account_id;
    const merged: DraftInput = {
      ...current,
      ...patch,
      type: row.type,
      ...(patch.party === undefined && accountChanged && ctx.partyOf !== null
        ? { party: undefined }
        : {}),
      lines: patch.lines ?? current.lines,
    };
    const draft = normalizeDraft(ctx, merged, id);
    const calculation = calculationOf(draft);
    const saved = ctx.stores.document.update(id, version, {
      status: "draft",
      // Saved again: what the preparer was given back to fix is done.
      fix_issues_json: null,
      series_id: patch.seriesId === undefined ? row.series_id : patch.seriesId,
      ...headerValues(
        {
          ...draft,
          // A type's own invoice kind (a return's IADE) stays whatever the patch says.
          invoiceKind: ctx.type(row.type).invoiceKind ?? draft.invoiceKind,
        },
        calculation
      ),
    });
    // The optimistic lock covers the lines: a change of the lines alone moves the document's
    // version too, so an editor holding the old version cannot write over it.
    if (
      writeLines(ctx, id, draft.lines, calculation.result.lines) &&
      saved.version === version
    )
      ctx.stores.document.update(id, version, {
        lines_version: row.lines_version + 1,
      });
    return getDocument(ctx, id) as CommercialDocument;
  });

/** Writes the code on some of a document's lines without VAT; one off the list is refused. */
const writeExemption = (
  ctx: Context,
  rows: readonly LineRow[],
  code: string,
  chosen: readonly (string | null)[]
): void => {
  if (!isExemption(code)) {
    const message = ctx.texts.errors.EXEMPTION_INVALID;
    ctx.fail("EXEMPTION_INVALID", {}, [{ field: "exemption", message }]);
  }
  for (const row of rows)
    if (chosen.includes(row.id))
      ctx.stores.line.update(row.id, row.version, { exemption_code: code });
};
const idsOf = (lines: UntaxedLines["lines"]): readonly (string | null)[] =>
  lines.map(({ id }) => id);
const unsaidOf = ({ lines }: UntaxedLines): readonly (string | null)[] =>
  idsOf(lines.filter(({ code }) => code === null));

/**
 * Says why a draft's lines without VAT have none: the lines given, else those that do not say it,
 * else all of them (a code chosen wrong). An approved document changed goes back to a draft.
 */
const exemptDraft = (
  ctx: Context,
  id: string,
  version: number,
  code: string,
  lineIds?: readonly string[]
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = changeableRow(ctx, id);
    const rows = ctx.linesOf(id);
    const untaxed = untaxedLines(rows.map(toLine));
    const all = idsOf(untaxed.lines);
    // A line with VAT, or of another document, has no reason to take.
    if (lineIds?.some((line) => !all.includes(line)) === true)
      ctx.fail("LINE_NOT_FOUND");
    ctx.stores.document.update(id, version, {
      status: "draft",
      fix_issues_json: null,
      lines_version: row.lines_version + 1,
    });
    writeExemption(
      ctx,
      rows,
      code,
      lineIds ?? (untaxed.unsaid > 0 ? unsaidOf(untaxed) : all)
    );
    return getDocument(ctx, id) as CommercialDocument;
  });

/**
 * What a document on its way to being final says of its lines without VAT: the code given goes on
 * those without one, the others keep theirs; none given while one is needed is refused by its field.
 */
const sayExemption = (
  ctx: Context,
  id: string,
  code: string | null | undefined
): void => {
  if (code === undefined) return;
  const rows = ctx.linesOf(id);
  const untaxed = untaxedLines(rows.map(toLine));
  const { unsaid: count } = untaxed;
  if (count === 0) return;
  if (code !== null) {
    writeExemption(ctx, rows, code, unsaidOf(untaxed));
    return;
  }
  const message = fillText(ctx.texts.errors.EXEMPTION_MISSING, { count });
  ctx.fail("EXEMPTION_MISSING", { count }, [{ field: "exemption", message }]);
};

/** The issues of a draft as it is stored now (`dogrula`). */
const issuesOf = (ctx: Context, row: DocumentRow): DocumentIssue[] => {
  const input = draftInputOf(row, ctx.linesOf(row.id));
  return validateDocument(input, ctx.types.get(row.type), { texts: ctx.texts });
};

/** Soft-deletes a draft (never a final document: it is cancelled instead). */
const removeDraft = (ctx: Context, id: string, version: number): void => {
  ctx.data.transaction(() => {
    const row = ctx.documentRow(id);
    if (row.status === "final")
      ctx.fail("NOT_DRAFT", { status: ctx.texts.statuses.final });
    ctx.stores.document.remove(id, version);
  });
};

/** Brings a soft-deleted draft back. */
const restoreDraft = (
  ctx: Context,
  id: string,
  version: number
): CommercialDocument =>
  ctx.data.transaction(() => {
    ctx.stores.document.restore(id, version);
    return getDocument(ctx, id) as CommercialDocument;
  });

/** Moves a draft along its approval steps (`onay_bekliyor`, `onaylandi`, back to `taslak`). */
const moveApproval = (
  ctx: Context,
  id: string,
  version: number,
  step: "request" | "approve" | "reject"
): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = ctx.documentRow(id);
    if (step === "request") {
      if (row.status !== "draft")
        ctx.fail("NOT_DRAFT", {
          status: ctx.texts.statuses[row.status as "final"],
        });
      const issues = issuesOf(ctx, row);
      if (issues.length > 0)
        ctx.fail(
          "DOCUMENT_INVALID",
          { count: issues.length, first: (issues[0] as DocumentIssue).message },
          [],
          { issues }
        );
    } else if (row.status !== "pending_approval") ctx.fail("NOT_PENDING");
    const next: Row["status"] =
      step === "request"
        ? "pending_approval"
        : step === "approve"
          ? "approved"
          : "draft";
    ctx.stores.document.update(id, version, { status: next });
    return getDocument(ctx, id) as CommercialDocument;
  });

export {
  carriedValues,
  discountValues,
  documentAmounts,
  lineAmounts,
  calculationOf,
  changeableRow,
  createDraft,
  draftInputOf,
  exemptDraft,
  issuesOf,
  moveApproval,
  normalizeDraft,
  removeDraft,
  restoreDraft,
  sayExemption,
  updateDraft,
  withoutId,
};
export type { DraftPlace, NormalDraft, NormalLine };
