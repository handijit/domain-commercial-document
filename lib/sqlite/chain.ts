import type { Kurus, Qty4 } from "@handijitcom/decimal";
import {
  compareRevisions as compareLines,
  progressFieldsOf,
  remainingOf,
} from "@handijitcom/domain-commercial-document";
import type {
  DocumentTypeDefinition,
  CommercialDocument,
  DocumentLink,
  DocumentRole,
  LineInput,
  LineProgress,
  RemainingLine,
  RevisionComparison,
  UninvoicedDispatch,
} from "@handijitcom/domain-commercial-document";
import { daysBetween } from "@handijitcom/date";

import type { Context } from "./context";
import { carriedLines } from "./carry";
import { createDraft, draftInputOf, withoutId } from "./drafts";
import {
  getDocument,
  isCancelled,
  isRejected,
  LIVE_FINAL,
  progressOf,
  readDocument,
  undeliveredOf,
} from "./read";
import type { DocumentRow, LineRow, LinkRow } from "./rows";
import { toLink, toOptions } from "./rows";

// The chain's derived side (data contract §1, §11.6): a source line's delivered, invoiced and
// returned quantities in `commercialdocument_line_progress`, rebuilt from the final, live lines that come
// from it; and what is made from the chain (a conversion, a revision, the uninvoiced dispatches).

type ChildRow = { id: string; quantity: number; type: string };

/** The role of a document type, `receipt` for a type no longer registered. */
const roleOf = (ctx: Context, type: string): DocumentRole =>
  ctx.types.get(type)?.role ?? "receipt";

/** A line with its document's type, or undefined. */
const lineWithType = (
  ctx: Context,
  lineId: string
): (LineRow & { doc_type: string }) | undefined =>
  ctx.get<LineRow & { doc_type: string }>(
    `SELECT l.*, d.type AS doc_type FROM commercialdocument_line l JOIN commercialdocument_document d ON d.id = l.document_id
      WHERE l.id = ?`,
    lineId
  );

/** What the final, live lines from a source line add up to (an order's through its dispatches). */
const computeProgress = (
  ctx: Context,
  lineId: string,
  depth = 0
): { delivered: number; invoiced: number; returned: number } => {
  const source = lineWithType(ctx, lineId) as LineRow & { doc_type: string };
  const sourceRole = roleOf(ctx, source.doc_type);
  const totals = { delivered: 0, invoiced: 0, returned: 0 };
  const children = ctx.all<ChildRow>(
    `SELECT l.id, l.quantity, d.type FROM commercialdocument_line l JOIN commercialdocument_document d ON d.id = l.document_id
      WHERE l.source_line_id = ? AND l.deleted_at IS NULL AND ${LIVE_FINAL}`,
    lineId
  );
  for (const child of children) {
    const childRole = roleOf(ctx, child.type);
    // What the receiver did not take of a dispatch line is not delivered.
    const quantity =
      childRole === "dispatch"
        ? child.quantity - undeliveredOf(ctx, child.id)
        : child.quantity;
    for (const field of progressFieldsOf(childRole, sourceRole))
      totals[field] += quantity;
    // An order line is invoiced through its dispatches' invoices too.
    if (sourceRole === "order" && childRole === "dispatch" && depth < 4)
      totals.invoiced += computeProgress(ctx, child.id, depth + 1).invoiced;
  }
  return totals;
};

/** Writes the progress of the given lines and of the lines they come from. */
const refreshProgress = (ctx: Context, lineIds: Iterable<string>): void => {
  const pending = new Set<string>();
  const visit = (id: string, depth: number): void => {
    if (pending.has(id) || depth > 4) return;
    pending.add(id);
    const parent = ctx.get<{ source_line_id: string | null }>(
      "SELECT source_line_id FROM commercialdocument_line WHERE id = ?",
      id
    )?.source_line_id;
    if (parent !== null && parent !== undefined) visit(parent, depth + 1);
  };
  for (const id of lineIds) visit(id, 0);
  for (const id of pending) {
    const { delivered, invoiced, returned } = computeProgress(ctx, id);
    ctx.run(
      `INSERT INTO commercialdocument_line_progress (line_id, delivered_quantity, invoiced_quantity, returned_quantity)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (line_id) DO UPDATE SET delivered_quantity = excluded.delivered_quantity,
         invoiced_quantity = excluded.invoiced_quantity, returned_quantity = excluded.returned_quantity`,
      id,
      delivered,
      invoiced,
      returned
    );
  }
};

/**
 * Rebuilds `commercialdocument_line_progress` from the final lines (data contract §11.6: after a sync package
 * is applied, or to check). Answers how many source lines were read and how many differed.
 */
const rebuildProgress = (ctx: Context): { checked: number; fixed: number } =>
  ctx.data.transaction(() => {
    const before = new Map(
      ctx
        .all<{
          line_id: string;
          delivered_quantity: number;
          invoiced_quantity: number;
          returned_quantity: number;
        }>("SELECT * FROM commercialdocument_line_progress")
        .map((row) => [
          row.line_id,
          `${String(row.delivered_quantity)}/${String(row.invoiced_quantity)}/${String(row.returned_quantity)}`,
        ])
    );
    const sources = ctx
      .all<{ id: string }>(
        "SELECT DISTINCT source_line_id AS id FROM commercialdocument_line WHERE source_line_id IS NOT NULL AND deleted_at IS NULL"
      )
      .map((row) => row.id);
    ctx.run("DELETE FROM commercialdocument_line_progress");
    let fixed = 0;
    for (const id of sources) {
      const { delivered, invoiced, returned } = computeProgress(ctx, id);
      const now = `${String(delivered)}/${String(invoiced)}/${String(returned)}`;
      if ((before.get(id) ?? "0/0/0") !== now) fixed += 1;
      before.delete(id);
      ctx.run(
        "INSERT INTO commercialdocument_line_progress (line_id, delivered_quantity, invoiced_quantity, returned_quantity) VALUES (?, ?, ?, ?)",
        id,
        delivered,
        invoiced,
        returned
      );
    }
    for (const value of before.values()) if (value !== "0/0/0") fixed += 1;
    return { checked: sources.length, fixed };
  });

/** A final, live document's row, refused otherwise. */
const finalRow = (ctx: Context, id: string): DocumentRow => {
  const row = ctx.documentRow(id);
  if (row.status !== "final") ctx.fail("NOT_FINAL");
  if (isCancelled(ctx, id)) ctx.fail("ALREADY_CANCELLED");
  if (isRejected(ctx, id)) ctx.fail("ALREADY_REJECTED");
  return row;
};

/**
 * Refuses a final document that may no longer be a source: one closed by hand (an order's rest
 * will not be delivered, a dispatch will not be invoiced) and a quote no longer current
 * (superseded by a revision, or rejected). A document closed by its chain (delivered,
 * invoiced, paid) still is one: what is left of it limits the target.
 */
const checkOpenSource = (ctx: Context, row: DocumentRow): void => {
  const current = readDocument(ctx, row, { withLines: false });
  const name = current.number as string;
  if (current.outcome === "superseded" || current.outcome === "rejected")
    ctx.fail("QUOTE_NOT_CURRENT", {
      document: name,
      outcome: ctx.texts.outcomes[current.outcome],
    });
  if (current.closedBy === "manual")
    ctx.fail("SOURCE_CLOSED", { document: name });
};

/** A final, live document that may still be a source, refused otherwise. */
const sourceRow = (ctx: Context, id: string): DocumentRow => {
  const row = finalRow(ctx, id);
  checkOpenSource(ctx, row);
  return row;
};

/**
 * The lines of a final document with what is left of each for a target type (`teslim edilen`,
 * `faturalanan`, `kalan`): an order's undelivered, a dispatch's uninvoiced, an invoice's
 * unreturned quantity.
 */
const remainingLines = (
  ctx: Context,
  documentId: string,
  targetType: string
): RemainingLine[] => {
  const row = finalRow(ctx, documentId);
  const targetRole = ctx.type(targetType).role;
  const sourceRole = roleOf(ctx, row.type);
  return ctx.linesOf(documentId).map((line) => {
    const progress: LineProgress = progressOf(ctx, line);
    return {
      ...progress,
      documentId,
      position: line.position,
      description: line.description,
      remaining: remainingOf(progress, targetRole, sourceRole),
    };
  });
};

/**
 * The serial numbers a conversion carries of a source line: those no final, live line from it
 * took yet, when they are exactly the carried quantity; otherwise none (the user picks them).
 */
const carriedSerials = (
  ctx: Context,
  line: LineRow,
  quantity: number
): string[] => {
  const own = JSON.parse(line.serial_numbers_json) as string[];
  if (own.length === 0) return [];
  const taken = new Set(
    ctx
      .all<{ serial_numbers_json: string }>(
        `SELECT l.serial_numbers_json FROM commercialdocument_line l JOIN commercialdocument_document d ON d.id = l.document_id
          WHERE l.source_line_id = ? AND l.deleted_at IS NULL AND ${LIVE_FINAL}`,
        line.id
      )
      .flatMap((row) => JSON.parse(row.serial_numbers_json) as string[])
  );
  const left = own.filter((serial) => !taken.has(serial));
  return left.length * 10_000 === quantity ? left : [];
};

/** The yes to `MORE_THAN_ORDERED`. */
const OVER_QUANTITY = "over_quantity";

/** Options of `convert`: the new draft's day and anything else its header should differ in. */
type ConvertOptions = {
  readonly date: string;
  readonly seriesId?: string | null;
  readonly dueDate?: string | null;
  readonly note?: string | null;
  /**
   * How much of which source lines to carry (a partial return); a line left out, or with 0, is
   * not carried. Left out: every line with what is left of it.
   */
  readonly lines?: readonly {
    readonly line: string;
    readonly quantity: Qty4;
  }[];
  /** `over_quantity`: more was brought than was ordered, and the user said so (as `finalize`'s). */
  readonly accept?: readonly string[];
};

/**
 * Refuses a source line carried on past what is left of it. A supplier may bring more than was
 * ordered: there the refusal is a question (`details.accept`), and its yes lets it in.
 */
const checkRemaining = (
  ctx: Context,
  [source, target]: readonly [DocumentTypeDefinition, DocumentTypeDefinition],
  accept: readonly string[],
  asked: {
    readonly line: number;
    readonly quantity: number;
    readonly left: number | null;
  }
): void => {
  const { left, line, quantity } = asked;
  if (left === null || quantity <= left) return;
  const isIncoming =
    source.direction === "purchase" &&
    source.role === "order" &&
    target.role !== "return";
  if (isIncoming && accept.includes(OVER_QUANTITY)) return;
  const remaining = String(left / 10_000).replace(".", ",");
  if (isIncoming)
    ctx.fail(
      "MORE_THAN_ORDERED",
      {
        line,
        remaining,
        quantity: String(quantity / 10_000).replace(".", ","),
      },
      [],
      { accept: OVER_QUANTITY }
    );
  ctx.fail("QUANTITY_EXCEEDS_REMAINING", { line, remaining });
};

/**
 * A draft of the target type from final documents (`donustur`): each source line with what is
 * left of it for the target (a partial shipment carries the rest on), linked through
 * `sourceLineId`, with its share of the source line's amount discounts and special base. The
 * sources share their account, and their currency and VAT basis are the draft's (`normalizeDraft`); the header is the
 * first's, without a document discount of its own.
 */
const convert = (
  ctx: Context,
  sourceIds: readonly string[],
  targetType: string,
  options: ConvertOptions
): CommercialDocument =>
  ctx.data.transaction(() => {
    const target = ctx.type(targetType);
    if (sourceIds.length === 0) ctx.fail("NOTHING_REMAINING");
    const rows = [...new Set(sourceIds)].map((id) => sourceRow(ctx, id));
    const first = rows[0] as DocumentRow;
    for (const row of rows) {
      const source = ctx.type(row.type);
      if (!source.convertsTo.includes(target.id))
        ctx.fail("CONVERSION_NOT_ALLOWED", {
          source: source.label,
          target: target.label,
        });
      if (row.account_id !== first.account_id) ctx.fail("SOURCE_MIXED");
    }
    const asked =
      options.lines === undefined
        ? null
        : new Map(options.lines.map((each) => [each.line, each.quantity]));
    const lines = rows.flatMap((row) => {
      const sourceRole = roleOf(ctx, row.type);
      const input = draftInputOf(row, ctx.linesOf(row.id));
      // A quote with options goes on with its accepted (else selected) option's lines.
      const option = chosenOption(ctx, row);
      return ctx.linesOf(row.id).flatMap((line, index) => {
        if (line.inclusion === "excluded") return [];
        if (line.option_key !== null && line.option_key !== option) return [];
        const left = remainingOf(
          progressOf(ctx, line),
          target.role,
          sourceRole
        );
        const rest = left ?? line.quantity;
        const quantity = asked === null ? rest : (asked.get(line.id) ?? 0);
        asked?.delete(line.id);
        if (quantity <= 0) return [];
        checkRemaining(
          ctx,
          [ctx.type(row.type), target],
          options.accept ?? [],
          { line: line.position, quantity, left }
        );
        const copy = withoutId(input.lines[index] as LineInput);
        return [
          {
            ...copy,
            option: null,
            quantity: quantity as Qty4,
            sourceLineId: line.id,
            // `draftInputOf` writes both out; the chain's shares replace them below.
            discountAmount: copy.discountAmount as Kurus,
            specialVatBase: copy.specialVatBase as Kurus | null,
            carriedDiscount: null,
            serialNumbers: carriedSerials(ctx, line, quantity),
          },
        ];
      });
    });
    if (asked !== null && asked.size > 0) ctx.fail("LINE_NOT_FOUND");
    if (lines.length === 0)
      // Given back whole, unless the caller asked for no quantity of what is left.
      ctx.fail(
        target.role === "return" && asked === null
          ? "NOTHING_TO_RETURN"
          : "NOTHING_REMAINING"
      );
    const header = draftInputOf(first, []);
    return createDraft(ctx, {
      ...header,
      type: target.id,
      date: options.date,
      dueDate: options.dueDate ?? null,
      seriesId: options.seriesId ?? null,
      // An outside identity names its own document only.
      externalRef: null,
      note: options.note ?? header.note ?? null,
      // The sources' document discounts carry on in their lines' shares (`carriedLines`).
      documentDiscount: null,
      dropsCarriedDiscount: false,
      // A supplier's VAT is its own paper's.
      vatCorrections: [],
      invoiceKind:
        target.invoiceKind ??
        (target.role === "invoice" ? (header.invoiceKind ?? null) : null),
      validUntil: null,
      // A quote's options and its printed look are its own.
      options: null,
      selectedOption: null,
      templateId: null,
      lines: carriedLines(
        ctx,
        target.role,
        lines,
        {
          date: options.date,
          currency: first.currency,
          pricesIncludeVat: first.prices_include_vat === 1,
        },
        { fill: true }
      ),
    });
  });

/**
 * The option a quote with options goes on with: the accepted one, else the selected one;
 * refused when it has options and neither. Null for a document without options.
 */
const chosenOption = (ctx: Context, row: DocumentRow): string | null => {
  const options = toOptions(row);
  if (options.length === 0) return null;
  const accepted =
    ctx.get<{ option_key: string | null }>(
      "SELECT option_key FROM commercialdocument_event WHERE document_id = ? AND kind = 'accepted'",
      row.id
    )?.option_key ?? null;
  // Both were checked to be the quote's options when written.
  return accepted ?? row.selected_option ?? ctx.fail("OPTION_REQUIRED");
};

/**
 * A new revision of a final quote as a draft (teklif sürümü): its lines and header copied,
 * `revisionNo` one more, the same number once final. The quote must still be open.
 */
const revise = (ctx: Context, id: string): CommercialDocument =>
  ctx.data.transaction(() => {
    const row = finalRow(ctx, id);
    const type = ctx.type(row.type);
    if (!type.revisable) ctx.fail("NOT_REVISABLE");
    const current = readDocument(ctx, row, { withLines: false });
    if (current.status !== "final") ctx.fail("REVISION_CLOSED");
    const open = ctx.get<{ id: string }>(
      "SELECT id FROM commercialdocument_document WHERE revision_of = ? AND deleted_at IS NULL AND status <> 'final'",
      id
    );
    if (open !== undefined) ctx.fail("REVISION_EXISTS");
    const input = draftInputOf(row, ctx.linesOf(id));
    return createDraft(
      ctx,
      { ...input, externalRef: null, lines: input.lines.map(withoutId) },
      {
        seriesId: row.series_id,
        revisionNo: row.revision_no + 1,
        revisionOf: id,
      }
    );
  });

/** How two revisions of a quote differ. */
const compareRevisions = (
  ctx: Context,
  beforeId: string,
  afterId: string
): RevisionComparison => {
  const before = getDocument(ctx, beforeId) ?? ctx.fail("NOT_FOUND");
  const after = getDocument(ctx, afterId) ?? ctx.fail("NOT_FOUND");
  return compareLines(
    { lines: before.lines, grandTotal: before.totals.grandTotal },
    { lines: after.lines, grandTotal: after.totals.grandTotal }
  );
};

/** The links of a document, both ways. */
const linksOf = (ctx: Context, id: string): DocumentLink[] =>
  ctx
    .all<LinkRow>(
      "SELECT id, source_id, target_id, kind, created_at FROM commercialdocument_link WHERE source_id = ? OR target_id = ? ORDER BY created_at, id",
      id,
      id
    )
    .map(toLink);

/** What `uninvoicedDispatches` takes. */
type UninvoicedQuery = {
  /** The day the open days are counted to (the company's today). */
  readonly asOf: string;
  readonly direction?: "sales" | "purchase";
  readonly accountId?: string;
};

/**
 * The final, live dispatches with lines not yet invoiced (faturalanmamış irsaliyeler, flow F.4),
 * oldest first, with each one's open days to `asOf`. A dispatch closed by hand is left out.
 */
const uninvoicedDispatches = (
  ctx: Context,
  query: UninvoicedQuery
): UninvoicedDispatch[] => {
  const dispatchTypes = ctx.types
    .list()
    .filter((type) => type.role === "dispatch")
    .filter(
      (type) =>
        query.direction === undefined || type.direction === query.direction
    )
    .map((type) => type.id);
  const rows = ctx.all<DocumentRow>(
    `SELECT d.* FROM commercialdocument_document d
      WHERE d.type IN (${dispatchTypes.map(() => "?").join(", ")}) AND ${LIVE_FINAL}
      ORDER BY d.date, d.number`,
    ...dispatchTypes
  );
  return rows.flatMap((row) => {
    if (query.accountId !== undefined && row.account_id !== query.accountId)
      return [];
    const document = readDocument(ctx, row, { withLines: false });
    if (document.status !== "final") return [];
    const lines = ctx.linesOf(row.id).flatMap((line) => {
      const progress = progressOf(ctx, line);
      const remaining =
        line.quantity - progress.invoiced - (progress.undelivered ?? 0);
      return remaining > 0
        ? [
            {
              lineId: line.id,
              description: line.description,
              quantity: line.quantity as Qty4,
              invoiced: progress.invoiced,
              remaining: remaining as Qty4,
            },
          ]
        : [];
    });
    return [
      {
        documentId: row.id,
        type: row.type,
        number: document.number,
        date: row.date,
        accountId: row.account_id,
        partyName: row.party_name,
        daysOpen: daysBetween(row.date, query.asOf),
        lines,
      },
    ];
  });
};

export {
  checkOpenSource,
  checkRemaining,
  compareRevisions,
  convert,
  finalRow,
  linksOf,
  rebuildProgress,
  refreshProgress,
  remainingLines,
  revise,
  roleOf,
  uninvoicedDispatches,
};
export type { ConvertOptions, UninvoicedQuery };
