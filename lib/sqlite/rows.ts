import type { Kurus, Pct2, Price4, Qty4, Rate6 } from "@handijitcom/decimal";
import type {
  BaseTotals,
  DocumentDiscount,
  DocumentLine,
  DocumentLink,
  DocumentRole,
  DocumentTotals,
  FixIssue,
  InternetSale,
  LineInclusion,
  LinkKind,
  Party,
  QuoteOptionInput,
  PriceBasis,
  RecordRef,
  Series,
  Shipment,
  VatCorrection,
} from "@handijitcom/domain-commercial-document";
import type {
  OtherTaxInput,
  OtvInput,
  TaxBreakdownRow,
  TaxKind,
  VatRounding,
  WithholdingInput,
} from "@handijitcom/domain-tax";

// The rows of the module's tables as SQLite gives them, and their shapes in the API.

type SeriesRow = {
  id: string;
  version: number;
  prefix: string;
  name: string;
  document_type: string;
  edocument_type: string | null;
  channel: string | null;
  scope_id: string | null;
  node_id: string;
  is_default: number;
  is_active: number;
};

type DocumentRow = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  type: string;
  direction: string;
  status: string;
  series_id: string | null;
  number: string | null;
  revision_no: number;
  revision_of: string | null;
  date: string;
  time: string | null;
  due_date: string | null;
  account_id: string | null;
  party_name: string | null;
  party_tax_number: string | null;
  party_tax_office: string | null;
  party_address: string | null;
  party_district: string | null;
  party_city: string | null;
  party_country: string | null;
  party_postal_code: string | null;
  party_email: string | null;
  party_phone: string | null;
  currency: string;
  rate: number | null;
  rate_date: string | null;
  prices_include_vat: number;
  vat_rounding: string;
  discount_amount: number | null;
  discount_rate: number | null;
  invoice_kind: string | null;
  scenario: string | null;
  valid_until: string | null;
  delivery_date: string | null;
  delivery_terms: string | null;
  payment_method: string | null;
  channel: string | null;
  channel_order_no: string | null;
  shipment_json: string | null;
  scope_id: string | null;
  origin_type: string | null;
  origin_id: string | null;
  external_ref: string | null;
  form_number: string | null;
  agreed_delivery_date: string | null;
  note: string | null;
  line_total: number;
  discount_total: number;
  document_discount: number;
  subtotal: number;
  otv_total: number;
  other_tax_total: number;
  vat_total: number;
  withholding_total: number;
  stopaj_total: number;
  grand_total: number;
  payable_amount: number;
  subtotal_base: number | null;
  otv_total_base: number | null;
  other_tax_total_base: number | null;
  vat_total_base: number | null;
  withholding_total_base: number | null;
  stopaj_total_base: number | null;
  grand_total_base: number | null;
  payable_base: number | null;
  movement_id: string | null;
  finalized_at: string | null;
  created_by: string | null;
  internet_sale_json: string | null;
  template_id: string | null;
  hold_reason: string | null;
  fix_issues_json: string | null;
  options_json: string | null;
  vat_corrections_json: string | null;
  selected_option: string | null;
  lines_version: number;
  drops_carried_discount: number;
  agreed_discount_json: string | null;
  edocument_number: string | null;
  edocument_uuid: string | null;
};

type LineRow = {
  id: string;
  version: number;
  document_id: string;
  position: number;
  item_type: string | null;
  item_id: string | null;
  item_code: string | null;
  description: string;
  quantity: number;
  unit_code: string | null;
  unit_price: number;
  discount1_rate: number | null;
  discount2_rate: number | null;
  discount3_rate: number | null;
  discount_amount: number;
  carried_discount: number;
  carried_discount_rate: number | null;
  carried_discount_from: string | null;
  vat_rate: number;
  exemption_code: string | null;
  special_vat_base: number | null;
  price_basis_json: string | null;
  otv_kind: string | null;
  otv_rate: number | null;
  otv_per_unit: number | null;
  otv_code: string | null;
  withholding_code: string | null;
  withholding_numerator: number | null;
  withholding_denominator: number | null;
  stopaj_rate: number | null;
  stopaj_code: string | null;
  other_taxes_json: string;
  delivery_date: string | null;
  lot_code: string | null;
  serial_numbers_json: string;
  origin_type: string | null;
  origin_id: string | null;
  tracks_stock: number;
  warehouse_type: string | null;
  warehouse_id: string | null;
  source_line_id: string | null;
  note: string | null;
  gross_amount: number;
  line_discount: number;
  allocated_discount: number;
  base_amount: number;
  otv_amount: number;
  other_tax_amount: number;
  vat_amount: number;
  withholding_amount: number;
  stopaj_amount: number;
  line_total: number;
  payable_amount: number;
  finalized_at: string | null;
  cost_center_id: string | null;
  project_id: string | null;
  inclusion: string;
  option_key: string | null;
};

type TaxRow = {
  tax_type: string;
  code: string | null;
  tax_rate: number | null;
  numerator: number | null;
  denominator: number | null;
  exemption_code: string | null;
  base_amount: number;
  amount: number;
  adjustment: number;
};

type LinkRow = {
  id: string;
  source_id: string;
  target_id: string;
  kind: string;
  created_at: string;
};

/**
 * What a final order's discount as changed since makes of its rows: the columns that differ, laid
 * over the stored ones, and its breakdown.
 */
type AgreedDiscount = {
  readonly document: Partial<DocumentRow>;
  readonly lines: Readonly<Record<string, Partial<LineRow>>>;
  readonly taxes: readonly TaxRow[];
};

/** A document's row and its lines' as they stand now: an order's changed discount over them. */
const withAgreedDiscount = (
  row: DocumentRow
): {
  readonly row: DocumentRow;
  readonly line: <Line extends { id: string }>(line: Line) => Line;
  /** The breakdown it makes; null for the stored one. */
  readonly taxes: readonly TaxRow[] | null;
} => {
  if (row.agreed_discount_json === null)
    return { row, line: (line) => line, taxes: null };
  const agreed = JSON.parse(row.agreed_discount_json) as AgreedDiscount;
  return {
    row: { ...row, ...agreed.document },
    line: (line) => ({ ...line, ...agreed.lines[line.id] }),
    taxes: agreed.taxes,
  };
};

const ref = (type: string | null, id: string | null): RecordRef | null =>
  type === null || id === null ? null : { type, id };

const toSeries = (row: SeriesRow): Series => ({
  id: row.id,
  version: row.version,
  prefix: row.prefix,
  name: row.name,
  documentType: row.document_type,
  eDocumentType: row.edocument_type,
  channel: row.channel,
  scopeId: row.scope_id,
  nodeId: row.node_id,
  isDefault: row.is_default === 1,
  isActive: row.is_active === 1,
});

const toOtv = (row: LineRow): OtvInput | null => {
  if (row.otv_kind === "percent")
    return { kind: "percent", rate: row.otv_rate as Pct2, code: row.otv_code };
  if (row.otv_kind === "fixed")
    return {
      kind: "fixed",
      perUnit: row.otv_per_unit as Price4,
      code: row.otv_code,
    };
  return null;
};

const toWithholding = (row: LineRow): WithholdingInput | null =>
  row.withholding_code === null && row.withholding_numerator === null
    ? null
    : {
        code: row.withholding_code,
        ...(row.withholding_numerator === null
          ? {}
          : {
              numerator: row.withholding_numerator,
              denominator: row.withholding_denominator as number,
            }),
      };

const toLine = (row: LineRow): DocumentLine => ({
  id: row.id,
  documentId: row.document_id,
  position: row.position,
  item: ref(row.item_type, row.item_id),
  itemCode: row.item_code,
  description: row.description,
  quantity: row.quantity as Qty4,
  unitCode: row.unit_code,
  unitPrice: row.unit_price as Price4,
  discountRates: [row.discount1_rate, row.discount2_rate, row.discount3_rate]
    .filter((rate): rate is number => rate !== null)
    .map((rate) => rate as Pct2),
  discountAmount: row.discount_amount as Kurus,
  carriedDiscount:
    row.carried_discount === 0
      ? null
      : {
          amount: row.carried_discount as Kurus,
          rate: row.carried_discount_rate as Pct2 | null,
          from: row.carried_discount_from as DocumentRole,
        },
  vatRate: row.vat_rate as Pct2,
  exemptionCode: row.exemption_code,
  specialVatBase: row.special_vat_base as Kurus | null,
  priceBasis:
    row.price_basis_json === null
      ? null
      : (JSON.parse(row.price_basis_json) as PriceBasis),
  otv: toOtv(row),
  withholding: toWithholding(row),
  stopajRate: row.stopaj_rate as Pct2 | null,
  stopajCode: row.stopaj_code,
  otherTaxes: JSON.parse(row.other_taxes_json) as OtherTaxInput[],
  tracksStock: row.tracks_stock === 1,
  warehouse: ref(row.warehouse_type, row.warehouse_id),
  sourceLineId: row.source_line_id,
  deliveryDate: row.delivery_date,
  lotCode: row.lot_code,
  serialNumbers: JSON.parse(row.serial_numbers_json) as string[],
  origin: ref(row.origin_type, row.origin_id),
  note: row.note,
  costCenterId: row.cost_center_id,
  projectId: row.project_id,
  inclusion: row.inclusion as LineInclusion,
  option: row.option_key,
  grossAmount: row.gross_amount as Kurus,
  lineDiscount: row.line_discount as Kurus,
  allocatedDiscount: row.allocated_discount as Kurus,
  baseAmount: row.base_amount as Kurus,
  otvAmount: row.otv_amount as Kurus,
  otherTaxAmount: row.other_tax_amount as Kurus,
  vatAmount: row.vat_amount as Kurus,
  withholdingAmount: row.withholding_amount as Kurus,
  stopajAmount: row.stopaj_amount as Kurus,
  lineTotal: row.line_total as Kurus,
  payableAmount: row.payable_amount as Kurus,
  version: row.version,
});

const toParty = (row: DocumentRow): Party | null =>
  row.party_name === null
    ? null
    : {
        name: row.party_name,
        taxNumber: row.party_tax_number,
        taxOffice: row.party_tax_office,
        address: row.party_address,
        district: row.party_district,
        city: row.party_city,
        country: row.party_country,
        postalCode: row.party_postal_code,
        email: row.party_email,
        phone: row.party_phone,
      };

const toTotals = (row: DocumentRow): DocumentTotals => ({
  lineTotal: row.line_total as Kurus,
  discountTotal: row.discount_total as Kurus,
  documentDiscount: row.document_discount as Kurus,
  subtotal: row.subtotal as Kurus,
  otvTotal: row.otv_total as Kurus,
  otherTaxTotal: row.other_tax_total as Kurus,
  vatTotal: row.vat_total as Kurus,
  withholdingTotal: row.withholding_total as Kurus,
  stopajTotal: row.stopaj_total as Kurus,
  grandTotal: row.grand_total as Kurus,
  payable: row.payable_amount as Kurus,
});

const toBaseTotals = (row: DocumentRow): BaseTotals | null =>
  row.grand_total_base === null
    ? null
    : {
        subtotal: row.subtotal_base as Kurus,
        otvTotal: row.otv_total_base as Kurus,
        otherTaxTotal: row.other_tax_total_base as Kurus,
        vatTotal: row.vat_total_base as Kurus,
        withholdingTotal: row.withholding_total_base as Kurus,
        stopajTotal: row.stopaj_total_base as Kurus,
        grandTotal: row.grand_total_base as Kurus,
        payable: row.payable_base as Kurus,
      };

const toDiscount = (row: DocumentRow): DocumentDiscount | null =>
  row.discount_amount !== null
    ? { amount: row.discount_amount as Kurus }
    : row.discount_rate !== null
      ? { rate: row.discount_rate as Pct2 }
      : null;

const toShipment = (row: DocumentRow): Shipment | null =>
  row.shipment_json === null
    ? null
    : (JSON.parse(row.shipment_json) as Shipment);

const toInternetSale = (row: DocumentRow): InternetSale | null =>
  row.internet_sale_json === null
    ? null
    : (JSON.parse(row.internet_sale_json) as InternetSale);

const toOptions = (row: DocumentRow): QuoteOptionInput[] =>
  row.options_json === null
    ? []
    : (JSON.parse(row.options_json) as QuoteOptionInput[]);

const toVatCorrections = (row: DocumentRow): VatCorrection[] =>
  row.vat_corrections_json === null
    ? []
    : (JSON.parse(row.vat_corrections_json) as VatCorrection[]);

const toFixIssues = (row: DocumentRow): FixIssue[] | null =>
  row.fix_issues_json === null
    ? null
    : (JSON.parse(row.fix_issues_json) as FixIssue[]);

const toTax = (row: TaxRow): TaxBreakdownRow => ({
  type: row.tax_type as TaxKind,
  code: row.code,
  rate: row.tax_rate as Pct2 | null,
  numerator: row.numerator,
  denominator: row.denominator,
  exemptionCode: row.exemption_code,
  base: row.base_amount as Kurus,
  amount: row.amount as Kurus,
  adjustment: row.adjustment as Kurus,
});

const toLink = (row: LinkRow): DocumentLink => ({
  id: row.id,
  sourceId: row.source_id,
  targetId: row.target_id,
  kind: row.kind as LinkKind,
  createdAt: row.created_at,
});

const toRate = (row: DocumentRow): Rate6 | null => row.rate as Rate6 | null;

const toVatRounding = (row: DocumentRow): VatRounding =>
  row.vat_rounding as VatRounding;

export {
  withAgreedDiscount,
  ref,
  toBaseTotals,
  toDiscount,
  toFixIssues,
  toInternetSale,
  toLine,
  toLink,
  toOptions,
  toParty,
  toRate,
  toSeries,
  toShipment,
  toTax,
  toTotals,
  toVatCorrections,
  toVatRounding,
};
export type {
  AgreedDiscount,
  DocumentRow,
  LineRow,
  LinkRow,
  SeriesRow,
  TaxRow,
};
