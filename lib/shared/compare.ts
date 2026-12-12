import { toLowerTr } from "@handijitcom/tr";
import type { Kurus } from "@handijitcom/decimal";

import type {
  DocumentLine,
  RevisionComparison,
  RevisionLineChange,
} from "../types/model";

type ComparedLine = Pick<
  DocumentLine,
  "item" | "description" | "quantity" | "unitPrice" | "lineTotal"
> & { readonly option?: string | null };

/**
 * The key a line is matched by across revisions: its item, else its folded description; a
 * quote option's line within its option.
 */
const lineKey = (line: ComparedLine): string =>
  `${line.option === null || line.option === undefined ? "" : `${line.option}|`}${
    line.item === null
      ? `text:${toLowerTr(line.description.trim())}`
      : `${line.item.type}:${line.item.id}`
  }`;

/**
 * How one revision of a quote differs from another (sürüm karşılaştırma): lines added, removed
 * or changed in quantity, price or amount, matched by item (or description; repeats in order),
 * and the grand totals.
 */
const compareRevisions = (
  before: {
    readonly lines: readonly ComparedLine[];
    readonly grandTotal: Kurus;
  },
  after: { readonly lines: readonly ComparedLine[]; readonly grandTotal: Kurus }
): RevisionComparison => {
  const pending = new Map<string, ComparedLine[]>();
  for (const line of before.lines) {
    const key = lineKey(line);
    pending.set(key, [...(pending.get(key) ?? []), line]);
  }
  const shape = (line: ComparedLine) => ({
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    lineTotal: line.lineTotal,
  });
  const changes: RevisionLineChange[] = [];
  for (const line of after.lines) {
    const key = lineKey(line);
    const queue = pending.get(key) ?? [];
    const old = queue.shift();
    if (old === undefined) {
      changes.push({
        key,
        description: line.description,
        change: "added",
        before: null,
        after: shape(line),
      });
      continue;
    }
    if (
      old.quantity !== line.quantity ||
      old.unitPrice !== line.unitPrice ||
      old.lineTotal !== line.lineTotal
    )
      changes.push({
        key,
        description: line.description,
        change: "changed",
        before: shape(old),
        after: shape(line),
      });
  }
  for (const [key, rest] of pending)
    for (const line of rest)
      changes.push({
        key,
        description: line.description,
        change: "removed",
        before: shape(line),
        after: null,
      });
  return {
    lines: changes,
    grandTotalBefore: before.grandTotal,
    grandTotalAfter: after.grandTotal,
    grandTotalDifference: (after.grandTotal - before.grandTotal) as Kurus,
  };
};

export { compareRevisions };
export type { ComparedLine };
