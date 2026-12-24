import type { Pct2, Qty4 } from "@handijitcom/decimal";
import {
  calculateCommercialDocument,
  cardlessVat,
  validateDocument,
} from "@handijitcom/domain-commercial-document";
import type {
  DocumentCalculation,
  DocumentIssue,
  DocumentTypeDefinition,
  DraftInput,
  LineInput,
} from "@handijitcom/domain-commercial-document";
import { useCallback, useMemo, useState } from "react";

import { useCommercialDocumentTexts } from "./texts-context";

/** The grid's editable columns, in order. */
const EDITOR_COLUMNS = [
  "description",
  "quantity",
  "unitCode",
  "unitPrice",
  "discount",
] as const;

/** An editable column of the grid. */
type EditorColumn = (typeof EDITOR_COLUMNS)[number];

/** A line's fields that are chosen for the lines together, in the section under them. */
const VAT_FIELDS: ReadonlySet<string> = new Set([
  "vatRate",
  "exemptionCode",
  "withholding",
]);

/**
 * The column an issue's field is typed in (`quantity`, or domain-tax's `lines[0].unitPrice`);
 * null for a field of the VAT at the end, the description's for any other.
 */
const columnOf = (path: string): EditorColumn | null => {
  const field = path.slice(path.lastIndexOf(".") + 1);
  if (field === "discountRates" || field === "discountAmount")
    return "discount";
  if (VAT_FIELDS.has(field) || /\.withholding\./.test(path)) return null;
  return (EDITOR_COLUMNS as readonly string[]).includes(field)
    ? (field as EditorColumn)
    : "description";
};

/** What `useDocumentEditor` takes: the draft as the host holds it. */
type DocumentEditorOptions = {
  readonly value: DraftInput;
  readonly onChange: (next: DraftInput) => void;
  /** The document's type (its needs and whether it is a tax document); null when unknown. */
  readonly type: DocumentTypeDefinition | null;
  /** The VAT rate of the first line without a card. */
  readonly defaultVatRate: Pct2;
};

/** A line as the grid holds it: its stable key, its place and what was typed. */
type EditorRow = {
  readonly key: string;
  readonly index: number;
  readonly line: LineInput;
};

/** The editor's state: the live calculation and issues, and the line operations. */
type DocumentEditorState = {
  /** `@handijitcom/domain-tax`'s one calculation of the draft, worked out on every change. */
  readonly calculation: DocumentCalculation;
  /** What stops the draft from being final, as `finalize` would say it. */
  readonly issues: readonly DocumentIssue[];
  /** The lines with keys they keep while lines are added and removed around them. */
  readonly rows: readonly EditorRow[];
  /** Changes several lines at once (a paste into the grid). */
  readonly setLines: (
    patches: readonly { index: number; patch: Partial<LineInput> }[]
  ) => void;
  /** Adds an empty line at the end. */
  readonly addLine: () => void;
  readonly removeLine: (index: number) => void;
};

/** A line the user starts typing in. */
const EMPTY_LINE: LineInput = { description: "", quantity: 10_000 as Qty4 };

/**
 * The document editor's state over a draft the host holds: every change recalculates the
 * draft with `calculateCommercialDocument` and checks it with `validateDocument` (the same
 * check `finalize` runs), synchronously, so the totals and the issues never lag the grid.
 */
const useDocumentEditor = ({
  value,
  onChange,
  type,
  defaultVatRate,
}: DocumentEditorOptions): DocumentEditorState => {
  const texts = useCommercialDocumentTexts();
  const calculation = useMemo(
    () => calculateCommercialDocument(value),
    [value]
  );
  const issues = useMemo(
    () => validateDocument(value, type, { texts, calculation }),
    [value, type, texts, calculation]
  );
  // A line keeps its id as its key; a line without one a number no other line has. Lines the
  // host added or removed are matched at the end.
  const [state, setState] = useState(() => ({
    next: value.lines.length,
    keys: value.lines.map((_, index) => `new-${String(index)}`),
  }));
  let { keys } = state;
  if (keys.length !== value.lines.length) {
    const grown =
      keys.length < value.lines.length
        ? {
            next: state.next + value.lines.length - keys.length,
            keys: [
              ...keys,
              ...value.lines
                .slice(keys.length)
                .map((_, at) => `new-${String(state.next + at)}`),
            ],
          }
        : { next: state.next, keys: keys.slice(0, value.lines.length) };
    keys = grown.keys;
    setState(grown);
  }
  const rows = useMemo(
    () =>
      value.lines.map((line, index) => ({
        key: line.id ?? (keys[index] as string),
        index,
        line,
      })),
    [value.lines, keys]
  );
  const setLines = useCallback(
    (patches: readonly { index: number; patch: Partial<LineInput> }[]) => {
      const lines = [...value.lines];
      for (const { index, patch } of patches)
        lines[index] = { ...(lines[index] as LineInput), ...patch };
      onChange({ ...value, lines });
    },
    [value, onChange]
  );
  const addLine = useCallback(() => {
    setState((current) => ({
      next: current.next + 1,
      keys: [...current.keys, `new-${String(current.next)}`],
    }));
    const line = { ...EMPTY_LINE, ...cardlessVat(value.lines, defaultVatRate) };
    onChange({ ...value, lines: [...value.lines, line] });
  }, [value, onChange, defaultVatRate]);
  const removeLine = useCallback(
    (index: number) => {
      setState((current) => ({
        next: current.next,
        keys: current.keys.filter((_, at) => at !== index),
      }));
      onChange({
        ...value,
        lines: value.lines.filter((_, at) => at !== index),
      });
    },
    [value, onChange]
  );
  return { calculation, issues, rows, setLines, addLine, removeLine };
};

export { columnOf, EDITOR_COLUMNS, useDocumentEditor };
export type {
  DocumentEditorOptions,
  DocumentEditorState,
  EditorColumn,
  EditorRow,
};
