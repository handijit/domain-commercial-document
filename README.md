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
dispatches; **16-character number series** are bound to a node (local, or the e-document add-on's
number); a draft is made **final in one transaction** that posts to `@handijitcom/domain-party`'s
ledger and hands the stock lines to the engine's hook; a final document is cancelled by reversal.
Printed layouts are `@handijitcom/doc-template` templates in `@handijitcom/document-theme`'s look.

- No runtime dependency of its own: every import is a `@handijitcom` peer.
- Three entries: pure (`.`, 16.0 kB gzip), SQLite (`/sqlite`, 35.0 kB) and React (`/react`,
  4.0 kB); ESM and CommonJS with types for both.
- 118 tests, 100 % statements, branches, functions and lines.
- Node 24+, Electron's main and utility processes, any evergreen browser for the pure and React
  entries.

## Table of contents

- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start](#quick-start)
- [When to use it](#when-to-use-it)
- [Concepts](#concepts)
- [API reference](#api-reference)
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
| `@handijitcom/domain-commercial-document/react`  | the above, `react` 19, `@handijitcom/ui` 3.20+, `react-bootstrap-icons`                                                  |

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
`@handijitcom/domain-treasury`. It embeds no e-Fatura or e-Arşiv integration (ORTAK §13): an
integrator series leaves the number to the e-document add-on, which writes it with
`assignNumber`.

## Concepts

- **Class B rows** (ORTAK §2): a draft and its lines change freely under the optimistic lock; a
  change of the lines alone moves the document's `version` too. Once final, a document never
  changes: what follows (its breakdown, links, cancellation, a closing, the integrator's number, a
  decision, a sending) is added to ledgers (`commercialdocument_tax`, `_link`, `_event`).
- **Money** is `Kurus` (ORTAK §4); quantities `Qty4`, prices `Price4`, rates `Pct2`, a foreign
  document's rate `Rate6`. A document's lira totals are kept at its fixed rate.
- **The chain:** a line made from a final line (`sourceLineId`) takes what is left of it (an
  order's undelivered quantity, a dispatch's uninvoiced, an invoice's unreturned) and its share of
  the source's amount discounts, the kuruş remainder on the part that takes the rest.
- **Quotes:** up to four options priced on their own beside the shared lines, a discussed option
  (`markDiscussed`), a decision (accepted, rejected, considering, lost) with its reason
  (`setOutcome`), revisions (`revise`, `compareRevisions`), lines outside the price.
- **Events** (`onEvent`, inside the write's transaction; a throw undoes it):
  `commercialdocument.finalized`, `.cancelled`, `.closed`, `.reopened`, `.rejected`,
  `.undelivered`, `.numbered`, `.decided`, with the stock lines to move or reverse.
- **Record types** (`COMMERCIAL_DOCUMENT_RECORD_TYPES`): `commercialdocument.document`,
  `commercialdocument.line`, `commercialdocument.series`.

## API reference

### Pure entry (`@handijitcom/domain-commercial-document`)

| Export                                                                                                                 | What it does                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `calculateCommercialDocument(input)`                                                                                   | The totals, lira totals, breakdown and each option's totals, from domain-tax's `calculateDocument`.                                                                                          |
| `validateDocument(input, type, { texts?, calculation? })`                                                              | What stops a draft from being final, as Turkish sentences; the check `finalize` runs.                                                                                                        |
| `effectiveOption`, `storedRate`                                                                                        | The option a quote is priced with; the rate a final document stores.                                                                                                                         |
| `BUILT_IN_DOCUMENT_TYPES`, `defineDocumentType`, `createTypeRegistry`                                                  | The built-in types and a sector package's own.                                                                                                                                               |
| `formatDocumentNumber`, `parseDocumentNumber`, `isDocumentNumber`, `isSeriesPrefix`, `MAX_RUNNING_NUMBER`              | GİB's 16-character number.                                                                                                                                                                   |
| `progressFieldsOf`, `limitFieldOf`, `remainingOf`, `carriedShares`, `stockLinesOf`, `resolveState`, `compareRevisions` | The chain's rules and a document's state.                                                                                                                                                    |
| `commercialDocumentPrintData`, `commercialDocumentTemplates`, `layoutOf`, `COMMERCIAL_DOCUMENT_TEMPLATE_KEYS`          | A document as a template's data, and the `invoice`, `offer`, `dispatch` and `receipt` templates to install in the program's doc-template store. Only the program's company is printed (D30). |
| `CommercialDocumentError`, `isCommercialDocumentError`, `commercialDocumentError`, `COMMERCIAL_DOCUMENT_REFUSAL_CODES` | The refusals (see [Refusals](#refusals)).                                                                                                                                                    |
| `COMMERCIAL_DOCUMENT_TEXTS`, `mergeCommercialDocumentTexts`                                                            | Every Turkish sentence; a program's words over them.                                                                                                                                         |
| `COMMERCIAL_DOCUMENT_RECORD_TYPES`                                                                                     | The polymorphic record types.                                                                                                                                                                |

### Service (`@handijitcom/domain-commercial-document/sqlite`)

`createCommercialDocumentService(data, options)` answers `CommercialDocumentService`. Options:
`ledger` (domain-party's `LedgerService`, or a function giving it), `partyOf(accountId)`, `items`
(item sources by `<package>.<entity>`), `types`, `unpostedTypes` (types whose final documents post nothing, for an engine whose
debt comes from its own records: ORTAK §17, a work order's invoice), `requiresApproval(document)`,
`texts`, `onEvent`.

| Group    | Operations                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drafts   | `createDraft`, `updateDraft`, `removeDraft`, `restoreDraft`, `calculate`, `validate`, `setHold`, `returnToPreparer`, `markDiscussed`                                      |
| Approval | `requestApproval`, `approve`, `rejectApproval`                                                                                                                            |
| Final    | `finalize`, `cancel`, `reject`, `close`, `reopen`, `setOutcome`, `assignNumber`, `addReference`, `recordSent`, `recordFollowUp`, `recordUndelivered`, `excludeFromExport` |
| Chain    | `convert`, `revise`, `compareRevisions`, `remaining`, `links`, `uninvoicedDispatches`, `undelivered`, `rebuildProgress`                                                   |
| Reads    | `get`, `list`, `events`, `types`                                                                                                                                          |
| Cards    | `series` (`create`, `update`, `remove`, `get`, `list`, `takeOver`, `peekNext`), `vehicles`, `drivers`                                                                     |

The schema: `migrateCommercialDocumentSchema(db, { transaction? })` after `migratePartySchema`,
one step (`COMMERCIAL_DOCUMENT_SCHEMA_VERSION` 1), `COMMERCIAL_DOCUMENT_MODULE` for an engine's
chain, `COMMERCIAL_DOCUMENT_TABLES`, `COMMERCIAL_DOCUMENT_SCHEMA_SQL`.

### Screens (`@handijitcom/domain-commercial-document/react`)

`CommercialDocumentEditor` is app-kit's `DocumentEditor` over a draft the host holds: the lines
as a keyboard-filled sheet, the live totals and breakdown, the issues as buttons that take the
user to their cell or to the host's header (`onHeaderIssue`), and ⌘S to submit. Also
`useDocumentEditor`, `IssueList`, `documentTotals`, `columnOf`, `EDITOR_COLUMNS`,
`CommercialDocumentTextsProvider` and `useCommercialDocumentTexts`. Import
`@handijitcom/domain-commercial-document/styles.css` after app-kit's.

## Tables

| Table                                                     | Class        | What it holds                                 |
| --------------------------------------------------------- | ------------ | --------------------------------------------- |
| `commercialdocument_series`                               | main         | A number series bound to a node.              |
| `commercialdocument_document`                             | document (B) | A document; final once `finalized_at` is set. |
| `commercialdocument_line`                                 | document (B) | Its lines with their calculated amounts.      |
| `commercialdocument_tax`                                  | ledger       | A final document's breakdown.                 |
| `commercialdocument_link`                                 | ledger       | Conversions, returns, revisions, references.  |
| `commercialdocument_event`                                | ledger       | What happened to a document afterwards.       |
| `commercialdocument_vehicle`, `commercialdocument_driver` | main         | A dispatch's vehicle and driver cards.        |
| `commercialdocument_line_progress`                        | derived      | Delivered, invoiced and returned quantities.  |
| `commercialdocument_schema`                               | auxiliary    | The module's schema version.                  |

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

| 0.5.2                                                                                                                                | 1.0.0                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `belge_*` tables, module `belge`                                                                                                     | `commercialdocument_*`, module `commercialdocument`, one schema step                                                                    |
| `cari_account_id`, `cari_movement_id` (to `cari_account`, `cari_movement`)                                                           | `account_id`, `movement_id` (to `party_account`, `party_movement`)                                                                      |
| JSON columns `shipment`, `other_taxes`, `serial_numbers`, `internet_sale`, `fix_issues`, `options`                                   | the same with `_json`                                                                                                                   |
| `cariAccountId`, `cariMovementId`; type `cari`, `cariKind`, `needsCari`; series `ebelgeType`                                         | `accountId`, `movementId`; `account`, `movementKind`, `needsAccount`; `eDocumentType`                                                   |
| `createBelgeService`, `BelgeHizmeti`, option `cari`                                                                                  | `createCommercialDocumentService`, `CommercialDocumentService`, option `ledger`                                                         |
| `BelgeError` (codes such as `SERIES_FULL`)                                                                                           | `CommercialDocumentError` (ORTAK §10 code, `details.reason` `SERIES_FULL`)                                                              |
| `BELGE_TEXTS`, `mergeBelgeTexts`, `fillText`                                                                                         | `COMMERCIAL_DOCUMENT_TEXTS`, `mergeCommercialDocumentTexts`; `fillText` is app-kit's                                                    |
| `calculateBelge`, `BelgeCalculation`, `BelgeDocument`, `BelgeIssue`                                                                  | `calculateCommercialDocument`, `DocumentCalculation`, `CommercialDocument`, `DocumentIssue`                                             |
| issue `CARI_REQUIRED`; errors `CARI_SERVICE_MISSING`, `CARI_ACCOUNT_NOT_FOUND`                                                       | `ACCOUNT_REQUIRED`; `LEDGER_MISSING`, `ACCOUNT_NOT_FOUND`                                                                               |
| events `belge.kesinlesti`, `.iptal`, `.kapandi`, `.yeniden_acildi`, `.reddedildi`, `.teslim_edilmedi`, `.numaralandi`, `.sonuclandi` | `commercialdocument.finalized`, `.cancelled`, `.closed`, `.reopened`, `.rejected`, `.undelivered`, `.numbered`, `.decided`              |
| record types `belge.document`, `belge.line`, `belge.series`                                                                          | `commercialdocument.document`, `.line`, `.series`                                                                                       |
| `./print` entry: `renderBelge`, `BELGE_TEMPLATES`, `belgePrintData`                                                                  | pure entry: `commercialDocumentTemplates` (doc-template `TemplateDefinition`s), `commercialDocumentPrintData`; render with doc-template |
| `BelgeEditor`, `LineGrid`, `NumberCell`, `TaxBreakdown`, `useBelgeEditor`, `focusCell`                                               | `CommercialDocumentEditor` on app-kit's `DocumentEditor`, `useDocumentEditor`, `documentTotals`                                         |
| line `measure`, line `section`; `setStage`, `stage`, `list({ stage })`                                                               | removed (service engine Ek A)                                                                                                           |

## Bundle size

| File               | Gzip     | Budget   |
| ------------------ | -------- | -------- |
| `build/index.mjs`  | 16.01 kB | 17.70 kB |
| `build/sqlite.mjs` | 35.03 kB | 38.60 kB |
| `build/react.mjs`  | 3.95 kB  | 4.40 kB  |
| `build/styles.css` | 0.28 kB  | 0.40 kB  |

## Contributing

```sh
npm install
npm run verify
```

`verify` runs lint, the architecture check, the type check, the tests with 100 % coverage, the
build, the build check, the size budgets, publint, attw and the smoke test of the packed tarball.

## License

MIT
