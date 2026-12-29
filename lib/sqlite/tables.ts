import { defineTable, schemaTable } from "@handijitcom/data";
import type { ColumnSpec, TableSpec } from "@handijitcom/data";

const PREFIX = "commercialdocument_";

// The module's tables as `@handijitcom/data`'s table registry knows them (data contract §1, §14):
// the class of each, its columns with their types and scales, and the fields folded into
// `search`. The store, the sync, the export archive and the contract gate read these
// declarations; `COMMERCIAL_DOCUMENT_SCHEMA_SQL` makes the same tables. A draft document and its lines are
// `document` rows, final once `finalized_at` is set; what happens to a final document later (its
// breakdown, its links, its cancellation, a closing) is added to
// ledgers, never written on it. An account reference is `@handijitcom/domain-party`'s, in the
// dependency's direction; a warehouse, an item and an origin are polymorphic (§3.2).

const kurus = (specName?: string): ColumnSpec => ({
  type: "integer",
  scale: "kurus",
  ...(specName === undefined ? {} : { specName }),
});

const series = defineTable({
  name: "commercialdocument_series",
  prefix: PREFIX,
  class: "main",
  columns: {
    prefix: { type: "text", businessKey: true, specName: "on_ek" },
    name: { type: "text", specName: "ad" },
    document_type: { type: "text", specName: "belge_turu" },
    edocument_type: { type: "text", nullable: true, specName: "ebelge_turu" },
    channel: { type: "text", nullable: true, specName: "kanal" },
    scope_id: { type: "text", nullable: true, specName: "birim_id" },
    node_id: { type: "id" },
    is_default: { type: "boolean" },
    is_active: { type: "boolean", specName: "etkin" },
  },
  search: ["prefix", "name"],
  description:
    "A number series (numara_serisi): its three-character prefix unique among live series, the type it numbers and the node that issues its numbers; the running number is @handijitcom/data's series.",
});

const documentTable = {
  name: "commercialdocument_document",
  prefix: PREFIX,
  class: "document",
  final: "finalized_at",
  columns: {
    type: { type: "text", specName: "tur" },
    direction: { type: "text", specName: "yon" },
    status: { type: "text", specName: "durum" },
    series_id: {
      type: "id",
      nullable: true,
      references: "commercialdocument_series",
      specName: "seri_id",
    },
    number: { type: "text", nullable: true, specName: "belge_no" },
    revision_no: { type: "integer", specName: "revizyon_no" },
    revision_of: {
      type: "id",
      nullable: true,
      references: "commercialdocument_document",
    },
    date: { type: "date", specName: "tarih" },
    time: { type: "time-of-day", nullable: true, specName: "saat" },
    due_date: { type: "date", nullable: true, specName: "vade_tarihi" },
    account_id: {
      type: "id",
      nullable: true,
      references: "party_account",
      specName: "cari_id",
    },
    party_name: { type: "text", nullable: true, specName: "cari_anlik" },
    party_tax_number: { type: "text", nullable: true },
    party_tax_office: { type: "text", nullable: true },
    party_address: { type: "text", nullable: true },
    party_district: { type: "text", nullable: true },
    party_city: { type: "text", nullable: true },
    party_country: { type: "text", nullable: true },
    party_postal_code: { type: "text", nullable: true },
    party_email: { type: "text", nullable: true },
    party_phone: { type: "text", nullable: true },
    currency: { type: "text", specName: "para_birimi" },
    rate: { type: "integer", nullable: true, scale: "rate6", specName: "kur" },
    rate_date: { type: "date", nullable: true, specName: "kur_tarihi" },
    prices_include_vat: { type: "boolean", specName: "fiyat_kdv_dahil" },
    vat_rounding: { type: "text" },
    discount_amount: {
      type: "integer",
      nullable: true,
      scale: "kurus",
      specName: "belge_iskonto_tutari",
    },
    discount_rate: {
      type: "integer",
      nullable: true,
      scale: "pct2",
      specName: "belge_iskonto_orani",
    },
    invoice_kind: { type: "text", nullable: true, specName: "fatura_tipi" },
    scenario: { type: "text", nullable: true, specName: "senaryo" },
    valid_until: {
      type: "date",
      nullable: true,
      specName: "gecerlilik_tarihi",
    },
    delivery_date: {
      type: "date",
      nullable: true,
      specName: "teslim_tarihi",
    },
    delivery_terms: { type: "text", nullable: true, specName: "teslim_sarti" },
    payment_method: { type: "text", nullable: true, specName: "odeme_sekli" },
    channel: { type: "text", nullable: true, specName: "kanal" },
    channel_order_no: {
      type: "text",
      nullable: true,
      specName: "kanal_siparis_no",
    },
    shipment_json: { type: "json", nullable: true, specName: "sevk_bilgisi" },
    scope_id: { type: "text", nullable: true, specName: "birim_id" },
    origin_type: { type: "text", nullable: true },
    origin_id: { type: "text", nullable: true },
    external_ref: { type: "text", nullable: true },
    note: { type: "text", nullable: true, specName: "notlar" },
    line_total: kurus("satir_toplami"),
    discount_total: kurus("iskonto_toplami"),
    document_discount: kurus(),
    subtotal: kurus("matrah"),
    otv_total: kurus("otv_toplami"),
    other_tax_total: kurus(),
    vat_total: kurus("kdv_toplami"),
    withholding_total: kurus("tevkifat_toplami"),
    stopaj_total: kurus("stopaj_toplami"),
    grand_total: kurus("genel_toplam"),
    payable_amount: kurus("odenecek_tutar"),
    subtotal_base: { type: "integer", nullable: true, scale: "kurus" },
    otv_total_base: { type: "integer", nullable: true, scale: "kurus" },
    other_tax_total_base: { type: "integer", nullable: true, scale: "kurus" },
    vat_total_base: { type: "integer", nullable: true, scale: "kurus" },
    withholding_total_base: {
      type: "integer",
      nullable: true,
      scale: "kurus",
    },
    stopaj_total_base: { type: "integer", nullable: true, scale: "kurus" },
    grand_total_base: { type: "integer", nullable: true, scale: "kurus" },
    payable_base: { type: "integer", nullable: true, scale: "kurus" },
    movement_id: {
      type: "id",
      nullable: true,
      references: "party_movement",
    },
    finalized_at: { type: "instant", nullable: true },
    created_by: { type: "text", nullable: true, specName: "olusturan" },
    internet_sale_json: { type: "json", nullable: true },
    template_id: { type: "text", nullable: true },
    hold_reason: { type: "text", nullable: true },
    fix_issues_json: { type: "json", nullable: true },
    options_json: { type: "json", nullable: true },
    vat_corrections_json: { type: "json", nullable: true },
    selected_option: { type: "text", nullable: true },
    lines_version: { type: "integer" },
    drops_carried_discount: { type: "boolean" },
    // The e-document issued for a final invoice, as the user recorded it (`recordEDocument`):
    // bond columns, the only ones written after the document is final.
    form_number: { type: "text", nullable: true, link: true },
    // A final order's discount as changed since, with its amounts (`setDocumentDiscount`).
    agreed_discount_json: { type: "json", nullable: true, link: true },
    agreed_delivery_date: { type: "date", nullable: true, link: true },
    edocument_number: { type: "text", nullable: true, link: true },
    edocument_uuid: { type: "text", nullable: true, link: true },
  },
  search: [
    "number",
    "party_name",
    "party_tax_number",
    "note",
    "channel_order_no",
    "external_ref",
  ],
  description:
    "A commercial document (belge): a draft changes freely; once final it is numbered, its amounts are the calculation's and it never changes again. Its lira totals are kept at its fixed rate.",
} satisfies TableSpec;

const line = {
  name: "commercialdocument_line",
  prefix: PREFIX,
  class: "document",
  final: "finalized_at",
  currencyOf: "commercialdocument_document",
  columns: {
    document_id: {
      type: "id",
      references: "commercialdocument_document",
      specName: "belge_id",
    },
    position: { type: "integer", specName: "sira" },
    item_type: { type: "text", nullable: true },
    item_id: { type: "text", nullable: true, specName: "urun_id" },
    item_code: { type: "text", nullable: true },
    description: { type: "text", specName: "aciklama" },
    quantity: { type: "integer", scale: "qty4", specName: "miktar" },
    unit_code: { type: "text", nullable: true, specName: "birim_kodu" },
    unit_price: { type: "integer", scale: "price4", specName: "birim_fiyat" },
    discount1_rate: {
      type: "integer",
      nullable: true,
      scale: "pct2",
      specName: "iskonto1_orani",
    },
    discount2_rate: {
      type: "integer",
      nullable: true,
      scale: "pct2",
      specName: "iskonto2_orani",
    },
    discount3_rate: {
      type: "integer",
      nullable: true,
      scale: "pct2",
      specName: "iskonto3_orani",
    },
    discount_amount: kurus("iskonto_tutari"),
    carried_discount: kurus(),
    carried_discount_rate: { type: "integer", nullable: true, scale: "pct2" },
    carried_discount_from: { type: "text", nullable: true },
    vat_rate: { type: "integer", scale: "pct2", specName: "kdv_orani" },
    exemption_code: { type: "text", nullable: true, specName: "istisna_kodu" },
    special_vat_base: {
      type: "integer",
      nullable: true,
      scale: "kurus",
      specName: "ozel_matrah",
    },
    price_basis_json: {
      type: "json",
      nullable: true,
      specName: "fiyat_dayanagi",
    },
    otv_kind: { type: "text", nullable: true },
    otv_rate: { type: "integer", nullable: true, scale: "pct2" },
    otv_per_unit: { type: "integer", nullable: true, scale: "price4" },
    otv_code: { type: "text", nullable: true },
    withholding_code: {
      type: "text",
      nullable: true,
      specName: "tevkifat_kodu",
    },
    withholding_numerator: {
      type: "integer",
      nullable: true,
      specName: "tevkifat_pay",
    },
    withholding_denominator: {
      type: "integer",
      nullable: true,
      specName: "tevkifat_payda",
    },
    stopaj_rate: {
      type: "integer",
      nullable: true,
      scale: "pct2",
      specName: "stopaj_orani",
    },
    stopaj_code: { type: "text", nullable: true },
    other_taxes_json: { type: "json" },
    tracks_stock: { type: "boolean" },
    warehouse_type: { type: "text", nullable: true },
    warehouse_id: { type: "text", nullable: true, specName: "depo_birim_id" },
    source_line_id: {
      type: "id",
      nullable: true,
      references: "commercialdocument_line",
      specName: "kaynak_satir_id",
    },
    delivery_date: {
      type: "date",
      nullable: true,
      specName: "teslim_tarihi",
    },
    lot_code: { type: "text", nullable: true, specName: "lot_no" },
    serial_numbers_json: { type: "json", specName: "seri_no" },
    origin_type: { type: "text", nullable: true },
    origin_id: { type: "text", nullable: true },
    note: { type: "text", nullable: true },
    gross_amount: kurus(),
    line_discount: kurus(),
    allocated_discount: kurus("dagitilan_iskonto"),
    base_amount: kurus("matrah"),
    otv_amount: kurus("otv_tutari"),
    other_tax_amount: kurus(),
    vat_amount: kurus("kdv_tutari"),
    withholding_amount: kurus("tevkifat_tutari"),
    stopaj_amount: kurus("stopaj_tutari"),
    line_total: kurus("satir_toplami"),
    payable_amount: kurus(),
    finalized_at: { type: "instant", nullable: true },
    cost_center_id: { type: "text", nullable: true },
    project_id: { type: "text", nullable: true },
    inclusion: { type: "text" },
    option_key: { type: "text", nullable: true },
  },
  search: ["description", "item_code", "lot_code"],
  description:
    "A line of a document (belge_satiri) with its calculated amounts, in its document's currency; final with its document.",
} satisfies TableSpec & { currencyOf: string };

const tax = {
  name: "commercialdocument_tax",
  prefix: PREFIX,
  class: "ledger",
  currencyOf: "commercialdocument_document",
  columns: {
    document_id: {
      type: "id",
      references: "commercialdocument_document",
      specName: "belge_id",
    },
    position: { type: "integer" },
    tax_type: { type: "text", specName: "vergi_turu" },
    code: { type: "text", nullable: true, specName: "kod" },
    tax_rate: {
      type: "integer",
      nullable: true,
      scale: "pct2",
      specName: "oran",
    },
    numerator: { type: "integer", nullable: true },
    denominator: { type: "integer", nullable: true },
    exemption_code: { type: "text", nullable: true },
    base_amount: kurus("matrah"),
    amount: kurus("tutar"),
    adjustment: kurus(),
  },
  description:
    "The tax breakdown of a final document (belge_vergisi), written once with it, in its currency.",
} satisfies TableSpec & { currencyOf: string };

const link = defineTable({
  name: "commercialdocument_link",
  prefix: PREFIX,
  class: "ledger",
  columns: {
    source_id: {
      type: "id",
      references: "commercialdocument_document",
      specName: "kaynak_belge_id",
    },
    target_id: {
      type: "id",
      references: "commercialdocument_document",
      specName: "hedef_belge_id",
    },
    kind: { type: "text", specName: "tur" },
    created_by: { type: "text", nullable: true },
  },
  description:
    "A link between two final documents (belge_baglantisi): a conversion, a return, a revision or a reference.",
});

const event = defineTable({
  name: "commercialdocument_event",
  prefix: PREFIX,
  class: "ledger",
  columns: {
    document_id: { type: "id", references: "commercialdocument_document" },
    kind: { type: "text" },
    reason: { type: "text", nullable: true, specName: "gerekce" },
    date: { type: "date", nullable: true },
    created_by: { type: "text", nullable: true },
    line_id: {
      type: "id",
      nullable: true,
      references: "commercialdocument_line",
    },
    quantity: { type: "integer", nullable: true, scale: "qty4" },
    option_key: { type: "text", nullable: true },
    value: { type: "text", nullable: true },
    event_key: { type: "text", nullable: true },
  },
  description:
    "What happened to a document: cancelled, closed, reopened, a quote's decision, superseded, rejected by its receiver, a dispatch line not delivered, sent, followed up, a draft held, released or given back to its preparer, taken out of the accounting export.",
});

const vehicle = defineTable({
  name: "commercialdocument_vehicle",
  prefix: PREFIX,
  class: "main",
  columns: {
    plate: { type: "text", specName: "plaka" },
    plate_key: { type: "text", businessKey: "plate" },
  },
  search: ["plate"],
  description:
    "A vehicle card (arac) a dispatch is driven under: its plate unique among live cards.",
});

const driver = defineTable({
  name: "commercialdocument_driver",
  prefix: PREFIX,
  class: "main",
  columns: {
    name: { type: "text", specName: "ad" },
    name_sort: { type: "text" },
    tckn: { type: "text", businessKey: true },
  },
  search: ["name"],
  description:
    "A driver card (sofor) a dispatch names: the TCKN unique among live cards.",
});

const progress = defineTable({
  name: "commercialdocument_line_progress",
  prefix: PREFIX,
  class: "derived",
  key: ["line_id"],
  columns: {
    line_id: { type: "id", references: "commercialdocument_line" },
    delivered_quantity: {
      type: "integer",
      scale: "qty4",
      specName: "teslim_edilen_miktar",
    },
    invoiced_quantity: {
      type: "integer",
      scale: "qty4",
      specName: "faturalanan_miktar",
    },
    returned_quantity: { type: "integer", scale: "qty4" },
  },
  description:
    "How far a final line is delivered, invoiced and returned, from the final lines that come from it; rebuilt, never synced.",
});

const searchRow = defineTable({
  name: "commercialdocument_search_row",
  prefix: PREFIX,
  class: "auxiliary",
  key: ["rowid"],
  columns: {
    rowid: { type: "integer" },
    document_id: { type: "id" },
  },
  description:
    "This installation's integer key of a document in the full-text index (explicit, so a VACUUM keeps it).",
});

const COMMERCIAL_DOCUMENT_TABLES = Object.freeze({
  series,
  document: defineTable(documentTable),
  line: defineTable(line),
  tax: defineTable(tax),
  link,
  event,
  progress,
  vehicle,
  driver,
  searchRow,
  schema: schemaTable(PREFIX),
});

export { COMMERCIAL_DOCUMENT_TABLES };
