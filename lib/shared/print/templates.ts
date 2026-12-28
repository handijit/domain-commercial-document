import type { TemplateDefinition } from "@handijitcom/doc-template";

import type { DocumentRole } from "../../types/model";
import { COMMERCIAL_DOCUMENT_TEXTS } from "../texts";
import type { CommercialDocumentTexts } from "../texts";

/** The printed layouts by what they print. */
type CommercialDocumentLayout = "invoice" | "offer" | "dispatch" | "receipt";

/** The key each layout is installed under in the program's template store. */
const COMMERCIAL_DOCUMENT_TEMPLATE_KEYS: Readonly<
  Record<CommercialDocumentLayout, string>
> = Object.freeze({
  invoice: "commercialdocument.invoice",
  offer: "commercialdocument.offer",
  dispatch: "commercialdocument.dispatch",
  receipt: "commercialdocument.receipt",
});

/**
 * The layout a role prints with: `invoice` (an invoice, a return, a freelance receipt, an
 * expense voucher), `offer` (a quote, a proforma, an order), `dispatch` (goods and their
 * shipment, no prices) and `receipt` (what was received, in figures and words).
 */
const layoutOf = (role: DocumentRole): CommercialDocumentLayout =>
  role === "dispatch"
    ? "dispatch"
    : role === "receipt"
      ? "receipt"
      : role === "invoice" || role === "return"
        ? "invoice"
        : "offer";

// A label goes into the template's text: written as HTML, and never read as a tag of the
// template language.
const text = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\{\{/g, "\\{{");

/** What `commercialDocumentTemplates` takes besides the texts. */
type CommercialDocumentTemplateOptions = {
  /**
   * A piece of template the invoice layout prints right above its footer, such as the customer's
   * account line; the host gives what it reads beside the print data (`{ ...printData, account }`).
   */
  readonly beforeFooter?: string;
};

/**
 * The layouts of the commercial documents for `@handijitcom/doc-template` (A4, the theme's
 * letterhead, field boxes, line table, totals block, signature boxes and footer; no look of
 * their own): install them in the program's template store and render a document's
 * `commercialDocumentPrintData` with the one `layoutOf` its role names. The headings are the
 * texts' (`COMMERCIAL_DOCUMENT_TEXTS.print.labels` by default); a user may change an installed
 * template like any other.
 */
const commercialDocumentTemplates = (
  texts: CommercialDocumentTexts = COMMERCIAL_DOCUMENT_TEXTS,
  { beforeFooter }: CommercialDocumentTemplateOptions = {}
): Readonly<Record<CommercialDocumentLayout, TemplateDefinition>> => {
  const l = texts.print.labels;
  const typeName = (id: string): string => texts.types[id] ?? id;
  const labelled = (label: string, value: string, span = ""): string =>
    `<div class="hd-field${span}"><span class="hd-field__label">${label}</span><span class="hd-field__value">${value}</span></div>`;
  const field = (label: string, value: string, span = ""): string =>
    labelled(text(label), value, span);
  const when = (condition: string, piece: string): string =>
    `{{#if ${condition}}}${piece}{{/if}}`;
  // The label is a piece of template of its own: a goods receipt names the supplier. A box nobody
  // filled is not printed on any paper.
  const headOf = (party: string): string => `{{> letterhead}}
<div class="hd-boxes">
${labelled(party, '{{#if party}}<span class="hd-text">{{party.name}}</span>{{/if}}', " hd-field--2")}
${field(l.date, "{{facts.date | day}}{{#if facts.time}} {{facts.time}}{{/if}}")}
${when("party", when("party.phone", field(l.phone, "{{party.phone}}")))}
${when("facts.hasTaxNumber", field(l.taxNumber, `{{#if party}}{{party.taxOffice | default:""}} {{party.taxNumber | default:""}}{{/if}}`))}
${when("partyAddress", field(l.address, "{{partyAddress}}", " hd-field--2"))}
{{#if facts.dueDate}}${field(l.dueDate, "{{facts.dueDate | day}}")}{{/if}}
{{#if facts.validUntil}}${field(l.validUntil, "{{facts.validUntil | day}}")}{{/if}}
{{#if facts.deliveryDate}}${field(l.deliveryDate, "{{facts.deliveryDate | day}}")}{{/if}}
{{#if facts.revisionNo}}${field(l.revision, "{{facts.revisionNo}}")}{{/if}}
{{#unless facts.isLira}}${field(l.rate, "{{facts.rate | rate}} {{facts.currency}}")}{{/unless}}
${when("purpose", field(l.purpose, '<span class="hd-text">{{purpose}}</span>', " hd-field--2"))}
{{#each about as record}}${labelled("{{record.label}}", '<span class="hd-text">{{record.value}}</span>')}{{/each}}
</div>`;
  const name = `{{line.name}}{{#if line.option}} ({{line.option}}){{/if}}{{#if line.lotCode}}<br><span class="hd-muted">${text(l.lot)}: {{line.lotCode}}</span>{{/if}}{{#if line.serials}}<br><span class="hd-muted">${text(l.serial)}: <span class="hd-mono">{{line.serials}}</span></span>{{/if}}{{#if line.note}}<br><span class="hd-muted">{{line.note}}</span>{{/if}}`;
  // The code and discount columns are left out when no line fills them.
  const pricedLines = (): string => `<table class="hd-table">
<thead><tr><th>#</th>${when("facts.hasCodes", `<th>${text(l.code)}</th>`)}<th>${text(l.description)}</th><th class="num">${text(l.quantity)}</th><th class="num">${text(l.unitPrice)}</th>${when("facts.hasDiscounts", `<th class="num">${text(l.discount)}</th>`)}<th class="num">${text(l.amount)}</th></tr></thead>
<tbody>
{{#each lines as line}}
<tr><td>{{line.number}}</td>${when("facts.hasCodes", `<td>{{line.code | default:""}}</td>`)}<td>${name}</td><td class="num">{{line.quantity | quantity:4:line.unit}}</td><td class="num">{{line.unitPrice | price:facts.currency}}</td>${when("facts.hasDiscounts", `<td class="num">{{#each line.discountRates as rate}}{{rate | pct}} {{/each}}{{#if line.discount}}{{#if line.discountRates}}<br>{{/if}}{{line.discount | money:facts.currency}}{{/if}}</td>`)}<td class="num">{{#if line.excluded}}${text(l.excluded)}{{else}}{{line.amount | money:facts.currency}}{{/if}}</td></tr>
{{/each}}
</tbody>
</table>`;
  const totals = `<div class="hd-summary">
<div>
{{#if facts.isLira}}<p class="hd-note">${text(l.inWords)} {{totals.payable | words}}</p>{{/if}}
{{#if baseTotals}}<p class="hd-note">${text(l.inBase)}: {{baseTotals.payable | money}}</p>{{/if}}
{{#if facts.paymentMethod}}<p class="hd-note">${text(l.payment)}: {{facts.paymentMethod}}</p>{{/if}}
{{#if facts.deliveryTerms}}<p class="hd-note">${text(l.deliveryTerms)}: {{facts.deliveryTerms}}</p>{{/if}}
{{#if facts.note}}<p class="hd-note hd-text">{{facts.note}}</p>{{/if}}
</div>
<table class="hd-totals">
{{#each breakdown as row}}<tr><td>{{row.label}}</td><td>{{row.amount | money:facts.currency}}</td></tr>{{/each}}
</table>
</div>`;
  // The business's bank accounts; the partial draws nothing without one.
  const payment = when("facts.isPaidToUs", "\n{{> payment}}\n");
  const options = `{{#if options}}
<table class="hd-table">
<thead><tr><th>${text(l.options)}</th><th class="num">${text(l.grandTotal)}</th></tr></thead>
<tbody>
{{#each options as option}}<tr><td>{{option.name}}</td><td class="num">{{option.totals.grandTotal | money:facts.currency}}</td></tr>{{/each}}
</tbody>
</table>
{{/if}}`;
  // Every invoice layout says first that the printout is not the e-document (an e-Fatura or
  // e-Arşiv invoice is issued on GİB's portal or through an integrator), with the e-document's
  // number and ETTN once the user recorded them.
  const notEDocument = `<div class="hd-boxes">
${field(l.eDocument, `${text(l.notEDocument)}{{#if facts.eDocumentNumber}}<br>${text(l.eDocumentNumber)}: <span class="hd-mono">{{facts.eDocumentNumber}}</span>{{/if}}{{#if facts.eDocumentUuid}}<br>${text(l.eDocumentUuid)}: <span class="hd-mono">{{facts.eDocumentUuid}}</span>{{/if}}`, " hd-field--4 hd-field--accent")}
</div>`;
  // Goods travel with a sevk irsaliyesi of the authorised printer or an e-İrsaliye (VUK 230/5, VUK
  // GT 509 IV.3); the dispatch layout says first that it is neither, with the number of the one
  // the goods went with once the user recorded it.
  const notDispatchNote = `<div class="hd-boxes">
${field(l.dispatchNote, `${text(l.notDispatchNote)}{{#if facts.eDocumentNumber}}<br>${text(l.eDispatchNumber)}: <span class="hd-mono">{{facts.eDocumentNumber}}</span>{{/if}}{{#if facts.eDocumentUuid}}<br>${text(l.eDocumentUuid)}: <span class="hd-mono">{{facts.eDocumentUuid}}</span>{{/if}}{{#if facts.formNumber}}<br>${text(l.dispatchFormNumber)}: <span class="hd-mono">{{facts.formNumber}}</span>{{/if}}`, " hd-field--4 hd-field--accent")}
</div>`;
  // A goods receipt is the business's own record and goes to nobody: it names the paper the
  // supplier sent the goods with instead.
  const dispatchNote = `{{#if facts.isGoodsReceipt}}{{#if facts.externalRef}}<div class="hd-boxes">
${field(l.supplierDispatchNumber, '<span class="hd-mono">{{facts.externalRef}}</span>', " hd-field--4")}
</div>{{/if}}{{else}}${notDispatchNote}{{/if}}`;
  const signs = `<div class="hd-signs"><div><span class="hd-sign__title">${text(l.deliveredBy)}</span></div><div><span class="hd-sign__title">${text(l.receivedBy)}</span></div></div>`;
  const definition = (
    layout: CommercialDocumentLayout,
    name: string,
    kind: string,
    body: string,
    head = headOf(text(l.party))
  ): TemplateDefinition => ({
    key: COMMERCIAL_DOCUMENT_TEMPLATE_KEYS[layout],
    name,
    kind,
    source: `${head}\n${body}\n{{> footer}}`,
    paper: "A4",
  });
  return Object.freeze({
    invoice: definition(
      "invoice",
      typeName("sales_invoice"),
      "invoice",
      [
        notEDocument,
        pricedLines(),
        totals,
        payment,
        ...(beforeFooter === undefined ? [] : [beforeFooter]),
      ].join("\n")
    ),
    offer: definition(
      "offer",
      typeName("quote"),
      "quote",
      `${pricedLines()}\n${options}\n${totals}\n${payment}`
    ),
    dispatch: definition(
      "dispatch",
      texts.print.titles.sales_dispatch,
      "dispatch",
      `${dispatchNote}
{{#if shipment}}<div class="hd-boxes">
${field(l.plate, '<span class="hd-mono">{{shipment.plate | default:""}}</span>')}
${field(l.driver, `{{shipment.driverName | default:""}}`)}
${field(l.carrier, `{{shipment.carrier | default:""}}`)}
{{#if shipment.shippedAt}}${field(l.shippedAt, "{{shipment.shippedAt | datetime}}")}{{/if}}
</div>{{/if}}
<table class="hd-table">
<thead><tr><th>#</th><th>${text(l.code)}</th><th>${text(l.description)}</th><th class="num">${text(l.quantity)}</th>{{#if facts.hasDeliveryDates}}<th>${text(l.deliveryDate)}</th>{{/if}}</tr></thead>
<tbody>
{{#each lines as line}}
<tr><td>{{line.number}}</td><td>{{line.code | default:""}}</td><td>${name}</td><td class="num">{{line.quantity | quantity:4:line.unit}}</td>{{#if facts.hasDeliveryDates}}<td>{{line.deliveryDate | day}}</td>{{/if}}</tr>
{{/each}}
</tbody>
</table>
{{#if facts.deliveryTerms}}<p class="hd-note">${text(l.deliveryTerms)}: {{facts.deliveryTerms}}</p>{{/if}}
{{#if facts.note}}<p class="hd-note hd-text">{{facts.note}}</p>{{/if}}
${signs}`,
      headOf(
        `{{#if facts.isGoodsReceipt}}${text(l.supplier)}{{else}}${text(l.party)}{{/if}}`
      )
    ),
    receipt: definition(
      "receipt",
      typeName("receipt"),
      "receipt",
      `<table class="hd-table">
<thead><tr><th>${text(l.description)}</th><th class="num">${text(l.amount)}</th></tr></thead>
<tbody>
{{#each lines as line}}<tr><td>${name}</td><td class="num">{{line.total | money:facts.currency}}</td></tr>{{/each}}
</tbody>
</table>
<div class="hd-summary">
<div>{{#if facts.isLira}}<p class="hd-note">${text(l.inWords)} {{totals.payable | words}}</p>{{/if}}{{#if facts.note}}<p class="hd-note hd-text">{{facts.note}}</p>{{/if}}</div>
<table class="hd-totals"><tr><td>${text(l.total)}</td><td>{{totals.payable | money:facts.currency}}</td></tr></table>
</div>
${signs}`
    ),
  });
};

export {
  COMMERCIAL_DOCUMENT_TEMPLATE_KEYS,
  commercialDocumentTemplates,
  layoutOf,
};
export type { CommercialDocumentLayout, CommercialDocumentTemplateOptions };
