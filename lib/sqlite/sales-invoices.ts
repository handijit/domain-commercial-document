import type { Qty4 } from "@handijitcom/decimal";
import {
  commercialDocumentError,
  eArchivePortalSheet,
  eInvoiceIssues,
  eInvoiceXml,
  mergeCommercialDocumentTexts,
  SALES_INVOICE_TYPES,
  untaxedLines,
} from "@handijitcom/domain-commercial-document";
import type {
  CommercialDocument,
  CommercialDocumentTextOverrides,
  DocumentSummary,
  EArchivePortalSheet,
  EInvoiceBuyer,
  EInvoiceFile,
  EInvoiceOptions,
  EInvoiceReturned,
  EInvoiceSupplier,
  RecordRef,
  RelatedInvoice,
  SalesInvoiceCheck,
  SalesInvoiceReturnState,
  Series,
  UntaxedLines,
} from "@handijitcom/domain-commercial-document";

import type { EDocumentInput } from "./e-document";
import type { FinalizeOptions } from "./finalize";
import { E_FATURA } from "./series";
import type { CommercialDocumentService } from "./service";

// A program's sales invoices from the draft to the e-document, over the document service: their
// number series, the scenario their customer asks for, the return, what is missing for the
// e-invoice, GİB's UBL-TR file (which the user uploads to his own integrator), the e-Arşiv
// portal's form and the e-document recorded. The program connects to neither GİB nor an
// integrator. It holds no table and writes only through the service.

const [SALES_INVOICE, SALES_RETURN] = SALES_INVOICE_TYPES;

/** What the program calls its customer: "Hasta" and "hastanın". */
type CustomerWord = {
  /** As a sentence starts with it. */
  readonly name: string;
  /** Its genitive, inside a sentence. */
  readonly of: string;
};

/** The sentences worded for a program's screens: what to fix, and where. */
const screenTexts = ({
  name,
  of,
}: CustomerWord): NonNullable<CommercialDocumentTextOverrides["eInvoice"]> => ({
  SUPPLIER_TAX_NUMBER:
    "Ayarlar › Firma'da vergi numarasını (10 haneli VKN ya da 11 haneli T.C. kimlik no) yazın.",
  SUPPLIER_NAME: "Ayarlar › Firma'da firma adını ya da unvanını yazın.",
  SUPPLIER_TAX_OFFICE: "Ayarlar › Firma'da vergi dairesini yazın.",
  SUPPLIER_ADDRESS: "Ayarlar › Firma'da adresin ilçesini ve ilini yazın.",
  SUPPLIER_PERSON:
    "Ayarlar › Firma'da firma sahibinin adını ve soyadını yazın (T.C. kimlik numarasıyla fatura kesen firma).",
  BUYER_NAME: `${name} kartında ${of} adını yazın.`,
  BUYER_TAX_NUMBER: `${name} kartında vergi numarasını (10 haneli VKN ya da 11 haneli T.C. kimlik no) düzeltin; e-Fatura mükellefinde zorunludur.`,
  BUYER_PERSON: `${name} kartında ${of} adını ve soyadını birlikte yazın (T.C. kimlik numarasıyla kesilen fatura).`,
  BUYER_ADDRESS: `${name} kartında adresin ilçesini ve ilini yazın.`,
  BUYER_FOREIGN: `Yurt dışındaki ${of} faturası e-belge dosyası olarak kaydedilmez.`,
  PORTAL_EINVOICE_BUYER: `${name} e-Fatura mükellefi: faturası e-Arşiv portalından değil, e-Fatura olarak kesilir.`,
});

/** A text of a card: null or empty when none is written. */
type CardText = string | null | undefined;

/** The customer's card as the e-invoice reads it (`@handijitcom/domain-party`'s contact fits). */
type SalesInvoiceContact = {
  readonly name: string;
  readonly firstName?: CardText;
  readonly lastName?: CardText;
  readonly taxNumber?: CardText;
  readonly taxOffice?: CardText;
  readonly address?: CardText;
  readonly district?: CardText;
  readonly city?: CardText;
  readonly country?: CardText;
  readonly postalCode?: CardText;
  readonly email?: CardText;
  readonly phone?: CardText;
  /** `einvoice` for a customer marked as a registered e-Fatura user. */
  readonly eInvoiceStatus?: CardText;
};

/** The company as the e-invoice reads it (`@handijitcom/data`'s `readCompany` row fits). */
type SalesInvoiceCompany = {
  readonly name: string;
  readonly legal_name?: string | null;
  readonly tax_number?: string | null;
  readonly tax_office?: string | null;
  readonly first_name?: string | null;
  readonly last_name?: string | null;
  readonly address?: string | null;
  readonly district?: string | null;
  readonly city?: string | null;
  readonly postal_code?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly time_zone?: string | null;
};

/** Options of `createSalesInvoices`. */
type SalesInvoicesOptions = {
  /** The card of an account's customer as it is now, or null when there is none. */
  readonly contactOf: (accountId: string) => SalesInvoiceContact | null;
  /** The program's own company as it is now, or null before it is written. */
  readonly company: () => SalesInvoiceCompany | null;
  /**
   * Whether the program prepares e-invoices. Without it the invoices are printed and numbered
   * from one series, with no scenario, file, portal form or e-document.
   */
  readonly eInvoice: boolean;
  /**
   * The prefixes of the series `ensureSeries` opens: `eArchive` for the invoices of ordinary
   * customers (default `SFT`), `eInvoice` for those of registered e-Fatura users (`EFT`).
   */
  readonly series?: { readonly eArchive?: string; readonly eInvoice?: string };
  /** What the program calls its customer; default "Müşteri", "müşterinin". */
  readonly customer?: CustomerWord;
  /** The program's words over the package's, whose e-invoice sentences name the screens. */
  readonly texts?: CommercialDocumentTextOverrides;
};

/** A program's sales invoices and their returns (`createSalesInvoices`). */
type SalesInvoices = {
  /**
   * Opens the series that are missing (call it once the file is migrated): the default one when
   * sales invoices have none, and with e-invoices the e-Fatura one, since GİB has e-Arşiv
   * invoices numbered under other prefixes. A prefix another series has is left to the user.
   */
  readonly ensureSeries: () => void;
  /**
   * Makes a draft invoice or return final, numbered and given its scenario as its customer asks:
   * a registered e-Fatura user's from the e-Fatura series (`TEMELFATURA`, or `TICARIFATURA` when
   * the draft says so), anyone else's from the default one (`EARSIVFATURA`). A return is
   * numbered in the invoices' series. `postsDebt: false`: the host posts its debt itself, as
   * `FinalizeOptions` says. `exemption`: why its lines without VAT have none, as there.
   */
  readonly issue: (
    id: string,
    version: number,
    options?: Pick<FinalizeOptions, "exemption" | "postsDebt">
  ) => CommercialDocument;
  /**
   * The lines without VAT of the invoices together: whether the code has to be asked before they
   * are issued, once for them all.
   */
  readonly untaxed: (ids: readonly string[]) => UntaxedLines;
  /** Writes the code on a draft before it is issued (`CommercialDocumentService.exempt`). */
  readonly exempt: (
    id: string,
    version: number,
    code: string,
    lineIds?: readonly string[]
  ) => CommercialDocument;
  /** A return draft of a final invoice: what is left of its lines, or the lines given. */
  readonly returnDraft: (
    invoiceId: string,
    options: {
      readonly date: string;
      readonly note?: string | null;
      readonly lines?: readonly {
        readonly line: string;
        readonly quantity: Qty4;
      }[];
    }
  ) => CommercialDocument;
  /**
   * What the e-invoice of an invoice or return is, and what is missing for it. Of a draft, what the
   * company's and the customer's cards will be missing once it is issued.
   */
  readonly check: (id: string) => SalesInvoiceCheck;
  /** GİB's UBL-TR file, refused with its issues while something is missing. */
  readonly file: (id: string) => EInvoiceFile;
  /** GİB's e-Arşiv portal form filled from the document (the portal takes no file). */
  readonly portal: (id: string) => EArchivePortalSheet;
  /** Records the e-document issued for it (its number and ETTN; a blank one clears). */
  readonly recordEDocument: (
    id: string,
    input: EDocumentInput
  ) => CommercialDocument;
  /** How much of an invoice was given back; `none` for a draft or a cancelled one. */
  readonly returnState: (id: string) => SalesInvoiceReturnState;
  /**
   * An invoice's final, live returns, or the invoices a return gives back, oldest first: the
   * links its page shows.
   */
  readonly related: (id: string) => readonly RelatedInvoice[];
  /**
   * The invoices that still stand for a record (a work order, a stay), drafts included, newest
   * first: made from it, or with a line made from it; not cancelled, not rejected and not given
   * back whole. None: the record may be invoiced (again). `accountId` asks one payer's only.
   */
  readonly liveInvoices: (query: {
    readonly origin: RecordRef;
    readonly accountId?: string;
  }) => readonly DocumentSummary[];
};

/** A card's text, or null when it is empty. */
const orNull = (value: CardText): string | null =>
  value === null || value === undefined || value.trim() === "" ? null : value;

/**
 * A person's first and last name: the card's own when it has them, else its name split before
 * its last word ("Ayşe Nur Yılmaz": "Ayşe Nur", "Yılmaz"), a note in brackets at its end left out;
 * a one-word name gives none, which the file names as a missing name.
 */
const personNameOf = (
  contact: SalesInvoiceContact
): { firstName: string | null; lastName: string | null } => {
  const firstName = orNull(contact.firstName);
  const lastName = orNull(contact.lastName);
  if (firstName !== null && lastName !== null) return { firstName, lastName };
  const words = contact.name
    .replace(/\s*\([^()]*\)\s*$/u, "")
    .trim()
    .split(/\s+/);
  return words.length < 2
    ? { firstName: null, lastName: null }
    : {
        firstName: words.slice(0, -1).join(" "),
        lastName: words.at(-1) as string,
      };
};

/** The company as the supplier; before it is written, an empty one the file names as missing. */
const supplierOf = (company: SalesInvoiceCompany | null): EInvoiceSupplier => ({
  name: company?.name ?? "",
  legalName: company?.legal_name ?? null,
  taxNumber: company?.tax_number ?? null,
  taxOffice: company?.tax_office ?? null,
  firstName: company?.first_name ?? null,
  lastName: company?.last_name ?? null,
  address: company?.address ?? null,
  district: company?.district ?? null,
  city: company?.city ?? null,
  postalCode: company?.postal_code ?? null,
  phone: company?.phone ?? null,
  email: company?.email ?? null,
});

/** The customer as the buyer, from the card as it is now: a fix on the card reaches the file. */
const buyerOf = (
  contact: SalesInvoiceContact | null,
  document: CommercialDocument
): EInvoiceBuyer =>
  contact === null
    ? {
        eInvoice: false,
        ...personNameOf(document.party ?? { name: "" }),
      }
    : {
        eInvoice: contact.eInvoiceStatus === "einvoice",
        party: {
          name: contact.name,
          taxNumber: orNull(contact.taxNumber),
          taxOffice: orNull(contact.taxOffice),
          address: orNull(contact.address),
          district: orNull(contact.district),
          city: orNull(contact.city),
          country: orNull(contact.country),
          postalCode: orNull(contact.postalCode),
          email: orNull(contact.email),
          phone: orNull(contact.phone),
        },
        ...personNameOf(contact),
      };

const isSame = (a: RecordRef | null, b: RecordRef): boolean =>
  a !== null && a.type === b.type && a.id === b.id;

/**
 * A program's sales invoices over its document service: the series, issuing, returns, and with
 * `eInvoice` GİB's file, the e-Arşiv portal form and the e-document recorded. A program whose
 * debt comes from its own records gives the service `unpostedTypes: [...SALES_INVOICE_TYPES]`.
 */
const createSalesInvoices = (
  documents: CommercialDocumentService,
  options: SalesInvoicesOptions
): SalesInvoices => {
  const texts = mergeCommercialDocumentTexts({
    ...options.texts,
    eInvoice: {
      ...screenTexts(options.customer ?? { name: "Müşteri", of: "müşterinin" }),
      ...options.texts?.eInvoice,
    },
  });
  const prefixes = { eArchive: "SFT", eInvoice: "EFT", ...options.series };

  /** A sales invoice or return, refused otherwise. */
  const documentOf = (id: string): CommercialDocument => {
    const document = documents.get(id);
    if (document === null) throw commercialDocumentError(texts, "NOT_FOUND");
    if (document.type !== SALES_INVOICE && document.type !== SALES_RETURN)
      throw commercialDocumentError(texts, "NOT_SALES_INVOICE");
    return document;
  };
  /** The same, for an operation of e-invoices. */
  const eDocumentOf = (id: string): CommercialDocument => {
    if (!options.eInvoice)
      throw commercialDocumentError(texts, "E_INVOICE_OFF");
    return documentOf(id);
  };
  const contactOf = (
    document: CommercialDocument
  ): SalesInvoiceContact | null =>
    document.accountId === null ? null : options.contactOf(document.accountId);

  const invoiceSeries = (): Series[] =>
    documents.series.list({ documentType: SALES_INVOICE });
  const open = (series: {
    prefix: string;
    name: string;
    eDocumentType: string | null;
    isDefault: boolean;
  }): void => {
    const taken = documents.series
      .list()
      .some((each) => each.prefix === series.prefix);
    if (!taken)
      documents.series.create({ ...series, documentType: SALES_INVOICE });
  };

  /** The final documents of the other kind a document is linked to, oldest link first. */
  const linkedTo = (document: CommercialDocument): CommercialDocument[] => {
    const other =
      document.type === SALES_INVOICE ? SALES_RETURN : SALES_INVOICE;
    const ids = documents
      .links(document.id)
      .map(({ sourceId, targetId }) =>
        sourceId === document.id ? targetId : sourceId
      );
    return [...new Set(ids)].flatMap((id) => {
      const linked = documents.get(id);
      return linked?.type === other && linked.number !== null ? [linked] : [];
    });
  };

  /** The invoices a return gives back: its chain's, and any linked to it for reference. */
  const returnedBy = (document: CommercialDocument): EInvoiceReturned[] =>
    document.type === SALES_INVOICE
      ? []
      : linkedTo(document).map((invoice) => ({
          // The number its receiver knows: the e-document's, once recorded.
          number: invoice.eDocumentNumber ?? (invoice.number as string),
          date: invoice.date,
        }));

  const eInvoiceOptionsOf = (document: CommercialDocument): EInvoiceOptions => {
    const company = options.company();
    const timeZone = orNull(company?.time_zone);
    return {
      supplier: supplierOf(company),
      buyer: buyerOf(contactOf(document), document),
      returned: returnedBy(document),
      ...(timeZone === null ? {} : { timeZone }),
      texts,
    };
  };

  const returnState = (id: string): SalesInvoiceReturnState => {
    const invoice = documentOf(id);
    if (
      invoice.type !== SALES_INVOICE ||
      invoice.storedStatus !== "final" ||
      invoice.status === "cancelled" ||
      invoice.status === "rejected"
    )
      return "none";
    const lines = documents.remaining(id, SALES_RETURN);
    return lines.every((line) => line.remaining === 0)
      ? "full"
      : lines.some((line) => line.returned > 0)
        ? "partial"
        : "none";
  };

  return {
    ensureSeries: () => {
      if (invoiceSeries().length === 0)
        open({
          prefix: prefixes.eArchive,
          name: texts.series.eArchive,
          eDocumentType: null,
          isDefault: true,
        });
      if (
        options.eInvoice &&
        invoiceSeries().every((each) => each.eDocumentType !== E_FATURA)
      )
        open({
          prefix: prefixes.eInvoice,
          name: texts.series.eInvoice,
          eDocumentType: E_FATURA,
          isDefault: false,
        });
    },
    untaxed: (ids) => untaxedLines(ids.flatMap((id) => documentOf(id).lines)),
    exempt: (id, version, code, lineIds) =>
      documents.exempt(documentOf(id).id, version, code, lineIds),
    issue: (id, version, { exemption, postsDebt = true } = {}) => {
      const said = exemption === undefined ? {} : { exemption };
      const draft = documentOf(id);
      const active = invoiceSeries().filter((each) => each.isActive);
      const defaultOf = (series: readonly Series[]): Series | undefined =>
        series.find((each) => each.isDefault) ?? series[0];
      if (!options.eInvoice)
        return documents.finalize(id, version, {
          ...said,
          postsDebt,
          seriesId: draft.seriesId ?? defaultOf(active)?.id ?? null,
        });
      const eFatura = contactOf(draft)?.eInvoiceStatus === "einvoice";
      const series =
        defaultOf(
          active.filter((each) => (each.eDocumentType === E_FATURA) === eFatura)
        )?.id ??
        draft.seriesId ??
        // No series for this customer: the program's default one.
        defaultOf(active)?.id ??
        null;
      return documents.finalize(id, version, {
        ...said,
        postsDebt,
        seriesId: series,
        scenario: !eFatura
          ? "EARSIVFATURA"
          : draft.scenario === "TICARIFATURA" && draft.type === SALES_INVOICE
            ? "TICARIFATURA"
            : "TEMELFATURA",
      });
    },
    returnDraft: (invoiceId, { date, note, lines }) =>
      documents.convert([invoiceId], SALES_RETURN, {
        date,
        ...(note === undefined ? {} : { note }),
        ...(lines === undefined ? {} : { lines }),
      }),
    check: (id) => {
      const document = eDocumentOf(id);
      const given = eInvoiceOptionsOf(document);
      const issues =
        document.number === null
          ? eInvoiceIssues(
              { ...document, storedStatus: "final", status: "final" },
              given
            ).filter(({ field }) => /^(buyer|supplier)\./u.test(field))
          : eInvoiceIssues(document, given);
      return {
        kind: given.buyer.eInvoice ? "efatura" : "earsiv",
        issues,
        number: document.number,
        uuid: document.id.toUpperCase(),
        eDocumentNumber: document.eDocumentNumber,
        eDocumentUuid: document.eDocumentUuid,
      };
    },
    file: (id) => {
      const document = eDocumentOf(id);
      return eInvoiceXml(document, eInvoiceOptionsOf(document));
    },
    portal: (id) => {
      const document = eDocumentOf(id);
      return eArchivePortalSheet(document, eInvoiceOptionsOf(document));
    },
    recordEDocument: (id, input) =>
      documents.recordEDocument(eDocumentOf(id).id, input),
    returnState,
    related: (id) =>
      linkedTo(documentOf(id))
        .filter(({ status }) => status !== "cancelled" && status !== "rejected")
        .map((linked) => ({ id: linked.id, number: linked.number as string })),
    liveInvoices: ({ origin, accountId }) =>
      documents
        .list({
          types: [SALES_INVOICE],
          origin,
          ...(accountId === undefined ? {} : { accountId }),
          limit: Number.MAX_SAFE_INTEGER,
        })
        .rows.filter((invoice) => {
          if (invoice.status === "cancelled" || invoice.status === "rejected")
            return false;
          if (invoice.storedStatus !== "final") return true;
          if (isSame(invoice.origin, origin))
            return returnState(invoice.id) !== "full";
          // An invoice of several records: only this one's lines say.
          const own = new Set(
            (documents.get(invoice.id) as CommercialDocument).lines
              .filter((line) => isSame(line.origin, origin))
              .map((line) => line.id)
          );
          return documents
            .remaining(invoice.id, SALES_RETURN)
            .some((line) => own.has(line.lineId) && line.remaining !== 0);
        }),
  };
};

export { createSalesInvoices };
export type {
  CustomerWord,
  SalesInvoiceCompany,
  SalesInvoiceContact,
  SalesInvoices,
  SalesInvoicesOptions,
};
