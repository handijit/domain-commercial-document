# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.32.2] - 2027-01-02

### Changed

- Requires `@handijitcom/ui` 4.36.3.

### Fixed

- `invoiceColumns`: a long customer name takes a second line, so "Kalan" no longer leaves a window of 1280 pixels.
- `CommercialDocumentEditor`: pressing an issue of the VAT puts the focus on "KDV istisnası"; it did nothing with the
  combobox one types in.

## [2.32.1] - 2027-01-02

### Fixed

- `CommercialDocumentEditor`: pressing "Belgeye en az bir satır girin." did nothing. It opens the host's `addForm` at its
  first field, or adds a line where there is none; `onHeaderIssue` is no longer called for it.

## [2.32.0] - 2026-12-28

### Added

- `documents.setDocumentDiscount(id, { amount } | { rate } | null)`: the discount of a final, open order without an invoice
  changes, its totals and VAT with it; the answer's `before` undoes it. A cancelled, closed or invoiced order and a
  discount over its lines are refused with the reason in `details`. The document says `isDiscountChanged`.
- `commercialDocumentPaper(document)`, the `frozen` of an output: an order has a paper of its own for each discount.
- A line's `carriedDiscount: { amount, rate, from }`: how much of its `discountAmount` its source document gave on its whole.
- `dropsCarriedDiscount` on a draft leaves that discount out; no later part takes it instead.

### Changed

- The discount of a quote, a proforma or an order stands under the lines of what is made from it, as it does on the source:
  "İskonto (%10)", or "Tekliften gelen iskonto (%10)" beside one of the document's own. It was printed line by line. No total,
  VAT or e-invoice changes, and a document issued before is printed as it was.
- Schema step 11: columns only.
- The list ordered by an amount takes 3 to 4 ms longer with 60,000 documents (about 20 ms before): every row is asked
  whether its discount changed, in the table's last column. The other orders and filters take what they took.

## [2.31.1] - 2026-12-29

### Fixed

- The party's telephone is printed the way it is read out (`0532 700 10 01`), not the way it is stored (`+905327001001`); a
  number that is not a Turkish one is printed as it was typed.

## [2.31.0] - 2026-12-28

### Added

- `commercialDocumentPrintData(document, { company, about })`: the records the document is of (`{ label: "Plaka", value }`)
  are printed as a box each, one without a value is left out.
- `purpose` beside it: one line of what the document is for ("Ne için": "34 TIB 45 · IE000002"), not printed when it is not
  given.
- The party's telephone is printed when it has one.
- A sales invoice, quote, proforma and sales order print the company's bank accounts (`{{> payment}}`); a return, a
  purchase, a dispatch and a receipt do not. An engine that added them to its own template takes them out.
- `SalesInvoicePage` lists what the lines come to and the discount before the subtotal (`before_discount` of the open
  record).

### Changed

- The discount of the whole document (`documentDiscount`) is not spread over the lines, on paper and on the page: a line
  has its own amount, and the breakdown says "İskonto", or "İskonto (%10)" when it was given as a rate. Lines with
  discounts of their own beside it are "Satır iskontoları" there. The calculation, the e-invoice's file and the portal's
  sheet are as they were, and a printout that was kept is printed again as it was.
- "Vergi dairesi / no" and "Adres" are not printed empty on an invoice, a return, a dispatch or a receipt either.
- The peers `@handijitcom/app-kit` 8.31.1, `@handijitcom/doc-template` 1.9 and `@handijitcom/ui` 4.29.

## [2.30.0] - 2026-12-28

### Added

- `SalesInvoicePage` lists what the invoice is of: description, quantity with its unit, unit price and amount. The open
  record of `documentRecordService` carries them (`lines`), so an engine has nothing to add; `documentRecordLines` makes
  them of a document elsewhere. Prices and amounts are the printout's, VAT stands in the totals only.
- `setOutcome(id, "considering")` takes an accepted, rejected or lost decision back and the quote is open again. With a
  live order or invoice made of it the refusal is `OUTCOME_IN_USE`, whose `details` name that document. A quote a newer
  revision has replaced stays as it is.
- A draft's page says what the company's and the customer's cards are missing for the e-document before it is issued
  ("Faturayı kesmeden önce tamamlayın"); `check(id)` answers for a draft too. `SalesInvoicePage` `onOpenCompany` offers
  "Firma bilgilerini aç" beside it.
- `documentRecordService` `search(text)`: the ids of the documents the engine's own columns find (a plate), listed beside
  those the package's search finds; `list({ search, searchIds })` underneath.
- `SalesInvoicePage` `note(invoice)`: the program's own sentence on a draft, before "Faturayı kes".
- `invoiceColumns({ rows })` leaves "e-Belge no" out while no invoice on the screen has one.
- **ŞEMA ADIMI 10** (schema step 10): the index that let each decision be written once no longer holds accepted,
  rejected and lost, so a quote that was opened again can be decided again. One index is made anew; no record is touched.

### Changed

- The missing details of the company are one sentence instead of one each, and so are the customer's.
- The e-Belge part of an issued invoice's page is closed until an e-document is recorded.
- An invoice's "Kod" and "İskonto" columns are printed only when a line fills them, as an offer's.
- A return's draft is titled "İade taslağı" on its page and in the list.
- A return of an invoice that is given back whole is refused with "Bu faturanın iadesi zaten kesilmiş."
  (`NOTHING_TO_RETURN`; it was `NOTHING_REMAINING`).

## [2.29.0] - 2026-12-28

### Added

- `accept: ["over_quantity"]` of `finalize` and `convert`: more may be taken in than a purchase order has left. Without it
  the refusal is `MORE_THAN_ORDERED`, a question with `details.accept`; the order closes as delivered.
- `returnState` of a document and `return_state` of `documentRecordService`'s rows, so an invoice given back is listed as
  "İade edildi" without the program working it out.
- `CommercialDocumentEditor`: a visible "Sil" at the end of each line.

### Changed

- Invoices and offers are printed without a VAT column: VAT stands in the breakdown at the bottom only. A line's `unitPrice`,
  `discount` and `amount` in the print data are on the document's own price basis; they were always without VAT. Where
  prices include VAT the first row of the breakdown says "(KDV hariç)". The e-invoice's file and the portal's sheet
  are the same.
- `cancel` asks neither a reason nor a day: today by default, and `reason` is empty in its event. The refusal
  `CANCEL_REASON_REQUIRED` is gone.

### Fixed

- `CommercialDocumentEditor`: a quantity or price below zero, a discount outside 0–100 or a number too large emptied the
  whole window and lost the invoice; it is now refused in its cell.
- An invoice whose debt was taken back in the ledger was closed as paid; it stays final with no open amount.
- A unit's code without a name (`NIU`) was printed; its GİB name is, or nothing.

## [2.28.0] - 2026-12-28

### Added

- "KDV istisna kodu" of a sale without VAT, which a tax document cannot be issued without. `SalesInvoicePage` offers
  "Faturayı kes" itself once its port has `issue`, and asks for the code first, once, when a line has none; `exempt`
  writes codes on a draft's lines beforehand, also line by line. No code is suggested.
- `ExemptionDialog` and `ExemptionField`: the same question for several invoices issued together, and in a program's own
  form that invoices as it saves.
- `EXEMPTION_FIELD` (a card's field, there only at 0 %), `EXEMPTION_OPTIONS`, `isExemption` and `untaxedLines`.
- `finalize` and `createSalesInvoices`'s `issue` take `exemption`: the code goes on the lines without one in the same
  transaction, and `null` refuses by the field `exemption` (`EXEMPTION_MISSING`) while one is needed. Left out, nothing
  changes. `exempt` writes it on a draft; `untaxed(ids)` counts the lines of several invoices.
- `documentRecordService`: the open record has `untaxed`, its lines without VAT.

## [2.27.0] - 2026-12-27

### Added

- `progress` of a document and of a list's row: how far a final order's or dispatch's lines were carried on, added up
  (`DocumentProgress`: `quantity`, `delivered`, `invoiced`, `returned`, `undelivered`); null for any other document.
- `DocumentQuery`: `lacksEDocument` (final, not cancelled, no e-document's number) with `rejectedNeedsEDocument`;
  `outcome` with `asOf` (a quote's outcome, or `waiting` and `expired` without one); `validUntilFrom` and `validUntilTo`.
- `documentRecordService`: an engine's filter may be what it asks of the documents
  (`{ query: (value) => ({ lacksEDocument: value === true }) }`), so that only the page's rows are made. A filter that
  tests a row works as before.

### Fixed

- A list filtered by its state, or ordered by its state or party, no longer reads every matching document: the state is
  worked out in SQL and only the page's documents are read, their events, lines, taxes and open amounts together. With
  60,000 documents every filter and order of `list` answers within 300 ms, which a test now keeps.

## [2.26.1] - 2026-12-26

### Fixed

- `CommercialDocumentEditor`: "Taslağı kaydet" and the button that submits say they are at work until `onSaveDraft` or
  `onSubmit` answers its promise. A second press is not taken, the other button is greyed meanwhile, and the shortcuts
  and `ref.submit` go through the same lock; `submit` answers the promise for a page's own button. A handler that
  answers nothing works as before.
- "Yazdır" and "e-Fatura XML olarak kaydet" of `SalesInvoicePage` are at work until their answer.

### Changed

- The peer `@handijitcom/app-kit` is `^8.25.1`, whose actions wait for a promise.

## [2.26.0] - 2026-12-24

### Added

- `goodsPaper` and `goodsSums`: a delivery whose prices have their VAT in them as the document its VAT is worked out
  on, and what it comes to: the total, the VAT by rate and each line's own. The salon and the clinic engines each
  had the same two.

### Fixed

- The VAT at the end of a document: the rates and the button under them stand a full step apart.

## [2.25.0] - 2026-12-24

### Added

- `VatSection`: the VAT at the end of a document, for the lines together: one line, or one a rate when there are
  several, and one rate for the lines without a card. The exemption and the withholding wait until they are wanted
  and are for the lines ticked. On a supplier's paper the rate and the VAT are put as the supplier has them; over a
  lira off it asks, and the lines at another rate are chosen there. It stands alone too, for a screen with lines of
  its own.
- `vatCorrections` on a draft and a document (schema step 9): the supplier's VAT beside the one worked out. The
  lines, the breakdown, the totals, the account and the goods' cost follow it. It is dropped once the rate's lines
  come to another amount.
- The same choices without the screen: `cardlessVat`, `withCardlessRate`, `withExemption`, `withWithholding`,
  `withVatRate`, `withVatAmount`, `withSupplierVat`, `liveVatCorrections`, `vatChoiceOf`, `vatRatesOn`, `hasCard`,
  `isOrdinary`, `takesSupplierVat`.
- `CommercialDocumentEditor`: `defaultVatRate` and `rateOf`.

### Changed

- The editor's lines have no VAT column. A line's amount ("Tutar") is before VAT; the VAT is under the lines. A
  host keeps the whole draft `onChange` hands it, `vatCorrections` with the lines.
- `columnOf` is null for a field of the VAT; `useDocumentEditor` takes `defaultVatRate`.
- Needs ui 4.24.1 and app-kit 8.20.1.

### Removed

- `isAmountWithoutVat` and the texts `editor.vatRate` and `editor.amountWithoutVat`.

## [2.24.2] - 2026-12-24

### Changed

- A paper names no exemption's code: a line without VAT is "KDV %0" whatever its reason. The document, its
  e-document and the note for GİB's portal keep the code. The text `print.labels.exemption` is gone with it.

## [2.24.1] - 2026-12-24

### Fixed

- A line without VAT under GİB's code 351 ("İstisna Olmayan Diğer") is not printed or listed as an exemption:
  the row says "KDV %0", not "KDV %0 (istisna 351)". The saved document and its e-document keep the code.

## [2.24.0] - 2026-12-24

### Changed

- A printed offer (quote, proforma, order) leaves out the "Kod" and "İskonto" columns when no line fills them,
  and the "Vergi dairesi / no" and "Adres" boxes when the customer has none. An invoice and the other papers
  are unchanged. A program's own offer template may read `facts.hasCodes`, `hasDiscounts` and `hasTaxNumber`.

## [2.23.0] - 2026-12-24

### Added

- The VAT cells of the printed line table wear document-theme's `hd-vat`, so a quote can be printed without
  the column (doc-template 1.7's document choices). Nothing changes until a provider offers the choice; an
  invoice always shows it.

## [2.22.0] - 2026-12-23

### Changed

- A printed goods receipt ("Mal kabul fişi") names the "Tedarikçi" and the supplier's irsaliye number
  (`externalRef`), and no longer says it is no irsaliye: it is the business's own record.
- A printed dispatch leaves "Fiili sevk" and the "Teslim tarihi" column out when they are empty, and
  lists lines that differ in nothing it prints as one row. The document's own lines are as they were.

### Added

- The print data's `facts.externalRef`, `facts.isGoodsReceipt` and `facts.hasDeliveryDates`; the texts'
  `print.labels.supplier` and `supplierDispatchNumber`.

## [2.21.0] - 2026-12-23

### Fixed

- Printed documents: a line adds up where the document's prices include VAT. `lines[].unitPrice` is now
  without VAT, as `amount` is (2 × 2.909,09 TL = 5.818,18 TL, not 2 × 3.200,00 TL), worked out by the same
  code as GİB's file; at most four decimals. Saved numbers and totals are as they were.

### Changed

- `lines[].discount` of the print data is every discount of the line without VAT, its share of the
  document's discount included; the layouts print that amount under the rates.

## [2.20.0] - 2026-12-23

### Added

- `recordDeliveryDate(id, date)`: the day a final order's goods are now to be delivered, when the buyer or
  the supplier puts it off; `deliveryDate` reads it. The order itself stays as it was made final (schema
  step 8, a bond column).

## [2.19.0] - 2026-12-23

### Added

- `CommercialDocumentEditor`: `ref` with `submit()` and `isSubmitHidden`, for a page that has the submit
  button itself (`RecordPage`'s `nextStep`). The check, the way to the first issue and the shortcut stay.
- `CommercialDocumentEditor`: `isAmountWithoutVat` shows a line's amount before VAT, after its discounts,
  under "Tutar (KDV hariç)". Without it the column is as it was.

## [2.18.0] - 2026-12-23

### Added

- `recordDispatchNumber`, `dispatchNumberOf` and `DispatchNumberDialog`: the number of the e-İrsaliye or
  the printed sevk irsaliyesi a dispatch's goods left with; the printout names it.

### Changed

- A dispatch's printout is called "Sevk fişi" (a goods receipt's "Mal kabul fişi") and says that it is
  neither an e-İrsaliye nor the printed sevk irsaliyesi and does not replace them (VUK 230/5, VUK GT 509).
  The records' own names stay; a document kept as first printed keeps its printout.

## [2.17.3] - 2026-12-23

### Fixed

- `CommercialDocumentEditor`: a line's amount stays on one line ("362.112,00 TL" broke in two at
  1280x800); the amount and the unit price have room for ten digits.

## [2.17.2] - 2026-12-23

### Fixed

- The refusals about whose document it is say "cari", never "hesap" or "cari hesap": the latter is a word
  the design standard keeps out of the screens.

## [2.17.1] - 2026-12-23

### Fixed

- `documentFields` keeps every amount in the document's own currency (`currency` of
  `@handijitcom/engine-kit` 2.21): `@handijitcom/app-kit` 8.12 lists an invoice in dollars in "USD", where
  "TL" stood.

## [2.17.0] - 2026-12-23

### Added

- `readReceivedInvoice` lines have `specialVatBase`: what VAT is taken on when the file's is less than the
  line's amount (özel matrah: gold less its bullion). A purchase invoice drafted without it took VAT on
  the whole amount and owed the supplier too much.

## [2.16.1] - 2026-12-22

### Fixed

- `documents.list` by an origin, and `liveInvoices`, read every document: an origin now leads to
  its documents by the two origin indexes (367 ms to under 1 ms in a file of 100,000 documents,
  2,234 to under 1 in one of 500,000).
- A list of several types newest first sorted every document of them: the page is now read from
  each type's index (137 to 7 ms, and 814 to 15 ms). The order is as it was.

## [2.16.0] - 2026-12-22

Needs `@handijitcom/tr-codes` 1.5.0.

### Added

- `otherTaxes` on a document and on a list's row: each tax beside VAT by its name ("Konaklama
  vergisi", "ÖTV") and what it adds; a stopaj is below zero. A document record has `other_taxes`,
  `other_tax_total` and `other_tax_text`, the last two as fields for a list, a report or an export.
- `breakdownRows(document)`: a document's amounts as every list of them has them, signed, so the
  rows above a total add up to it. The print data has them as `breakdown`; `otherTaxesOf(taxes)`.
- The e-invoice file and the e-Arşiv portal sheet carry ÖTV and any other tax GİB has a code of
  (the accommodation tax, 0059, on a SATIS invoice). Before, they refused such an invoice.
- `readReceivedInvoice` reads a line's ÖTV, other taxes and VAT withholding as a draft takes them,
  and the invoice's `totals.otherTaxes` and `totals.withholding`.

### Changed

- `documentTotals` takes the draft before its calculation: `documentTotals(draft, calculation, texts)`.
- The layouts `invoice` and `offer` print the discount with a minus, and what is withheld after the
  grand total, down to the amount to pay. The lira value of a foreign document is a note beside the
  totals.
- A tax is named by its GİB code: a corporate stopaj is no longer called an income tax one.

### Fixed

- The invoice's page left out ÖTV, other taxes and stopaj, so its rows did not add up to its total.
- The printed totals and the editor's did not add up where something was withheld, nor where prices
  include VAT: the lines' total had the VAT in it, which its row added again.
- `readReceivedInvoice` counted every tax of the file as VAT.

## [2.15.0] - 2026-12-22

### Added

- The documents have a full-text index (schema step 7, which indexes those already written).
  Triggers keep it, so every write reaches it. `documentSearchFilter(db, query, alias?)` gives the
  search as a condition for a host's own statement.
- A document is found by the number of its e-document, and a 16-character number by its running
  number alone: `123` finds `SFT2026000000123`.

### Changed

- A search of `documents.list` that finds few documents no longer reads every document.

## [2.14.0] - 2026-12-22

### Added

- `finalize(id, version, { postsDebt: false })`, and the same option of the sales invoices' `issue`:
  the host posts this one document's debt itself (the lines of a payment plan, each on its own
  day); the document then has no movement of its own. Left out, nothing changes.

## [2.13.1] - 2026-12-22

### Changed

- `@handijitcom/app-kit` 8 is accepted beside 7: nothing this package uses changed in it.

## [2.13.0] - 2026-12-22

### Changed

- A document is found by the other side's own number (`externalRef`: the supplier's invoice or
  dispatch number) as by its own; schema step 6 fills it in for the documents already written.

## [2.12.0] - 2026-12-22

### Changed

- `CommercialDocumentEditor` with `onSaveDraft`: what is missing (the list and the cells' errors) is
  said once issuing is tried, not on a draft just opened. Without `onSaveDraft` nothing changes.

## [2.11.1] - 2026-12-22

### Fixed

- No button of the package sends the form it stands in by itself: each says its type, and lint
  (`handijit/button-has-type`, `@handijitcom/config` 1.6) refuses one that does not.

## [2.11.0] - 2026-12-22

### Added

- `CommercialDocumentEditor`: `onSaveDraft` keeps a draft with its issues (⌘S) and submitting becomes
  its own step (⌘↵) in the words of `submitLabel`; `addForm` is the host's form that adds a line.
- `useEDocument` is exported: the e-document card, dialogs and actions for a program's own invoice
  page.

## [2.10.0] - 2026-12-22

### Added

- `recordFormNumber(id, number)` on the service: the number of the printed form a final document was
  written on, read back as `formNumber`.

### Fixed

- `CommercialDocumentEditor` shows a line's unit by its name (adet, kg) and takes the name or
  GİB's code; it showed the code (`C62`).

### Changed

- Schema version 5: the form number's column and an index over the documents' date, for a list of every type newest first.

## [2.9.0] - 2026-12-22

### Added

- `SalesInvoicePage`'s `nextStep`: the program's own next step (a draft: "Faturayı kes"), and its
  `actions` may say `isWrite`.

### Fixed

- While the program is read-only, the invoice page's "Tahsil et", "İade et" and "e-Belge bilgisi"
  and that form's save are greyed and say why. Printing and GİB's file stay open.

### Changed

- Peer: `@handijitcom/app-kit` `^7.3.0`.

## [2.8.0] - 2026-12-22

### Added

- `readReceivedInvoice(xml)`: a received e-Fatura or e-Arşiv invoice's UBL-TR file as the supplier, the
  number, the day and the lines (codes, barcode, quantity, price, discount, VAT rate) a purchase
  invoice is drafted from. Types `ReceivedInvoice`, `ReceivedInvoiceLine`; refusal
  `RECEIVED_INVOICE_FILE`.

## [2.7.0] - 2026-12-22

### Added

- `movePartyAccount(fromId, toId, reason?)` on the service: the documents of an account that
  domain-party merges into another move with it (`onAccountMerge`). Type `MovePartyAccount`.

## [2.6.0] - 2026-12-22

### Added

- `priceBasis` on a line: a JSON object the program keeps with the price (a rate and its hour, grams,
  labour); carried to the documents made from the line. Type `PriceBasis`, text
  `validation.priceBasis`.
- Schema step 4 (`COMMERCIAL_DOCUMENT_SCHEMA_VERSION` 4): the nullable column `price_basis_json`.

## [2.5.0] - 2026-12-22

### Added

- `documentRecordService` and `seriesRecordService` (`/sqlite`), `documentFields` and `seriesFields`:
  the documents and the number series as `@handijitcom/engine-kit`'s `RecordService`. A save writes
  only the fields it gives; the list is searched, filtered, ordered and paged. Texts `fields`,
  `errors.RECORD_NOT_CREATED`, `errors.SERIES_TYPE_FIXED`.
- `SalesInvoicePage`, `invoiceColumns` and `invoiceBadge` (`/react`): an invoice's page (source,
  unpaid amount, the program's collection and return dialogs, GİB's file, the e-Arşiv portal's form,
  the recorded e-document, what is missing; `eInvoice={false}`) and its list's columns and state. Texts
  `invoiceStatuses`, `invoicePage`, `eDocumentCard`, `portalDialog`, `eDocumentDialog`.
- `list` takes `sort` and `origins`.
- `createSalesInvoices`: `related(id)`, and the option `customer` for a program whose customer has
  another name ("Hasta").

### Changed

- Peer ranges: `@handijitcom/app-kit` `^7.0.0`, `@handijitcom/ui` `^4.14.0`; `/react` uses
  `react-bootstrap-icons`.
- The sales invoices' sentences write "Ayarlar › Firma".
- `list` reads only the page asked when neither a state nor an order by state or party is asked.

## [2.4.0] - 2026-12-22

### Added

- `commercialDocumentLiveData(document, { texts? })`: what is born after a document is final (the
  cancellation's stamp, the recorded e-document's number and ETTN), for the `live` of
  `@handijitcom/doc-template` 1.5's `createOutputs`, which keeps a final document as first printed.
  Type `CommercialDocumentLiveData`.

## [2.3.0] - 2026-12-22

### Added

- Special VAT base (özel matrah, KDV Kanunu madde 23) on `@handijitcom/domain-tax` 1.2: a line's
  `specialVatBase`, kept by schema step 3 (one nullable column, `special_vat_base`), carried by
  conversions and shared by partial returns. `outsideVatBase` on the breakdown's row; `lineVatBase`.
  The e-invoice file writes it as `OZELMATRAH` with its base and code, the portal's form names the
  base and puts the code in the note, the printed invoice names both.
- `eInvoiceXml` and `eArchivePortalSheet` take documents whose prices include VAT: the line's base
  and VAT as calculated, the discounts and the unit price without VAT.
- `createSalesInvoices(documents, options)` (`/sqlite`): a program's invoice series, issuing by its
  customer, returns, e-invoice check, file, portal form, recorded e-document, `returnState` and
  `liveInvoices`; `eInvoice: false` for a program that only prints. Texts `series`,
  `errors.NOT_SALES_INVOICE`, `errors.E_INVOICE_OFF`.
- A return may be numbered from the series of the document it gives back (`finalize`'s `seriesId`),
  so a sales return takes the next number of `EFT` or `SFT`.
- `finalize` takes `scenario`; `convert` takes `lines` (`{ line, quantity }`) for a part of the source.
- `commercialDocumentTemplates(texts, { beforeFooter })`: a piece of template above the invoice's
  footer.
- `SALES_INVOICE_TYPES`, for `unpostedTypes: [...SALES_INVOICE_TYPES, "proforma"]`.

### Changed

- `@handijitcom/domain-tax` peer range is `^1.2.0`.
- The issue `PRICES_INCLUDE_VAT`, which nothing raises any more, and its sentence are gone.

### Fixed

- A line with VAT and a code of another invoice type (a special base code without its base, a
  registered export code) was written as a plain sale (`SATIS`); it is an issue of the line now
  (`SPECIAL_BASE_REQUIRED`, `EXEMPTION_NOT_SUPPORTED`).

## [2.2.0] - 2026-12-20

### Added

- `eArchivePortalSheet(document, options)`: a final sales invoice or return as GİB's e-Arşiv
  portal form (the portal takes no file), part by part in the order of GİB's guide to its invoice
  screen, each value as it is typed there: the invoice's fields, the buyer's, each line's, the
  totals to compare and the note with the exemption and withholding codes. Its issues are the
  file's without the company's and the address's district and province; a buyer registered as an
  e-Fatura user is `PORTAL_EINVOICE_BUYER`. Types `EArchivePortalSheet`, `EArchivePortalField`,
  `EArchivePortalLine`, `EArchivePortalOptions`; texts `eArchivePortal` and
  `eInvoice.PORTAL_EINVOICE_BUYER`.

## [2.1.0] - 2026-12-20

### Added

- `eInvoiceXml(document, options)`: a final sales invoice or sales return as GİB's UBL-TR 1.2
  invoice, an unsigned XML file for the user's own integrator. An e-Fatura (`TEMELFATURA`, or
  `TICARIFATURA` when the document's scenario says so) to a buyer registered in GİB's e-Fatura
  users list, an e-Arşiv invoice (`EARSIVFATURA`) to anyone else; `SATIS`, `TEVKIFAT`, `ISTISNA`
  and `IADE` invoices; the document's number, its id as the ETTN, the same bytes for the same
  document. Checked in the tests against GİB's schema and schematron, vendored with their sources.
- `eInvoiceIssues(document, options)`: what stops a document from being written, as Turkish
  sentences with the field to correct; `texts.eInvoice`, the refusal `E_INVOICE_INVALID`.
- The service's `recordEDocument(id, { number, uuid })`: the e-Fatura or e-Arşiv invoice issued
  for a final sales invoice or return, recorded to match the two; `eDocumentNumber` and
  `eDocumentUuid` on the document and its list row; the refusal `E_DOCUMENT_NOT_ALLOWED`.
- Schema step 2: the bond columns `edocument_number` and `edocument_uuid` of
  `commercialdocument_document` (`COMMERCIAL_DOCUMENT_SCHEMA_VERSION` 2).
- The invoice layout says first that the printout is not an e-Fatura or e-Arşiv invoice and does
  not replace one, and names the recorded e-document (`print.labels.eDocument`, `notEDocument`,
  `eDocumentNumber`, `eDocumentUuid`; print data `facts.eDocumentNumber`, `facts.eDocumentUuid`).

### Changed

- Tested with `@handijitcom/tr-codes` 1.1 and `@handijitcom/domain-tax` 1.1; the pure entry's
  gzip budget follows the e-invoice code.

## [2.0.0] - 2026-12-19

### Removed

- The integrator numbering, which existed only for the e-document add-on (D43: no add-ons):
  `Numbering`, `Series.numbering` and `SeriesInput.numbering`, the service's `assignNumber`, the
  `commercialdocument.numbered` event, the event kind `number_assigned` and
  `DocumentEventRecord.number`, the refusals `NUMBER_INVALID`, `NUMBER_ALREADY_ASSIGNED` and
  `NOT_INTEGRATOR_SERIES` and the `numbering` validation text. Every series numbers its documents
  at finalize; a final document always has its number.
- In the one schema step (no installed database exists): `commercialdocument_series.numbering`,
  `commercialdocument_event.number` and its unique index, and `number_assigned` from the event
  kinds' CHECK.

## [1.4.3] - 2026-12-19

### Changed

- Works with `@handijitcom/app-kit` 7 (peer `|| ^7.0.0`): the license-key model (D43) changes only
  a program's start, frame and settings, nothing this package uses.

## [1.4.2] - 2026-12-18

### Changed

- Works with `@handijitcom/app-kit` 6 (peer `|| ^6.0.0`): Back is now the shell's (owner, 18 Dec 2026, S1).

## [1.4.1] - 2026-12-16

### Changed

- Accepts `@handijitcom/app-kit` 5 (peer `^1.0.0 || ^2.0.0 || ^3.0.0 || ^4.0.0 || ^5.0.0`): 5 changes only the program frame
  (D41: Eklentiler in the menu, the sign-in gate), nothing this package uses.

## [1.4.0] - 2026-12-15

### Added

- `unpostedTypes` option of `createCommercialDocumentService`: the types whose final documents
  post nothing to the ledger although the type posts (ORTAK §17, D40: a work order's lines are
  the customer's debt and its invoice is a document of that work, never the debt again). Such a
  document has no movement and no open amount; cancelling it reverses nothing.

## [1.3.1] - 2026-12-15

### Changed

- Accepts `@handijitcom/app-kit` 4 (peer `^1.0.0 || ^2.0.0 || ^3.0.0 || ^4.0.0`): 4.0 removed only the feature
  switches and the menu limit, which this package never used.

## [1.3.0] - 2026-12-15

### Changed

- Accepts `@handijitcom/app-kit` 3 (peer `^1.0.0 || ^2.0.0 || ^3.0.0`); tests run
  against it. The smoke test installs the peers at the lockfile's versions
  (`@handijitcom/config`'s `handijit-smoke-install`).

## [1.2.0] - 2026-12-15

### Changed

- Accepts the new majors; tests and the smoke test run against ui 4 and app-kit 2. Peers:
  `@handijitcom/ui` `^3.20.0 || ^4.0.0` and `@handijitcom/app-kit` `^1.0.0 || ^2.0.0`.

## [1.1.0] - 2026-12-13

### Added

- `list({ accountIds })`: the documents of several accounts at once; none or an empty list is
  every account. `accountId` (one account) works as before; given both, both apply.

## [1.0.0] - 2026-12-12

First release under the `@handijitcom` scope: previously `@handijit/domain-commercial-document`
0.5.2, unpublished. With the archive's names mapped to the new ones, the archive build and this
one answer 38,805 random calls of the pure entry and 150 random SQLite scenarios (1,226 service
calls: drafts, partial dispatches, invoices, collections, returns, cancellations, quotes with
options, decisions and revisions) alike, money totals to the kuruş, apart from the fixes below and
`@handijitcom/domain-tax` 1.0's own decisions (`EXEMPTION_WITH_VAT`; a date that is no calendar
day is a `TypeError` of the calculation). [The README's migration
table](./README.md#migrating-from-handijitdomain-commercial-document) lists every rename.

### Changed

- **Renamed** to `@handijitcom/domain-commercial-document`; the entries import each other by the
  new name.
- **English names** (ORTAK §2): tables `commercialdocument_*` (module `commercialdocument`),
  `account_id` and `movement_id` referring to domain-party's `party_account` and
  `party_movement`, JSON columns with `_json`, record types and event names
  `commercialdocument.*`, `cari*` fields `account*`. Turkish texts stay.
- **One schema step** (`COMMERCIAL_DOCUMENT_SCHEMA_VERSION` 1): 0.5.2's two steps folded into one;
  `COMMERCIAL_DOCUMENT_MODULE` declares it after `party`.
- **Refusals** follow ORTAK §10: `CommercialDocumentError` (data's `ServiceError`) with code
  `INVALID`, `NOT_FOUND`, `CONFLICT`, `WRONG_STATUS`, `BLOCKED` or `LIMIT_REACHED` and the
  former code in `details.reason`. It moved to the pure entry so a screen can check it.
- **Printed layouts** are `@handijitcom/doc-template` templates (`commercialDocumentTemplates`) in
  `@handijitcom/document-theme`'s classes (letterhead, field boxes, table, totals, signatures,
  footer), their headings from the texts; the `./print` entry and its own layouts are gone.
- **The React entry** is built on app-kit's `DocumentEditor` and ui's components; the package's
  own grid, number cell, buttons and their stylesheet are gone.
- Common code is not copied: `fillText` and `mergeTexts` from app-kit, `daysBetween` from
  `@handijitcom/date`, Turkish lower case from `@handijitcom/tr`, a driver card sorted by
  `sortKeyTr` (`name_sort`).
- Peers: `@handijitcom/data` ^2.1, `date` ^1, `decimal` ^1, `domain-tax` ^1, `domain-party` ^1
  (types only), `doc-template` ^1 and `document-theme` ^1.2 (types only), `tr` ^1.1, `tr-codes`
  ^1, `app-kit` ^1, `ui` ^3.20.

### Removed

- A line's measures (`measure`, `measure_json`) and section heading (`section`), and an order's
  production stage (`setStage`, `stage`, `list({ stage })`, the `stage` event): the service
  engine's Ek A (measure-schema quote line, manufacturing order) and the package's plan row.
- `program-tools`' contract step and the e2e tests.

### Fixed

- **The optimistic lock covers a draft's lines:** a change of the lines alone left the document's
  `version` as it was, so a second editor holding the old version wrote over it. The lines' writes
  now move the version (`lines_version`).
- **A cancellation or rejection on a day that is no calendar day** (`2026-02-30`) was written to
  a document without a ledger posting; it is refused (`INVALID_INPUT`) before anything is
  written.
- **An option line's tax issue** named the document's line in `line` but the option part's line
  in `field` (`lines[1]` for line 2); both name the document's line.
- **An ÖTV rate above 100 %**, which domain-tax allows, broke the line's `CHECK` constraint; it is
  stored.
