import type {
  AccountEffect,
  DocumentDirection,
  DocumentRole,
  DocumentTypeDefinition,
  DocumentTypeInput,
  StockEffect,
} from "../types/model";

const TYPE_ID = /^[a-z][a-z0-9_]{0,39}$/;
const ROLES: ReadonlySet<string> = new Set<DocumentRole>([
  "quote",
  "proforma",
  "order",
  "dispatch",
  "invoice",
  "return",
  "receipt",
]);
const DIRECTIONS: ReadonlySet<string> = new Set<DocumentDirection>([
  "sales",
  "purchase",
]);
const ACCOUNT_EFFECTS: ReadonlySet<string> = new Set<AccountEffect>([
  "debit",
  "credit",
  "none",
]);
const STOCK: ReadonlySet<string> = new Set<StockEffect>([
  "out",
  "in",
  "reserve",
  "none",
]);

const fail = (message: string): never => {
  throw new TypeError(`defineDocumentType: ${message}`);
};

/**
 * A document type checked and frozen (`belge.tur`, engine specification §4.8 item 1): a sector
 * package adds its own kinds this way and hands them to the service's `types` option. A type
 * that posts to an account names the `@handijitcom/domain-party` movement kind it posts.
 */
const defineDocumentType = (
  input: DocumentTypeInput
): DocumentTypeDefinition => {
  if (typeof input !== "object" || input === null)
    fail("expected a type definition object");
  if (typeof input.id !== "string" || !TYPE_ID.test(input.id))
    fail(
      `the id is lower-case letters, digits and _ (at most 40), received ${JSON.stringify(input.id)}`
    );
  if (typeof input.label !== "string" || input.label.trim() === "")
    fail(`${input.id}: the label must be a non-empty string`);
  if (!ROLES.has(input.role))
    fail(`${input.id}: unknown role ${JSON.stringify(input.role)}`);
  const direction = input.direction ?? "sales";
  if (!DIRECTIONS.has(direction))
    fail(`${input.id}: unknown direction ${JSON.stringify(direction)}`);
  const account = input.account ?? "none";
  if (!ACCOUNT_EFFECTS.has(account))
    fail(`${input.id}: unknown account effect ${JSON.stringify(account)}`);
  const stock = input.stock ?? "none";
  if (!STOCK.has(stock))
    fail(`${input.id}: unknown stock effect ${JSON.stringify(stock)}`);
  const movementKind =
    input.movementKind ?? (account === "none" ? null : "invoice");
  if (
    account !== "none" &&
    (movementKind === null || !TYPE_ID.test(movementKind))
  )
    fail(`${input.id}: a type that posts names its ledger movement kind`);
  const numberedBy = input.numberedBy ?? "series";
  if (numberedBy !== "series" && numberedBy !== "owner")
    fail(`${input.id}: unknown numbering ${JSON.stringify(numberedBy)}`);
  const convertsTo = [...(input.convertsTo ?? [])];
  for (const target of convertsTo)
    if (typeof target !== "string" || !TYPE_ID.test(target))
      fail(
        `${input.id}: convertsTo holds type ids, received ${String(target)}`
      );
  return Object.freeze({
    id: input.id,
    label: input.label,
    specName: input.specName ?? input.id,
    role: input.role,
    direction,
    account,
    movementKind: account === "none" ? null : movementKind,
    stock,
    needsAccount: input.needsAccount ?? account !== "none",
    revisable: input.revisable ?? false,
    convertsTo: Object.freeze(convertsTo),
    invoiceKind: input.invoiceKind ?? null,
    taxDocument:
      input.taxDocument ??
      (input.role === "invoice" || input.role === "return"),
    numberedBy,
  });
};

/**
 * The document types every program has (engine specification ön muhasebe ve finans §4.4 and the
 * catalog's `domain-commercial-document` row). Returns are invoices of the `IADE` type; a
 * freelance receipt and an expense voucher post the payable after the stopaj.
 */
const BUILT_IN_DOCUMENT_TYPES: readonly DocumentTypeDefinition[] =
  Object.freeze([
    defineDocumentType({
      id: "quote",
      label: "Teklif",
      specName: "teklif",
      role: "quote",
      revisable: true,
      convertsTo: [
        "sales_order",
        "proforma",
        "sales_dispatch",
        "sales_invoice",
      ],
    }),
    defineDocumentType({
      id: "proforma",
      label: "Proforma fatura",
      specName: "proforma",
      role: "proforma",
      convertsTo: ["sales_order", "sales_invoice"],
    }),
    defineDocumentType({
      id: "sales_order",
      label: "Satış siparişi",
      specName: "satis_siparisi",
      role: "order",
      stock: "reserve",
      convertsTo: ["sales_dispatch", "sales_invoice"],
    }),
    defineDocumentType({
      id: "purchase_order",
      label: "Alış siparişi",
      specName: "alis_siparisi",
      role: "order",
      direction: "purchase",
      convertsTo: ["purchase_dispatch", "purchase_invoice"],
    }),
    defineDocumentType({
      id: "sales_dispatch",
      label: "Satış irsaliyesi",
      specName: "satis_irsaliyesi",
      role: "dispatch",
      stock: "out",
      convertsTo: ["sales_invoice"],
    }),
    defineDocumentType({
      id: "purchase_dispatch",
      label: "Alış irsaliyesi",
      specName: "alis_irsaliyesi",
      role: "dispatch",
      direction: "purchase",
      stock: "in",
      convertsTo: ["purchase_invoice"],
    }),
    defineDocumentType({
      id: "sales_invoice",
      label: "Satış faturası",
      specName: "satis_faturasi",
      role: "invoice",
      account: "debit",
      movementKind: "invoice",
      stock: "out",
      convertsTo: ["sales_return"],
    }),
    defineDocumentType({
      id: "purchase_invoice",
      label: "Alış faturası",
      specName: "alis_faturasi",
      role: "invoice",
      direction: "purchase",
      account: "credit",
      movementKind: "invoice",
      stock: "in",
      convertsTo: ["purchase_return"],
    }),
    defineDocumentType({
      id: "sales_return",
      label: "Satış iade faturası",
      specName: "satis_iade_faturasi",
      role: "return",
      account: "credit",
      movementKind: "return",
      stock: "in",
      invoiceKind: "IADE",
    }),
    defineDocumentType({
      id: "purchase_return",
      label: "Alış iade faturası",
      specName: "alis_iade_faturasi",
      role: "return",
      direction: "purchase",
      account: "debit",
      movementKind: "return",
      stock: "out",
      invoiceKind: "IADE",
    }),
    defineDocumentType({
      id: "receipt",
      label: "Makbuz",
      specName: "makbuz",
      role: "receipt",
      // Catalog Ç26: the makbuz series is domain-treasury's; the receipt takes its number.
      numberedBy: "owner",
    }),
    defineDocumentType({
      id: "freelance_receipt",
      label: "Serbest meslek makbuzu",
      specName: "serbest_meslek_makbuzu",
      role: "invoice",
      account: "debit",
      movementKind: "invoice",
    }),
    defineDocumentType({
      id: "expense_voucher",
      label: "Gider pusulası",
      specName: "gider_pusulasi",
      role: "invoice",
      direction: "purchase",
      account: "credit",
      movementKind: "invoice",
      stock: "in",
      taxDocument: false,
    }),
  ]);

/**
 * The types of what is sold and given back: a sales invoice and its return, which is an invoice
 * of type IADE. A program whose debt comes from its own records keeps both off the ledger
 * (`unpostedTypes: [...SALES_INVOICE_TYPES, "proforma"]`): with the invoice alone kept off, its
 * return would credit an amount the invoice never debited.
 */
const SALES_INVOICE_TYPES = Object.freeze([
  "sales_invoice",
  "sales_return",
] as const);

/** The types of a program: the built-in ones and a sector package's, by id. */
type DocumentTypeRegistry = {
  readonly get: (id: string) => DocumentTypeDefinition | null;
  readonly list: () => readonly DocumentTypeDefinition[];
};

/**
 * The built-in types with a sector package's added. An added type may not take a built-in id,
 * and every `convertsTo` names a type of the registry.
 */
const createTypeRegistry = (
  extra: readonly DocumentTypeDefinition[] = []
): DocumentTypeRegistry => {
  const all = [...BUILT_IN_DOCUMENT_TYPES];
  const byId = new Map(all.map((type) => [type.id, type]));
  for (const type of extra) {
    const checked = defineDocumentType(type);
    if (byId.has(checked.id))
      throw new TypeError(
        `createTypeRegistry: the document type "${checked.id}" is defined twice`
      );
    byId.set(checked.id, checked);
    all.push(checked);
  }
  for (const type of all)
    for (const target of type.convertsTo)
      if (!byId.has(target))
        throw new TypeError(
          `createTypeRegistry: "${type.id}" converts into "${target}", which is not a document type`
        );
  const list = Object.freeze(all);
  return {
    get: (id) => byId.get(id) ?? null,
    list: () => list,
  };
};

export {
  BUILT_IN_DOCUMENT_TYPES,
  createTypeRegistry,
  defineDocumentType,
  SALES_INVOICE_TYPES,
};
export type { DocumentTypeRegistry };
