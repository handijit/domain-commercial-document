import {
  formatMoney,
  formatPct,
  formatPrice,
  formatQuantity,
  parsePct,
  parsePrice,
  parseQuantity,
} from "@handijitcom/app-kit";
import { DocumentEditor } from "@handijitcom/app-kit/react";
import type {
  DocumentAction,
  DocumentTotal,
  GridChange,
  GridColumn,
} from "@handijitcom/app-kit/react";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import type { Kurus, Pct2, Price4, Qty4 } from "@handijitcom/decimal";
import type {
  CommercialDocumentTexts,
  DocumentCalculation,
  DocumentIssue,
  DocumentTypeDefinition,
  DraftInput,
  LineInput,
} from "@handijitcom/domain-commercial-document";
import { useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { IssueList } from "./issue-list";
import { useCommercialDocumentTexts } from "./texts-context";
import {
  columnOf,
  EDITOR_COLUMNS,
  useDocumentEditor,
} from "./use-document-editor";
import type { EditorColumn, EditorRow } from "./use-document-editor";

/**
 * The totals of a calculation as the document editor lists them: the lines' total, the
 * discount, each row of `@handijitcom/domain-tax`'s breakdown, the grand total, what is payable
 * after withholding and stopaj, and a foreign document's lira payable.
 */
const documentTotals = (
  calculation: DocumentCalculation,
  currency: string,
  texts: CommercialDocumentTexts
): DocumentTotal[] => {
  const t = texts.editor;
  const { totals, baseTotals, result } = calculation;
  const money = (amount: Kurus): string => formatMoney(amount, currency);
  return [
    { label: t.lineTotal, value: money(totals.lineTotal) },
    ...(totals.discountTotal > 0
      ? [{ label: t.discountTotal, value: money(totals.discountTotal) }]
      : []),
    ...result.taxes.map((tax) => ({
      label: `${texts.print.taxes[tax.type]}${tax.rate === null ? "" : ` ${formatPct(tax.rate)}`}${
        tax.numerator === null
          ? ""
          : ` (${String(tax.numerator)}/${String(tax.denominator)})`
      }`,
      value: money(tax.amount),
    })),
    {
      label: t.grandTotal,
      value: money(totals.grandTotal),
      isGrand: totals.payable === totals.grandTotal,
    },
    ...(totals.payable === totals.grandTotal
      ? []
      : [{ label: t.payable, value: money(totals.payable), isGrand: true }]),
    ...(currency !== BASE_CURRENCY && baseTotals !== null
      ? [{ label: t.payableBase, value: formatMoney(baseTotals.payable) }]
      : []),
  ];
};

/** Props of `CommercialDocumentEditor`. */
type CommercialDocumentEditorProps = {
  /** The draft as the host holds it. */
  readonly value: DraftInput;
  readonly onChange: (next: DraftInput) => void;
  readonly type: DocumentTypeDefinition | null;
  /** The heading; default the type's name. */
  readonly title?: ReactNode;
  /** The host's header form (the party, the dates, the series), above the lines. */
  readonly header?: ReactNode;
  /**
   * Takes the user to a header field (`date`, `accountId`, `party.name`…) for an issue of the
   * header: the host's form owns those fields.
   */
  readonly onHeaderIssue?: (issue: DocumentIssue) => void;
  /** Called with the draft when it has no issue (⌘S); otherwise its first issue is shown. */
  readonly onSubmit?: (value: DraftInput) => void;
  /** What submitting does ("Faturayı kes"); default "Kaydet". */
  readonly submitLabel?: string;
  /**
   * Keeps the draft as it stands, its issues too (⌘S); submitting is then its own step (⌘↵), and
   * what is missing is said once it is tried.
   */
  readonly onSaveDraft?: (value: DraftInput) => void;
  /** The host's form that adds a line (a card's picker), in place of "Satır ekle". */
  readonly addForm?: ReactNode;
  /** A final document: its lines read only. */
  readonly isFinal?: boolean;
  /** The service's refusal of the last save (`CommercialDocumentError`'s message). */
  readonly problem?: string | null;
};

/**
 * The document editor of `@handijitcom/domain-commercial-document` on app-kit's
 * `DocumentEditor`: the lines as a keyboard-filled sheet, the live totals and breakdown, and the
 * issues, over a draft the host holds and saves (`createDraft`, `updateDraft`). Submitting a
 * draft with issues takes the user to the first one.
 */
const CommercialDocumentEditor = ({
  value,
  onChange,
  type,
  title,
  header,
  onHeaderIssue,
  onSubmit,
  submitLabel,
  onSaveDraft,
  addForm,
  isFinal = false,
  problem = null,
}: CommercialDocumentEditorProps): ReactElement => {
  const texts = useCommercialDocumentTexts();
  const t = texts.editor;
  const editor = useDocumentEditor({ value, onChange, type });
  const root = useRef<HTMLDivElement>(null);
  // A draft that may be kept unfinished is no mistake until its issuing is tried.
  const [isTried, setIsTried] = useState(false);
  const isChecked = onSaveDraft === undefined || isTried;
  const currency = value.currency ?? BASE_CURRENCY;
  const select = (issue: DocumentIssue): void => {
    if (issue.line === null) {
      onHeaderIssue?.(issue);
      return;
    }
    const column = EDITOR_COLUMNS.indexOf(columnOf(issue.field));
    const cell = root.current?.querySelector<HTMLElement>(
      `[data-cell="${String(issue.line)}:${String(column)}"]`
    );
    cell?.click();
    cell?.focus();
  };
  // A unit is read and typed by its name (adet, kg); GİB's code is what the draft keeps.
  const unitName = (code: string | null): string =>
    code === null ? "" : (texts.print.units[code] ?? code);
  const unitCodeOf = (text: string): string | null => {
    const typed = text.trim();
    const name = typed.toLocaleLowerCase("tr");
    return typed === ""
      ? null
      : (Object.keys(texts.print.units).find(
          (code) => texts.print.units[code]?.toLocaleLowerCase("tr") === name
        ) ?? typed.toUpperCase());
  };
  const number = (
    key: EditorColumn,
    label: string,
    read: (line: LineInput) => number | null,
    format: (value: number | null) => string,
    parse: (text: string) => number | null,
    write: (line: LineInput, value: number | null) => Partial<LineInput>,
    empty: number | null
  ): GridColumn<EditorRow> => ({
    key,
    label,
    width: "minmax(90px, 1fr)",
    align: "end",
    render: (row) => format(read(row.line)),
    edit: {
      text: (row) => format(read(row.line)),
      parse: (text, row) => {
        const parsed = text.trim() === "" ? empty : parse(text);
        return parsed === null && text.trim() !== ""
          ? { error: t.notNumber }
          : { value: write(row.line, parsed) };
      },
    },
  });
  const columns: GridColumn<EditorRow>[] = [
    {
      key: "description",
      label: t.description,
      width: "minmax(200px, 3fr)",
      render: (row) => row.line.description ?? "",
      edit: {
        text: (row) => row.line.description ?? "",
        parse: (text) => ({ value: { description: text } }),
      },
    },
    number(
      "quantity",
      t.quantity,
      (line) => line.quantity,
      (quantity) => formatQuantity(quantity as Qty4, 4),
      parseQuantity,
      // An empty cell is 0 here: the value is never null.
      (_line, quantity) => ({ quantity: quantity as Qty4 }),
      0
    ),
    {
      key: "unitCode",
      label: t.unit,
      width: "80px",
      render: (row) => unitName(row.line.unitCode ?? null),
      edit: {
        text: (row) => unitName(row.line.unitCode ?? null),
        parse: (text) => ({ value: { unitCode: unitCodeOf(text) } }),
      },
    },
    number(
      "unitPrice",
      t.unitPrice,
      (line) => line.unitPrice ?? 0,
      (price) => formatPrice(price as Price4),
      parsePrice,
      (_line, price) => ({ unitPrice: price as Price4 }),
      0
    ),
    number(
      "discount",
      t.discount,
      (line) => line.discountRates?.[0] ?? null,
      (rate) => (rate === null ? "" : formatPct(rate as Pct2)),
      parsePct,
      // The grid edits the first rate; the line's other rates stay.
      (line, rate) => {
        const rest = (line.discountRates ?? []).slice(1);
        return {
          discountRates: rate === null ? rest : [rate as Pct2, ...rest],
        };
      },
      null
    ),
    number(
      "vatRate",
      t.vatRate,
      (line) => line.vatRate ?? 0,
      (rate) => formatPct(rate as Pct2),
      parsePct,
      (_line, rate) => ({ vatRate: rate as Pct2 }),
      0
    ),
    {
      key: "amount",
      label: t.amount,
      width: "minmax(110px, 1fr)",
      align: "end",
      render: (row) =>
        formatMoney(
          editor.calculation.result.lines[row.index]?.total as Kurus,
          currency
        ),
    },
  ];
  const keyOf = (index: number): string =>
    (editor.rows[index] as EditorRow).key;
  const lineErrors: Record<string, string> = {};
  for (const issue of isChecked ? editor.issues : [])
    if (issue.line !== null && editor.rows[issue.line] !== undefined) {
      const id = `${keyOf(issue.line)}:${columnOf(issue.field)}`;
      lineErrors[id] ??= issue.message;
    }
  const actions: DocumentAction[] = [
    ...(onSaveDraft === undefined
      ? []
      : [
          {
            id: "commercialdocument.save-draft",
            label: t.saveDraft,
            shortcut: "Mod+S",
            run: () => {
              onSaveDraft(value);
            },
          },
        ]),
    ...(onSubmit === undefined
      ? []
      : [
          {
            id: "commercialdocument.submit",
            label: submitLabel ?? t.submit,
            shortcut: onSaveDraft === undefined ? "Mod+S" : "Mod+Enter",
            isPrimary: true,
            run: () => {
              const first = editor.issues[0];
              if (first === undefined) {
                onSubmit(value);
                return;
              }
              setIsTried(true);
              select(first);
            },
          },
        ]),
  ];
  return (
    <div ref={root} className="hd-commercialdocument-editor">
      <DocumentEditor<EditorRow>
        title={
          title ?? (type === null ? "" : (texts.types[type.id] ?? type.label))
        }
        isFinal={isFinal}
        header={header}
        columns={columns}
        lines={editor.rows}
        lineKey={(row) => row.key}
        onLinesChange={(changes: readonly GridChange<EditorRow>[]) => {
          editor.setLines(
            changes.map((change) => ({
              index: change.row.index,
              patch: change.value as Partial<LineInput>,
            }))
          );
        }}
        onAddLine={editor.addLine}
        {...(addForm === undefined ? {} : { addForm })}
        onRemoveLine={(row) => {
          editor.removeLine(row.index);
        }}
        lineErrors={lineErrors}
        totals={documentTotals(editor.calculation, currency, texts)}
        actions={actions}
        footer={
          isChecked ? (
            <IssueList issues={editor.issues} onSelect={select} />
          ) : null
        }
        problem={problem}
      />
    </div>
  );
};

export { CommercialDocumentEditor, documentTotals };
export type { CommercialDocumentEditorProps };
