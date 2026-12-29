# @handijitcom/domain-commercial-document

> Formerly `@handijit/domain-commercial-document` 0.5.2 (unpublished); see
> [Migrating](#migrating-from-handijitdomain-commercial-document).

[![npm version](https://img.shields.io/npm/v/@handijitcom/domain-commercial-document.svg)](https://www.npmjs.com/package/@handijitcom/domain-commercial-document)
[![npm downloads](https://img.shields.io/npm/dm/@handijitcom/domain-commercial-document.svg)](https://www.npmjs.com/package/@handijitcom/domain-commercial-document)
[![license](https://img.shields.io/npm/l/@handijitcom/domain-commercial-document.svg)](./LICENSE)

The commercial documents of Han Dijit's desktop programs (the service engine's `billing` and
`sales` modules) on `@handijitcom/data`'s contract layer: **quotes** with options, a discussed
option, decisions and revisions, proformas, sales and purchase **orders**, **dispatches**,
**invoices**, **returns**, **receipts**, freelance receipts and expense vouchers, and the types a
sector package adds. Every amount comes from `@handijitcom/domain-tax`'s one calculation; the
**document chain** carries lines on with partial shipments, amount discounts and uninvoiced
dispatches; **16-character number series** are bound to a node, which gives their numbers; a
draft is made **final in one transaction** that posts to `@handijitcom/domain-party`'s ledger
and hands the stock lines to the engine's hook; a final document is cancelled by reversal.
A final sales invoice is written as **GİB's UBL-TR e-invoice file** (e-Fatura or e-Arşiv, by the
buyer) for the user's integrator, or laid out as **GİB's e-Arşiv portal form** to copy field by
field, and the e-document issued for it is recorded beside it; `createSalesInvoices` runs all of
it for a program, from the number series to the return.
Printed layouts are `@handijitcom/doc-template` templates in `@handijitcom/document-theme`'s look;
the invoice's says it is not the e-document.

- No runtime dependency of its own: every import is a `@handijitcom` peer.
- Three entries: pure (`.`, 45.7 kB gzip), SQLite (`/sqlite`, 56.5 kB) and React (`/react`,
  17.4 kB); ESM and CommonJS with types for both.
- 265 tests, 100 % statements, branches, functions and lines; the e-invoice files are checked
  against GİB's own schema and schematron.
- Node 24+, Electron's main and utility processes, any evergreen browser for the pure and React
  entries.

## Table of contents

- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start](#quick-start)
- [When to use it](#when-to-use-it)
- [Concepts](#concepts)
- [API reference](#api-reference)
- [Sales invoices of a program](#sales-invoices-of-a-program)
- [A sale without VAT](#a-sale-without-vat)
- [Documents and series as records](#documents-and-series-as-records)
- [The invoice's page and list](#the-invoices-page-and-list)
- [Printing a final document](#printing-a-final-document)
- [E-invoice file](#e-invoice-file)
- [e-Arşiv portal](#e-arşiv-portal)
- [Tables](#tables)
- [Refusals](#refusals)
- [Migrating from @handijit/domain-commercial-document](#migrating-from-handijitdomain-commercial-document)
- [Bundle size](#bundle-size)
- [Contributing](#contributing)
- [License](#license)

## Requirements

| Entry                                            | Peers                                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `@handijitcom/domain-commercial-document`        | `@handijitcom/app-kit`, `data`, `decimal`, `domain-tax`, `tr`, `tr-codes` (types only: `doc-template`, `document-theme`) |
| `@handijitcom/domain-commercial-document/sqlite` | the above, `@handijitcom/date`, and `@handijitcom/domain-party`'s ledger (types only)                                    |
| `@handijitcom/domain-commercial-document/react`  | the above, `react` 19, `@handijitcom/ui` 4.14+, `react-bootstrap-icons`                                                  |

Node 24 or later (`node:sqlite`). The connection comes with `@handijitcom/data`'s data context;
the package imports no Node module.

## Installation

```sh
npm install @handijitcom/domain-commercial-document @handijitcom/app-kit @handijitcom/data \
  @handijitcom/date @handijitcom/decimal @handijitcom/domain-party @handijitcom/domain-tax \
  @handijitcom/tr @handijitcom/tr-codes
```

## Quick start

```ts
import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import {
  createPartyStore,
  migratePartySchema,
} from "@handijitcom/domain-party/sqlite";
import {
  createCommercialDocumentService,
  migrateCommercialDocumentSchema,
} from "@handijitcom/domain-commercial-document/sqlite";

const db = new DatabaseSync(":memory:");
migrateDataTables(db);
migratePartySchema(db);
migrateCommercialDocumentSchema(db);
const data = createDataContext(db);
const party = createPartyStore(data);
const accountId = party.accounts.ensure(
  party.contacts.save({ kind: "customer", name: "Ada Gıda" }).id
).id;

const documents = createCommercialDocumentService(data, {
  ledger: party.ledger,
});
documents.series.create({
  prefix: "SFT",
  name: "Satış faturası",
  documentType: "sales_invoice",
  isDefault: true,
});
const draft = documents.createDraft({
  type: "sales_invoice",
  date: "2026-11-10",
  accountId,
  party: { name: "Ada Gıda" },
  lines: [
    {
      description: "Vida",
      quantity: 20_000,
      unitCode: "C62",
      unitPrice: 1_255_000,
      vatRate: 2000,
    },
  ],
});
const invoice = documents.finalize(draft.id, draft.version);
invoice.number; // "SFT2026000000001"
invoice.totals.payable; // 30_120 (301,20 TL: 2 × 125,50 + %20 KDV)
party.ledger.balance(accountId).balance; // 30_120
```

## When to use it

Use it for every document a program issues or receives: quotes, orders, dispatches, invoices,
returns and receipts. It holds no product, stock or cash table: products come through an **item
source** (`items` option), stock moves in the engine's hook (`onEvent`), collections in
`@handijitcom/domain-treasury`. It connects to no e-Fatura or e-Arşiv service: every series
numbers its documents itself, and `eInvoiceXml` writes a final sales invoice as a file the user
uploads to his own integrator ([E-invoice file](#e-invoice-file)).

## Concepts

- **Class B rows** (ORTAK §2): a draft and its lines change freely under the optimistic lock; a
  change of the lines alone moves the document's `version` too. Once final, a document never
  changes: what follows (its breakdown, links, cancellation, a closing, a
  decision, a sending) is added to ledgers (`commercialdocument_tax`, `_link`, `_event`).
- **Money** is `Kurus` (ORTAK §4); quantities `Qty4`, prices `Price4`, rates `Pct2`, a foreign
  document's rate `Rate6`. A document's lira totals are kept at its fixed rate.
- **The chain:** a line made from a final line (`sourceLineId`) takes what is left of it (an
  order's undelivered quantity, a dispatch's uninvoiced, an invoice's unreturned) and its share of
  the source's amount discounts, the kuruş remainder on the part that takes the rest. What the source gave
  on its whole is kept apart (`carriedDiscount: { amount, rate, from }`) and shown under the lines, as the
  source shows it. It follows the draft's lines; `dropsCarriedDiscount: true` on a draft leaves it out, and no
  later part takes it instead.
- **An approved order's discount** may change until it is invoiced: `setDocumentDiscount(id, { amount } | { rate } | null)`
  answers `{ document, before }`, and `before` given back undoes it. A cancelled, closed or invoiced order and a
  discount over the order's lines are refused with the reason (`details`). The order's row stays as it was issued; the
  new amounts are laid over it wherever it is read, and what is made from it carries the new discount.
- **Special VAT base** (özel matrah, KDV Kanunu madde 23): a line's `specialVatBase`, without VAT and
  after its own discounts, is what its VAT is taken on (what is left of the price after the
  bullion's value or the purchase price), with GİB's code in `exemptionCode` (801–812). The
  breakdown keeps such lines in a row of their own with `outsideVatBase`, what VAT is not taken on.
  A conversion carries the source's share; a return always has it.
- **Price basis:** a line's `priceBasis` is the program's own JSON object of what the unit price was
  worked out from (the day's gold rate and its hour, grams, labour). It is stored with the line,
  carried to the documents made from it, never read by the package.
- **A sales return is an invoice** of type `IADE`: `finalize` numbers it from its own type's series
  or, given the `seriesId`, from the series of the invoice it gives back.
- **Quotes:** up to four options priced on their own beside the shared lines, a discussed option
  (`markDiscussed`), a decision (accepted, rejected, considering, lost) with its reason
  (`setOutcome`; `considering` takes a decision back while no live order or invoice stands on it),
  revisions (`revise`, `compareRevisions`), lines outside the price.
- **Events** (`onEvent`, inside the write's transaction; a throw undoes it):
  `commercialdocument.finalized`, `.cancelled`, `.closed`, `.reopened`, `.rejected`,
  `.undelivered`, `.decided`, with the stock lines to move or reverse.
- **Record types** (`COMMERCIAL_DOCUMENT_RECORD_TYPES`): `commercialdocument.document`,
  `commercialdocument.line`, `commercialdocument.series`.

## API reference

### Pure entry (`@handijitcom/domain-commercial-document`)

| Export                                                                                                                                                                                                                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `calculateCommercialDocument(input)`                                                                                                                                                                                     | The totals, lira totals, breakdown and each option's totals, from domain-tax's `calculateDocument`.                                                                                                                                                                                                                                                                                                                                                              |
| `breakdownRows(document, texts?)`, `otherTaxesOf(taxes, texts?)`                                                                                                                                                         | A document's amounts as rows that add up (lines, discount, each tax by name, grand total, what is withheld, amount to pay), and its taxes beside VAT by name.                                                                                                                                                                                                                                                                                                    |
| `validateDocument(input, type, { texts?, calculation? })`                                                                                                                                                                | What stops a draft from being final, as Turkish sentences; the check `finalize` runs.                                                                                                                                                                                                                                                                                                                                                                            |
| `cardlessVat`, `withCardlessRate`, `withExemption`, `withWithholding`, `withVatRate`, `withVatAmount`, `withSupplierVat`, `liveVatCorrections`, `vatChoiceOf`, `vatRatesOn`, `hasCard`, `isOrdinary`, `takesSupplierVat` | The VAT at the end of a document without the screen (see [The VAT at the end](#the-vat-at-the-end)).                                                                                                                                                                                                                                                                                                                                                             |
| `effectiveOption`, `storedRate`, `lineVatBase`                                                                                                                                                                           | The option a quote is priced with; the rate a final document stores; the amount a saved line's VAT is taken on.                                                                                                                                                                                                                                                                                                                                                  |
| `BUILT_IN_DOCUMENT_TYPES`, `SALES_INVOICE_TYPES`, `defineDocumentType`, `createTypeRegistry`                                                                                                                             | The built-in types (the sales invoice and its return in `SALES_INVOICE_TYPES`) and a sector package's own.                                                                                                                                                                                                                                                                                                                                                       |
| `formatDocumentNumber`, `parseDocumentNumber`, `isDocumentNumber`, `isSeriesPrefix`, `MAX_RUNNING_NUMBER`                                                                                                                | GİB's 16-character number.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `progressFieldsOf`, `limitFieldOf`, `remainingOf`, `carriedShares`, `stockLinesOf`, `resolveState`, `compareRevisions`                                                                                                   | The chain's rules and a document's state.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `commercialDocumentPrintData`, `commercialDocumentLiveData`, `commercialDocumentPaper`, `commercialDocumentTemplates`, `layoutOf`, `COMMERCIAL_DOCUMENT_TEMPLATE_KEYS`                                                   | A document as a template's data, and the `invoice`, `offer`, `dispatch` and `receipt` templates to install in the program's doc-template store. Only the program's company is printed. `commercialDocumentTemplates(texts, { beforeFooter })` prints a piece of template above the invoice's footer (a sentence of the program), its values given beside the print data: `{ ...printData, warranty }` ([Printing a final document](#printing-a-final-document)). |
| `CommercialDocumentError`, `isCommercialDocumentError`, `commercialDocumentError`, `COMMERCIAL_DOCUMENT_REFUSAL_CODES`                                                                                                   | The refusals (see [Refusals](#refusals)).                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `eInvoiceXml(document, options)`, `eInvoiceIssues(document, options)`                                                                                                                                                    | A final sales invoice or return as GİB's UBL-TR e-invoice file, and what stops one ([E-invoice file](#e-invoice-file)).                                                                                                                                                                                                                                                                                                                                          |
| `readReceivedInvoice(xml, { texts? })`                                                                                                                                                                                   | A received e-Fatura or e-Arşiv invoice's UBL-TR file as a supplier, a number, a day and lines to draft a purchase invoice from; the signature is not checked.                                                                                                                                                                                                                                                                                                    |
| `eArchivePortalSheet(document, options)`                                                                                                                                                                                 | A final sales invoice or return as GİB's e-Arşiv portal form, in its order, each value as typed there ([e-Arşiv portal](#e-arşiv-portal)).                                                                                                                                                                                                                                                                                                                       |
| `COMMERCIAL_DOCUMENT_TEXTS`, `mergeCommercialDocumentTexts`                                                                                                                                                              | Every Turkish sentence; a program's words over them.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `EXEMPTION_FIELD`, `EXEMPTION_OPTIONS`, `isExemption(code)`, `untaxedLines(lines)`                                                                                                                                       | The exemption code of a sale without VAT: a card's field, GİB's list, and which lines do not say it ([A sale without VAT](#a-sale-without-vat)).                                                                                                                                                                                                                                                                                                                 |
| `documentRecordLines(document, texts?)`                                                                                                                                                                                  | The lines as the invoice's page lists them: quantity, unit in words, price and amount on the document's own VAT basis.                                                                                                                                                                                                                                                                                                                                           |
| `documentFields({ account?, types?, texts? })`, `seriesFields({ types, texts? })`                                                                                                                                        | The fields of the documents' and the number series' records, for engine-kit's `defineRecord` ([Documents and series as records](#documents-and-series-as-records)).                                                                                                                                                                                                                                                                                              |
| `COMMERCIAL_DOCUMENT_RECORD_TYPES`                                                                                                                                                                                       | The polymorphic record types.                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### Service (`@handijitcom/domain-commercial-document/sqlite`)

`createCommercialDocumentService(data, options)` answers `CommercialDocumentService`. Options:
`ledger` (domain-party's `LedgerService`, or a function giving it), `partyOf(accountId)`, `items`
(item sources by `<package>.<entity>`), `types`, `unpostedTypes`, `requiresApproval(document)`,
`texts`, `onEvent`.

`unpostedTypes` are the types whose final documents post nothing, for an engine whose debt comes
from its own records (ORTAK §17: a work order's lines are the debt). Such an engine keeps the
invoice **and its return** off the ledger, `unpostedTypes: [...SALES_INVOICE_TYPES, "proforma"]`:
with the invoice alone kept off, its return would credit an amount the invoice never debited. A
bookkeeping program leaves the option out, and both post.

`finalize(id, version, { postsDebt: false })` keeps **one** document off the ledger: the host posts
its debt itself in the same transaction, line by line with a day of its own each (the lines of a
payment plan of `@handijitcom/domain-billing-schedule`), and takes them back when
`commercialdocument.cancelled` or `commercialdocument.rejected` is raised. The sales invoices'
`issue(id, version, { postsDebt: false })` does the same.

`movePartyAccount(fromId, toId, reason?)` moves the documents of one account to another when
domain-party merges two (`createPartyStore`'s `onAccountMerge`); a final document keeps its number,
its amounts and the party it was issued to.

| Group    | Operations                                                                                                                                                                                                                                                            |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drafts   | `createDraft`, `updateDraft`, `removeDraft`, `restoreDraft`, `calculate`, `validate`, `setHold`, `returnToPreparer`, `markDiscussed`                                                                                                                                  |
| Approval | `requestApproval`, `approve`, `rejectApproval`                                                                                                                                                                                                                        |
| Final    | `finalize`, `cancel`, `reject`, `close`, `reopen`, `setOutcome`, `addReference`, `recordSent`, `recordFollowUp`, `recordUndelivered`, `excludeFromExport`, `recordEDocument`, `recordFormNumber`, `recordDispatchNumber`, `recordDeliveryDate`, `setDocumentDiscount` |
| Chain    | `convert`, `revise`, `compareRevisions`, `remaining`, `links`, `uninvoicedDispatches`, `undelivered`, `rebuildProgress`                                                                                                                                               |
| Reads    | `get`, `list`, `events`, `types`                                                                                                                                                                                                                                      |
| Cards    | `series` (`create`, `update`, `remove`, `get`, `list`, `takeOver`, `peekNext`), `vehicles`, `drivers`                                                                                                                                                                 |

The schema: `migrateCommercialDocumentSchema(db, { transaction? })` after `migratePartySchema`,
`COMMERCIAL_DOCUMENT_SCHEMA_VERSION` steps (the seventh indexes the words of the documents there are, the
tenth lets a quote be decided again),
`COMMERCIAL_DOCUMENT_MODULE` for an engine's
chain, `COMMERCIAL_DOCUMENT_TABLES`, `COMMERCIAL_DOCUMENT_SCHEMA_SQL`.

`documents.list(query)` takes an order (`sort: { by, direction }`, an empty value last), several
origins (`origins`) and a page.

Documents are found by a full-text index that triggers keep: every word is the beginning of a word,
Turkish letters folded, and a 16-character number is found by its running number too (`123`).
`documentSearchFilter(db, query, alias?)` gives the same search as a condition for a host's own
statement (`{ sql, params, isNarrow }`, or null when nothing is searchable).

### Screens (`@handijitcom/domain-commercial-document/react`)

`SalesInvoicePage`, `invoiceColumns` and `invoiceBadge` are a program's invoice screens
([The invoice's page and list](#the-invoices-page-and-list)).

`CommercialDocumentEditor` is app-kit's `DocumentEditor` over a draft the host holds: the lines
as a keyboard-filled sheet, the live totals and breakdown, the issues as buttons that take the
user to their cell or to the host's header (`onHeaderIssue`), and ⌘S to submit. No line asks for its
VAT: its amount ("Tutar") is before it, and the VAT of the lines together is under them, in
`VatSection`. A value no document takes (a quantity or a price below zero, a discount outside 0–100) is refused in its
cell, and "Sil" at a line's end removes it. `defaultVatRate` is the rate a line without a card starts with (default the general rate of the
date), and `rateOf` a card's own rate, for a line whose exemption is taken back. The host's `onChange` keeps
the whole draft: the lines and `vatCorrections`. A page that has the submit button itself gives `isSubmitHidden` and calls `submit()` on the editor's `ref`. Also
`useDocumentEditor` (it takes `defaultVatRate`), `IssueList`, `documentTotals`, `columnOf`, `EDITOR_COLUMNS`,
`CommercialDocumentTextsProvider` and `useCommercialDocumentTexts`. Import
`@handijitcom/domain-commercial-document/styles.css` after app-kit's.

#### The VAT at the end

`VatSection` is the same section on its own, for a screen with lines of its own (a goods receipt, a payment
step). It takes a `CalculationInput`, whose lines carry the VAT they are kept with, and hands back the same
object with the choice on its lines:

```tsx
import type { DraftInput } from "@handijitcom/domain-commercial-document";
import { VatSection } from "@handijitcom/domain-commercial-document/react";
import type { Pct2 } from "@handijitcom/decimal";

export const ReceiptVat = (props: {
  draft: DraftInput;
  onChange: (next: DraftInput) => void;
}) => (
  <VatSection
    value={props.draft}
    onChange={props.onChange}
    defaultVatRate={2000 as Pct2}
    isSupplier
  />
);
```

| Prop              | What it does                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| `value`           | The money fields and the lines (`date`, `currency`, `pricesIncludeVat`, `vatCorrections`)            |
| `onChange`        | The same object with the lines' VAT and `vatCorrections` changed                                     |
| `defaultVatRate?` | The company's rate, for lines without a card; default the general rate of the date                   |
| `calculation?`    | The calculation the page has already                                                                 |
| `isCarded?`       | Whether a line is of a card; default one with an `item`                                              |
| `rateOf?`         | A card's own rate, for a line whose exemption is taken back; default the last it had here            |
| `isSupplier?`     | A supplier's own paper (`takesSupplierVat(type)`): a rate and its VAT may be typed over              |
| `hasReasons?`     | Offers the exemption and the withholding; default true, and always shown when a line has one already |
| `isInTotals?`     | The page's own totals say the VAT: here it shows only where it may be typed over                     |
| `isReadOnly?`     | Changes nothing                                                                                      |
| `nameOf?`         | What a line is called where it is chosen; default its description or its code                        |

- **One "KDV" line**, or one a rate when there are several. On a supplier's paper it is a table: the rate may be
  changed (every line of the rate goes to the new one, no card changes) and the VAT typed as the supplier has it.
- **Over a lira off** (one unit of the document's currency) the section asks first: "Hesaplanan 400,00 TL, siz
  300,00 TL yazdınız. Doğru mu?" There the lines the supplier has at another rate can be chosen
  (`withSupplierVat`); what is left of the difference is kept.
- **Lines without a card** have one rate together. A line added later takes it (`cardlessVat`).
- **Exemption and withholding** wait behind "İstisna ya da tevkifat" until they are wanted; a sale's line at 0 %
  asks for its reason at once. With several lines each is for the ticked ones, all of them at first. A line taken
  out of the exemption has its rate again.
- Lines with a special base (özel matrah) keep their rate and code, in a row of their own.

**The supplier's VAT** is kept as `vatCorrections: [{ rate, difference, base }]`, the supplier's less the one worked
out. The difference goes to the lines of the rate, so the lines, the breakdown, the totals, the account's debt
and what the goods cost (`baseAmount`) always add up: with prices without VAT the bases stay and the total moves;
with prices that include VAT the total stays and the bases move. A sale and a return refuse it
(`INVALID_INPUT`), and a document made from another does not inherit it. It is of the lines as they were (`base`,
the rate's amount without VAT): once they come to another amount it counts no more and is not saved
(`liveVatCorrections`).

## Sales invoices of a program

`createSalesInvoices(documents, options)` runs a program's sales invoices and their returns over the
document service. The program gives its customer's card and its company as they are now
(`@handijitcom/domain-party`'s contact and `@handijitcom/data`'s `readCompany` row fit as they are):

```ts
import { readCompany } from "@handijitcom/data/sqlite";
import type { AccountId } from "@handijitcom/domain-party";
import { createSalesInvoices } from "@handijitcom/domain-commercial-document/sqlite";

const invoices = createSalesInvoices(documents, {
  contactOf: (accountId) => {
    const account = party.accounts.get(accountId as AccountId);
    return account === null ? null : party.contacts.get(account.contactId);
  },
  company: () => readCompany(data),
  eInvoice: true,
});
invoices.ensureSeries(); // SFT and EFT, when missing
const invoice = invoices.issue(draft.id, draft.version); // SFT… or EFT…, by the customer
invoices.check(invoice.id).issues; // what is missing for the e-invoice, in Turkish
invoices.file(invoice.id).xml; // GİB's UBL-TR file
const back = invoices.returnDraft(invoice.id, { date: "2026-12-22" });
invoices.issue(back.id, back.version); // the next number of the same series, IADE
```

| Operation                                             | What it does                                                                                                                                                                                                            |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ensureSeries()`                                      | Opens the default series (`SFT`) when sales invoices have none, and the e-Fatura one (`EFT`) when none is for e-Fatura; `series` gives other prefixes. A prefix in use is left to the user.                             |
| `issue(id, version)`                                  | Makes a draft invoice or return final in one transaction: a registered e-Fatura user's (`eInvoiceStatus` `einvoice`) from the e-Fatura series as `TEMELFATURA` (or the draft's `TICARIFATURA`), else `EARSIVFATURA`.    |
| `returnDraft(id, { date, note?, lines? })`            | A return draft of what is left of the invoice, or of the `lines` given (`{ line, quantity }`).                                                                                                                          |
| `check`, `file`, `portal`                             | e-Fatura or e-Arşiv and what is missing, the UBL-TR file, the portal's form. A return names its invoice by the recorded e-document's number, else its own; one written by hand, the invoice linked with `addReference`. |
| `recordEDocument(id, { number, uuid })`               | The e-document issued for it.                                                                                                                                                                                           |
| `returnState(id)`                                     | `none`, `partial` or `full`.                                                                                                                                                                                            |
| `related(id)`                                         | An invoice's live returns, or the invoices a return gives back: `{ id, number }`.                                                                                                                                       |
| `untaxed(ids)`, `exempt(id, version, code, lineIds?)` | The lines without VAT of the invoices together, and the code written on a draft's ([A sale without VAT](#a-sale-without-vat)).                                                                                          |
| `liveInvoices({ origin, accountId? })`                | The invoices that still stand for a record, drafts included; none once they are cancelled, rejected or given back whole, so the record may be invoiced again.                                                           |

With `eInvoice: false` (a hotel, a car dealer that only prints) there is one series and no scenario,
and `check`, `file`, `portal` and `recordEDocument` are refused (`E_INVOICE_OFF`). The sentences name
the program's screens ("Ayarlar › Firma'da …", "Müşteri kartında …"): `customer: { name: "Hasta", of: "hastanın" }` says them with the program's
own word, and `texts` replaces any of them.

## A sale without VAT

GİB asks why a line has no VAT (the exemption code), and a tax document is not issued without it. Which reason holds is
the company's to say: the package suggests none. To connect it:

1. **The card.** Add `exemption: EXEMPTION_FIELD` beside the card's `vat_rate`: it is there only while that rate is 0.
   Keep it as the card's `exemptionCode`, and write it on the draft's line (`exemptionCode`).
2. **The operation.** Give `issue` the code the screen sends, `null` when it sends none. It goes on the lines at 0 % that
   have no code, in the same transaction; while one is needed and none came, the refusal names the field `exemption`.

   ```ts
   const issueInvoice = ({ invoice, version, exemption = null }) =>
     invoices.issue(invoice, version, { exemption });
   const exemptInvoice = ({ invoice, version, exemption, lines }) =>
     invoices.exempt(invoice, version, exemption, lines);
   ```

3. **The page.** Give `SalesInvoicePage`'s port `issue` and `exempt`, and drop the program's own "Faturayı kes" from
   `nextStep`. The row's `untaxed` comes from `documentRecordService`.

   ```tsx
   port={{
     ...port,
     issue: ({ id, version }, exemption) => call("invoice.issue", { invoice: id, version, exemption }),
     exempt: ({ id, version }, exemption, lines) =>
       call("invoice.exempt", { invoice: id, version, exemption, lines }),
   }}
   ```

4. **A sale, a payment or a delivery that invoices as it saves.** The code has to be there before the operation, so that
   nothing is left half done. Let the operation the form reads answer `untaxedLines(lines)` of what it would invoice,
   draw `<ExemptionField untaxed={…} value={…} onChange={…} error={…} />` in the form (it draws nothing when no line
   needs it), require the choice while `untaxed.unsaid > 0`, and send it with the rest to `issue` or `finalize`.
5. **Several drafts at once.** `invoices.untaxed(ids)` counts them together; while `unsaid > 0` open one
   `<ExemptionDialog untaxed={…} submitLabel="Faturaları kes" onSubmit={…} />` and give its code to every `issue`.

`exempt` without `lines` writes on the lines that have no code, or on all of them once each has one. A host that gives no
`exemption` to `issue` is refused as before (`DOCUMENT_INVALID`).

## Documents and series as records

`documentRecordService` and `seriesRecordService` give the documents and the number series the shape
of `@handijitcom/engine-kit`'s `RecordService`, so its `serviceRecordOps` lists, opens and saves them
as any record of the engine. The package does not depend on engine-kit.

```ts
import { defineRecord, serviceRecordOps } from "@handijitcom/engine-kit";
import { documentFields } from "@handijitcom/domain-commercial-document";
import { documentRecordService } from "@handijitcom/domain-commercial-document/sqlite";

const INVOICE = defineRecord({ ...definition, fields: documentFields() });
const record = documentRecordService(documents, {
  types: [...SALES_INVOICE_TYPES],
  origin: { type: "stay.stay", field: "stay", filter: "stay" },
  row: ({ id }) => ({
    open_amount: owedOf(id), // when the debt comes from the engine's records
    return_state: invoices.returnState(id),
  }),
  detail: ({ id }) => ({ related: invoices.related(id) }),
  filters: { unpaid: (row, value) => (row.open_amount ?? 0) > 0 === value },
});
serviceRecordOps(INVOICE, record, { track });
```

- **A save writes only the fields it gives**: a field the form does not show keeps its value. A
  draft's day, due day and note are written (`header` gives others); a final document is refused, and
  a new one comes from its source (`createDraft`), not from here.
- **The list** is searched, filtered (`status`, `type`, `account`, `date`, the origin's and the
  engine's own `filters`; an unknown one throws), ordered by any column of the row, the engine's own
  included, and paged. Only the page's documents are read. A filter that tests a row, and an order by
  an engine's column, need every matching row: give a filter as what it asks of the documents where
  `DocumentQuery` can say it, `{ query: (value) => ({ lacksEDocument: value === true }) }`.
- **`seriesRecordService(documents, { types })`** with `seriesFields({ types })`: prefix, name, type
  (set once), default, `is_e_invoice` (the series of registered e-Fatura users' invoices) and in use.

## The invoice's page and list

`SalesInvoicePage` is an invoice or a return on app-kit's `RecordPage`. It reaches the program through
a narrow `port`, so it knows no channel, and takes the row of `documentRecordService`:

```tsx
import {
  invoiceColumns,
  SalesInvoicePage,
} from "@handijitcom/domain-commercial-document/react";

<SalesInvoicePage
  id={id}
  port={{ get, print, check, portal, saveFile, recordEDocument }}
  onBack={toInvoices}
  origin={(invoice) => ({ label: "Fiş", value: invoice.receipt_no, onOpen })}
  onOpenParty={openCustomer}
  onOpenInvoice={openInvoice}
  renderCollect={({ invoice, onClose, onDone }) => <Collect … />}
  renderReturn={({ invoice, onClose, onDone }) => <GiveBack … />}
/>;

<DataTable rows={rows} columns={invoiceColumns({ onOpenParty: openCustomer, rows })} … />;
```

- "Tahsil et" is the page's next step while something is unpaid, "İade et" is offered until the
  invoice is given back whole; each opens the program's own dialog, and `onDone` reads the invoice
  again. Without the dialog the action is not offered.
- The e-Belge card names the kind, the recorded number and ETTN and what is missing for the file, which
  is not saved until it is complete; "e-Arşiv portalına aktar" lays an e-Arşiv invoice out as the
  portal's form, each value with its copy button.
- With `issue` in the port the page offers "Faturayı kes" on a draft, and with `exempt` "KDV istisna kodu"
  ([A sale without VAT](#a-sale-without-vat)).
- `eInvoice={false}` leaves the e-Belge part out, and the port needs only `get` and `print`.
- With e-invoices a draft says what the company's and the customer's cards are missing before it is issued;
  `onOpenCompany` is the way to the company's details.
- The invoice's lines are listed when the row has `lines`: `documentRecordService` gives them for the
  open one, `documentRecordLines(document, texts?)` for a row of the program's own.
- `invoiceColumns` are keyed by the record's fields, so a heading's click is the list's `sort.field`.
  Given the `rows` on the screen, "e-Belge no" is a column only when one of them has it.
  `invoiceBadge(row, texts?)` is the state: a draft's or cancelled one's own, then what was given back,
  then its money.
- The words are `COMMERCIAL_DOCUMENT_TEXTS`' `fields`, `invoiceStatuses`, `invoicePage`,
  `eDocumentCard`, `portalDialog` and `eDocumentDialog`; a program whose customer has another name
  gives `fields.party_name` to `CommercialDocumentTextsProvider`.

## Printing a final document

A final document is printed as it was first printed: `@handijitcom/doc-template` 1.5's `createOutputs`
keeps the data, the letterhead and the template of its first printout (`frozen`), and what is born
afterwards is laid over it (`live`). `commercialDocumentLiveData(document, { texts? })` is that part:
the cancellation's stamp, in the letterhead's subtitle too, and the recorded e-document's number and
ETTN.

A printed line has one price, the document's own (`pricesIncludeVat`: with VAT or without it), and
`quantity × unitPrice − discount` is its `amount`. No line has a VAT column: VAT stands in the breakdown at the
bottom only, whose first row then says "KDV hariç". The discount of the whole document (`documentDiscount`) stands there
too, "İskonto" or "İskonto (%10)", and is not spread over the lines; beside it the lines' own are "Satır iskontoları". The discount that came from the quote, proforma or order the document is
made from stands there the same way; beside one of the document's own it says whose it is ("Tekliften gelen iskonto (%10)").
Sources with different rates have no rate on the row. The e-invoice's file and the portal's sheet are always without
VAT, line by line. A unit is printed by its name; a code nobody named is left out.

```ts
import {
  commercialDocumentLiveData,
  commercialDocumentPaper,
  commercialDocumentPrintData,
  commercialDocumentTemplates,
} from "@handijitcom/domain-commercial-document";

const { invoice } = commercialDocumentTemplates(undefined, {
  beforeFooter: WARRANTY_LINE, // reads `warranty`
});
outputs.register({
  code: "invoice",
  layouts: { A4: invoice },
  data: (id, company) => ({
    ...commercialDocumentPrintData(documents.get(id), { company }),
    warranty: warrantyOf(id),
  }),
  frozen: (id) => commercialDocumentPaper(documents.get(id)),
  live: (id) => commercialDocumentLiveData(documents.get(id)),
});

// The engine's step: issued and kept in one transaction.
data.transaction(() => {
  const issued = invoices.issue(draft.id, draft.version);
  outputs.render({ output: "invoice", record: issued.id });
});
```

`commercialDocumentPaper(document)` is false for a draft and true for a final document. An order whose discount was changed
since has a paper of its own for each discount, so its next printout says the new one and the earlier ones stay.

Keeping the first printout is the **engine's** step: neither `finalize` nor `createSalesInvoices`'
`issue` prints, and the package's code takes only types from doc-template. The engine renders the
document in the transaction that issues it; left to the first time a user prints it, the document
would be kept as it stands then. What the customer owes in all is printed on the
account statement alone. A draft is not kept.

A dispatch is printed as "Sevk fişi" (a goods receipt as "Mal kabul fişi"), never as an irsaliye: its
layout says first that it is neither an e-İrsaliye nor the authorised printer's sevk irsaliyesi and does
not replace them. `recordDispatchNumber(id, number)` writes the number of the one the goods left with,
GİB's 16 characters as an e-İrsaliye's and any other as a printed form's; the printout names it,
`dispatchNumberOf(document)` reads it back and `DispatchNumberDialog` (`/react`) asks for it. A dispatch
kept as first printed before 2.18 keeps its old printout.

A goods receipt is the business's own record and goes to nobody: it names the "Tedarikçi", prints the
supplier's irsaliye number (`externalRef`) and leaves the notice out. On either paper "Fiili sevk" and
the lines' "Teslim tarihi" are printed only when there is one, and lines that differ in nothing the
paper says (one product of one lot, shipped box by box) are one row.

A column no line fills ("Kod", "İskonto") and a box the party has nothing for ("Telefon", "Vergi dairesi / no",
"Adres") are not printed. `about` names the record the document is of, a box each:
`commercialDocumentPrintData(document, { company, about: [{ label: "Plaka", value: "34 ABC 123" }] })`; one without a
value is left out. `purpose: "34 TIB 45 · IE000002"` says the same in one line, "Ne için". A sales invoice, quote, proforma and sales order print the company's bank accounts (doc-template's
`{{> payment}}`); a return, a purchase, a dispatch and a receipt do not.

## E-invoice file

`eInvoiceXml(document, { supplier, buyer, returned?, timeZone?, texts? })` writes a final sales
invoice or sales return as GİB's UBL-TR 1.2 invoice (UBL 2.1): an unsigned UTF-8 XML file the user
uploads to his own private integrator, who signs it and sends it to GİB. The package connects to
neither.

- **e-Fatura or e-Arşiv, by the buyer:** a customer registered in GİB's e-Fatura users list
  (`buyer.eInvoice`, the user's mark on the customer) gets an e-Fatura (`TEMELFATURA`, or
  `TICARIFATURA` when the document's `scenario` says so; a return never `TICARIFATURA`), anyone
  else an e-Arşiv invoice (`EARSIVFATURA`). A final consumer who gives no TCKN is written with
  `11111111111`, on an e-Arşiv invoice only (GİB's notice of 1 August 2018).
- **The invoice type from the lines:** `SATIS`; `TEVKIFAT` with VAT withholding (each line's code
  and share); `ISTISNA` with a code of GİB's exemption list (351 and 555 stay a sale);
  `OZELMATRAH` with a special VAT base (the line's amount whole, the VAT's `TaxableAmount` the
  special base with its code; lines with ordinary VAT may stand beside it); `IADE` for a return,
  naming the invoices it gives back (`returned`). Withheld, exempt and special base lines go on
  separate invoices.
- **Number and ETTN:** the document's number (`ABC2026000000001`) and its id in capitals; the same
  document always gives the same bytes.
- **Totals** as "UBL-TR Ortak Elemanlar" §2.2.37 defines them: `LineExtensionAmount` the quantity ×
  price total, `AllowanceTotalAmount` every discount (each line carries its own and its share of
  the document discount), `TaxExclusiveAmount` the base, `TaxInclusiveAmount` with the taxes,
  `PayableAmount` less the withheld VAT; two decimals.
- **Prices that include VAT** are written without it: each line's base and VAT and every total are
  the document's own, a discount is stated without its VAT, and `PriceAmount` is the shortest
  decimal that times the quantity is the line's amount to the kuruş. The line's VAT may be one
  kuruş from its rate on the rounded base (0,15 TL at %20 is 0,12 + 0,03); GİB's schematron
  compares no price, amount or VAT with another, so such a file passes. An integrator's own checks
  are the integrator's.
- **The parties:** the company's VKN (or a sole proprietor's TCKN with the owner's names), tax
  office, district and province; the buyer from `buyer.party` (the customer's current card) or the
  document's party.
- **Other taxes:** ÖTV, the accommodation tax (0059, on a `SATIS` invoice) and any other tax GİB
  has a code of stand beside VAT in the same `TaxTotal`, a fixed amount without a percentage.
- **Not written** (an issue instead): a tax GİB has no code of, stopaj, an internet sale, a special
  base code without its base, a registered export, a withholding return, a buyer abroad, a
  currency with more than two decimals.

`eInvoiceIssues(document, options)` lists what stops a document, as Turkish sentences with the
field to correct (a missing district or province, tax office, a person's names…); `eInvoiceXml`
refuses such a document (`INVALID`, `details.reason` `E_INVOICE_INVALID`, `details.issues`). The
schema requires one element in `ext:ExtensionContent`: the file carries the placeholder GİB's
sample invoices carry, and the signer puts its signature there. The tests check every kind of
file against GİB's schema (UBL-TR 1.2.1 package) and schematron (e-Fatura package, both checks
`efatura` and `earchive`), vendored with their sources in `__tests__/fixtures/ubl-tr`.

The service's `recordEDocument(id, { number, uuid })` records the e-document issued for a final
sales invoice or return (on GİB's portal or through an integrator), so the two are matched:
`eDocumentNumber` and `eDocumentUuid` come with the document and its list row, and the printed
invoice names them.

## e-Arşiv portal

GİB's free e-Arşiv portal takes no file: each invoice is typed into its form by hand.
`eArchivePortalSheet(document, { buyer, returned?, texts? })` lays a final sales invoice or
return out as that form, part by part in the order of GİB's guide to the portal's invoice screen
("e-Arşiv Fatura uygulamasına dâhil olmayan mükelleflerce … GİB portalinden düzenleme kılavuzu"),
every value as it is typed there, so a screen shows each with a copy button:

| Part      | Fields                                                                                                                                                                                    |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invoice` | Düzenlenme tarihi, Para birimi ("Türk Lirası"), Döviz - TL kuru (a foreign invoice), Fatura tipi (SATIŞ, TEVKİFAT, İSTİSNA, ÖZEL MATRAH, İADE), a return's invoices                       |
| `buyer`   | VKN/TCKN ("11111111111" for a final consumer who gives none), Unvan for a VKN or Adı and Soyadı for a TCKN, Vergi dairesi, Ülke, Adres                                                    |
| `lines`   | each line: Mal/hizmet, Miktar, Birim (GİB's unit name: "Adet", "Saat"), Birim fiyat, İskonto tutarı, Mal/hizmet tutarı, Özel matrah tutarı (a special base's line), KDV oranı, KDV tutarı |
| `totals`  | what the portal works out, to compare: Mal/hizmet toplam tutarı, Toplam iskonto, Hesaplanan KDV, Vergiler dahil toplam tutar, Tevkif edilen KDV, Ödenecek tutar                           |
| `note`    | the document's note, then the exemption, special base and withholding codes, which the portal's form takes in its note                                                                    |

Amounts are in Turkish digits without the currency (`1.250,00`), quantities and rates as numbers
(`1,5`, `20`); prices that include VAT are given without it, as in the file. The portal works the
VAT out itself, so an invoice may come out a kuruş apart there: its Ödenecek Tutar may be typed to
round it. `issues` are the file's checks without the company's (the portal knows it) and
without the address's district and province (free text there); a buyer registered as an e-Fatura
user is `PORTAL_EINVOICE_BUYER`: his invoice is an e-Fatura, not the portal's. The portal gives
the e-document its own number and ETTN; the host records them with `recordEDocument`.

## Tables

| Table                                                     | Class        | What it holds                                                                                                 |
| --------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------- |
| `commercialdocument_series`                               | main         | A number series bound to a node.                                                                              |
| `commercialdocument_document`                             | document (B) | A document; final once `finalized_at` is set; the recorded e-document's number and ETTN are its bond columns. |
| `commercialdocument_line`                                 | document (B) | Its lines with their calculated amounts.                                                                      |
| `commercialdocument_tax`                                  | ledger       | A final document's breakdown.                                                                                 |
| `commercialdocument_link`                                 | ledger       | Conversions, returns, revisions, references.                                                                  |
| `commercialdocument_event`                                | ledger       | What happened to a document afterwards.                                                                       |
| `commercialdocument_vehicle`, `commercialdocument_driver` | main         | A dispatch's vehicle and driver cards.                                                                        |
| `commercialdocument_line_progress`                        | derived      | Delivered, invoiced and returned quantities.                                                                  |
| `commercialdocument_schema`                               | auxiliary    | The module's schema version.                                                                                  |

## Refusals

Every refusal is a `CommercialDocumentError` (`@handijitcom/data`'s `ServiceError`) with an
ORTAK §10 `code`, a Turkish `message`, `fields` and `details.reason` naming the refusal (a key of
`COMMERCIAL_DOCUMENT_TEXTS.errors`, such as `SERIES_OTHER_NODE`): `INVALID` (an input to
correct; `DOCUMENT_INVALID` carries `details.issues`), `NOT_FOUND`, `CONFLICT`, `WRONG_STATUS`,
`BLOCKED` and `LIMIT_REACHED` (a series out of numbers). `@handijitcom/data`'s
`VERSION_CONFLICT`, `DELETED` and `DOCUMENT_FINAL` pass through as they are.

## Migrating from @handijit/domain-commercial-document

Nobody used the archive package, so no alias is kept. With the names mapped, the archive build and
this one answer 38,805 random calls of the pure entry and 150 random SQLite scenarios
(1,226 service calls) alike, money totals to the kuruş, apart from the fixes in the
[CHANGELOG](./CHANGELOG.md) and domain-tax 1.0's own decisions.

| 0.5.2                                                                                                                | 1.0.0                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `belge_*` tables, module `belge`                                                                                     | `commercialdocument_*`, module `commercialdocument`, one schema step                                                                    |
| `cari_account_id`, `cari_movement_id` (to `cari_account`, `cari_movement`)                                           | `account_id`, `movement_id` (to `party_account`, `party_movement`)                                                                      |
| JSON columns `shipment`, `other_taxes`, `serial_numbers`, `internet_sale`, `fix_issues`, `options`                   | the same with `_json`                                                                                                                   |
| `cariAccountId`, `cariMovementId`; type `cari`, `cariKind`, `needsCari`; series `ebelgeType`                         | `accountId`, `movementId`; `account`, `movementKind`, `needsAccount`; `eDocumentType`                                                   |
| `createBelgeService`, `BelgeHizmeti`, option `cari`                                                                  | `createCommercialDocumentService`, `CommercialDocumentService`, option `ledger`                                                         |
| `BelgeError` (codes such as `SERIES_FULL`)                                                                           | `CommercialDocumentError` (ORTAK §10 code, `details.reason` `SERIES_FULL`)                                                              |
| `BELGE_TEXTS`, `mergeBelgeTexts`, `fillText`                                                                         | `COMMERCIAL_DOCUMENT_TEXTS`, `mergeCommercialDocumentTexts`; `fillText` is app-kit's                                                    |
| `calculateBelge`, `BelgeCalculation`, `BelgeDocument`, `BelgeIssue`                                                  | `calculateCommercialDocument`, `DocumentCalculation`, `CommercialDocument`, `DocumentIssue`                                             |
| issue `CARI_REQUIRED`; errors `CARI_SERVICE_MISSING`, `CARI_ACCOUNT_NOT_FOUND`                                       | `ACCOUNT_REQUIRED`; `LEDGER_MISSING`, `ACCOUNT_NOT_FOUND`                                                                               |
| events `belge.kesinlesti`, `.iptal`, `.kapandi`, `.yeniden_acildi`, `.reddedildi`, `.teslim_edilmedi`, `.sonuclandi` | `commercialdocument.finalized`, `.cancelled`, `.closed`, `.reopened`, `.rejected`, `.undelivered`, `.decided`                           |
| record types `belge.document`, `belge.line`, `belge.series`                                                          | `commercialdocument.document`, `.line`, `.series`                                                                                       |
| `./print` entry: `renderBelge`, `BELGE_TEMPLATES`, `belgePrintData`                                                  | pure entry: `commercialDocumentTemplates` (doc-template `TemplateDefinition`s), `commercialDocumentPrintData`; render with doc-template |
| `BelgeEditor`, `LineGrid`, `NumberCell`, `TaxBreakdown`, `useBelgeEditor`, `focusCell`                               | `CommercialDocumentEditor` on app-kit's `DocumentEditor`, `useDocumentEditor`, `documentTotals`                                         |
| line `measure`, line `section`; `setStage`, `stage`, `list({ stage })`                                               | removed (not in the service engine's scope)                                                                                             |

## Bundle size

| File               | Gzip     | Budget   |
| ------------------ | -------- | -------- |
| `build/index.mjs`  | 45.73 kB | 46.30 kB |
| `build/sqlite.mjs` | 56.50 kB | 57.20 kB |
| `build/react.mjs`  | 17.44 kB | 18.00 kB |
| `build/styles.css` | 0.67 kB  | 0.95 kB  |

## Contributing

```sh
npm install
npm run verify
```

`verify` runs lint, the architecture check, the type check, the tests with 100 % coverage, the
build, the build check, the size budgets, publint, attw and the smoke test of the packed tarball.

## License

MIT
