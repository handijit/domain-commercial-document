import { describe, expect, test } from "vitest";

import type { DocumentQuery, DocumentSummary } from "../../lib/index";
import { documentRecordService } from "../../lib/sqlite";
import type { RecordFilterValue } from "../../lib/sqlite/record-list";
import { multiply } from "../support/many-documents";
import { fillRandomly } from "../support/random-documents";
import { setup } from "../support/world";

// A business of many years: every filter and every order of its list answers at once. What is
// measured is the processor time of the statement's own thread, the best of a few, so that a busy
// machine does not count: the time on the wall is several times as long while other suites run.

const DOCUMENTS = 60_000;
const LIMIT_MS = 300;
const PAGE = 50;

const world = setup();
fillRandomly(world, 7, 600);
multiply(world, DOCUMENTS);
const { service } = world;

const best = (run: () => unknown): number => {
  const times = Array.from({ length: 5 }, () => {
    const from = process.threadCpuUsage();
    run();
    const { user, system } = process.threadCpuUsage(from);
    return (user + system) / 1000;
  });
  return Math.min(...times);
};

const measured = (name: string, run: () => unknown): void => {
  const ms = best(run);
  if (process.env["VOLUME_LOG"] !== undefined)
    process.stdout.write(`${ms.toFixed(0).padStart(6)} ms  ${name}\n`);
  expect(ms, name).toBeLessThanOrEqual(LIMIT_MS);
};

const FILTERS: Readonly<Record<string, DocumentQuery>> = {
  none: {},
  draft: { status: ["draft"] },
  needs_fix: { status: ["needs_fix"] },
  pending_approval: { status: ["pending_approval"] },
  approved: { status: ["approved"] },
  final: { status: ["final"] },
  closed: { status: ["closed"] },
  cancelled: { status: ["cancelled"] },
  rejected: { status: ["rejected"] },
  "every state": { status: ["draft", "final", "closed", "cancelled"] },
  "one type": { types: ["sales_invoice"] },
  "orders, open": { types: ["sales_order"], status: ["final"] },
  "one account": { accountId: world.ali },
  "one account, open": { accountId: world.ali, status: ["final"] },
  days: { dateFrom: "2025-01-01", dateTo: "2025-12-31" },
  search: { search: "çınar" },
  "search, closed": { search: "çınar", status: ["closed"] },
  direction: { direction: "purchase" },
  held: { holdReason: "payment_pending" },
  "no e-document": { lacksEDocument: true },
  "no e-document, rejected left out": {
    lacksEDocument: true,
    rejectedNeedsEDocument: false,
  },
  "e-document or none needed": { lacksEDocument: false },
  "quotes waiting": { outcome: ["waiting"], asOf: "2026-01-01" },
  "quotes expired or accepted": {
    types: ["quote"],
    outcome: ["expired", "accepted"],
    asOf: "2026-12-10",
  },
  "valid until": { validUntilFrom: "2026-12-01", validUntilTo: "2026-12-31" },
};

const SORTS = [
  "number",
  "type",
  "date",
  "dueDate",
  "party",
  "status",
  "currency",
  "subtotal",
  "vatTotal",
  "withholdingTotal",
  "payable",
  "eDocumentNumber",
  "finalizedAt",
  "createdAt",
  "updatedAt",
] as const;

describe("a list of 60,000 documents", { timeout: 60_000 }, () => {
  test("holds them", () => {
    expect(service.list({ limit: 1 }).total).toBeGreaterThan(DOCUMENTS * 0.9);
  });

  test.each(Object.entries(FILTERS))("filter: %s", (name, query) => {
    measured(name, () => service.list({ ...query, limit: PAGE }));
  });

  test.each(SORTS)("order: %s", (by) => {
    for (const direction of ["asc", "desc"] as const)
      measured(`${by} ${direction}`, () =>
        service.list({ sort: { by, direction }, limit: PAGE })
      );
  });

  test("the last page, and a filter with an order", () => {
    measured("last page", () =>
      service.list({ limit: PAGE, offset: DOCUMENTS - 2 * PAGE })
    );
    measured("closed by party", () =>
      service.list({
        status: ["closed"],
        sort: { by: "party", direction: "asc" },
        limit: PAGE,
      })
    );
  });

  test("an engine's filter asked of the documents makes the page's rows only", () => {
    let made = 0;
    const record = documentRecordService(service, {
      types: ["sales_invoice", "sales_return"],
      row: (document: DocumentSummary) => {
        made += 1;
        return { lacks: document.eDocumentNumber === null };
      },
      filters: {
        "no-e-document": {
          query: (value: RecordFilterValue) => ({
            lacksEDocument: value === true,
          }),
        },
      },
    });
    const list = () =>
      record.list({
        search: "",
        filters: { "no-e-document": true },
        sort: { field: "date", direction: "desc" },
        offset: 0,
        limit: PAGE,
      });
    expect(list().rows.length).toBe(PAGE);
    expect(made).toBe(PAGE);
    measured("an engine's filter", list);
  });
});
