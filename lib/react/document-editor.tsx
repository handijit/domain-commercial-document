import {
  fillText,
  formatMoney,
  formatPct,
  formatPrice,
  formatQuantity,
  parsePct,
  parsePrice,
  parseQuantity,
} from "@handijitcom/app-kit";
import {
  DocumentEditor,
  useReadOnly,
  useShortcuts,
} from "@handijitcom/app-kit/react";
import type {
  DocumentAction,
  DocumentTotal,
  GridChange,
  GridColumn,
} from "@handijitcom/app-kit/react";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import type { Kurus, Pct2, Price4, Qty4 } from "@handijitcom/decimal";
import {
  breakdownRows,
  calculateCommercialDocument,
  takesSupplierVat,
  vatRatesOn,
} from "@handijitcom/domain-commercial-document";
import type {
  CalculationInput,
  CommercialDocumentTexts,
  DocumentCalculation,
  DocumentIssue,
  DocumentTypeDefinition,
  DraftInput,
  LineInput,
} from "@handijitcom/domain-commercial-document";
import { Button, UISize, UIVariant } from "@handijitcom/ui";
import { useImperativeHandle, useRef, useState } from "react";
import type { ReactElement, ReactNode, Ref } from "react";

import { IssueList } from "./issue-list";
import { useCommercialDocumentTexts } from "./texts-context";
import {
  columnOf,
  EDITOR_COLUMNS,
  useDocumentEditor,
} from "./use-document-editor";
import type { EditorColumn, EditorRow } from "./use-document-editor";
import { VatSection } from "./vat-section";

/**
 * The totals of a draft as the document editor lists them (`breakdownRows`): the lines without
 * VAT, the discount, each tax, the grand total, what is withheld down to the amount to pay, and a
 * foreign document's lira payable.
 */
const documentTotals = (
  draft: CalculationInput,
  { totals, baseTotals, result }: DocumentCalculation,
  texts: CommercialDocumentTexts
): DocumentTotal[] => {
  const { currency = BASE_CURRENCY } = draft;
  const rows = breakdownRows(
    { ...draft, totals, taxes: result.taxes },
    texts,
    texts.editor
  );
  return [
    ...rows.map(({ label, amount }, index) => ({
      label,
      value: formatMoney(amount, currency),
      ...(index === rows.length - 1 ? { isGrand: true } : {}),
    })),
    ...(currency !== BASE_CURRENCY && baseTotals !== null
      ? [
          {
            label: texts.editor.payableBase,
            value: formatMoney(baseTotals.payable),
          },
        ]
      : []),
  ];
};

/** A discount of the whole price. */
const WHOLE = 10_000;

/** What a host's handler answers: a promise says that its work is not over yet. */
type Answer = void | Promise<void>;

/** Keeping the draft and submitting it, one at a time: a press while one is at work is not taken. */
const useOneAtATime = () => {
  const isBusy = useRef(false);
  const [running, setRunning] = useState<"draft" | "submit" | null>(null);
  const run = (work: "draft" | "submit", start: () => Answer): Answer => {
    if (isBusy.current) return undefined;
    const answer = start();
    if (!(answer instanceof Promise)) return undefined;
    isBusy.current = true;
    setRunning(work);
    return answer.finally(() => {
      isBusy.current = false;
      setRunning(null);
    });
  };
  return { running, run };
};

/** What a page calls on the editor (`ref`). */
type CommercialDocumentEditorHandle = {
  /**
   * Submits as the editor's own button does: with an issue, the user is taken to the first one.
   * 2.26.1: answers what `onSubmit` did, so the page's own button is at work until then.
   */
  readonly submit: () => Answer;
};

/** Props of `CommercialDocumentEditor`. */
type CommercialDocumentEditorProps = {
  readonly ref?: Ref<CommercialDocumentEditorHandle>;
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
   * header: the host's form owns those fields. A missing line is the editor's own (2.32.1).
   */
  readonly onHeaderIssue?: (issue: DocumentIssue) => void;
  /**
   * Called with the draft when it has no issue (⌘S); otherwise its first issue is shown. 2.26.1:
   * when it answers a promise its button is at work until then, and neither it nor
   * `onSaveDraft` is called again meanwhile.
   */
  readonly onSubmit?: (value: DraftInput) => Answer;
  /** What submitting does ("Faturayı kes"); default "Kaydet". */
  readonly submitLabel?: string;
  /**
   * The page has the submit button (`RecordPage`'s `nextStep`) and calls `submit` on the `ref`: the
   * editor shows none of its own and keeps its shortcut.
   */
  readonly isSubmitHidden?: boolean;
  /** The company's VAT rate, for a line without a card; default the general rate of the date. */
  readonly defaultVatRate?: Pct2;
  /** A card's own VAT rate, for a line whose exemption is taken back. */
  readonly rateOf?: (line: LineInput) => Pct2 | null;
  /**
   * Keeps the draft as it stands, its issues too (⌘S); submitting is then its own step (⌘↵), and
   * what is missing is said once it is tried. A promise is waited for as `onSubmit`'s.
   */
  readonly onSaveDraft?: (value: DraftInput) => Answer;
  /** The host's form that adds a line (a card's picker), in place of "Satır ekle". */
  readonly addForm?: ReactNode;
  /** A final document: its lines read only. */
  readonly isFinal?: boolean;
  /** The service's refusal of the last save (`CommercialDocumentError`'s message). */
  readonly problem?: string | null;
};

/**
 * The document editor of `@handijitcom/domain-commercial-document` on app-kit's
 * `DocumentEditor`: the lines as a keyboard-filled sheet that asks for no VAT, the VAT of them all
 * under it (`VatSection`), the live totals and the issues, over a draft the host holds and saves (`createDraft`, `updateDraft`). Submitting a
 * draft with issues takes the user to the first one.
 */
const CommercialDocumentEditor = ({
  ref,
  value,
  onChange,
  type,
  title,
  header,
  onHeaderIssue,
  onSubmit,
  submitLabel,
  isSubmitHidden = false,
  defaultVatRate: givenRate,
  rateOf,
  onSaveDraft,
  addForm,
  isFinal = false,
  problem = null,
}: CommercialDocumentEditorProps): ReactElement => {
  const texts = useCommercialDocumentTexts();
  const t = texts.editor;
  const defaultVatRate = givenRate ?? (vatRatesOn(value.date)[0] as Pct2);
  const editor = useDocumentEditor({ value, onChange, type, defaultVatRate });
  const root = useRef<HTMLDivElement>(null);
  const adder = useRef<HTMLDivElement>(null);
  // A draft that may be kept unfinished is no mistake until its issuing is tried.
  const [isTried, setIsTried] = useState(false);
  const isChecked = onSaveDraft === undefined || isTried;
  const isReadOnly = useReadOnly() !== null;
  const currency = value.currency ?? BASE_CURRENCY;
  const select = (issue: DocumentIssue): void => {
    // A document without a line leads to where one is added.
    if (issue.code === "LINES_REQUIRED") {
      const control =
        adder.current?.querySelector<HTMLElement>("input, button");
      if (control == null) editor.addLine();
      control?.focus();
      control?.click();
      return;
    }
    if (issue.line === null) {
      onHeaderIssue?.(issue);
      return;
    }
    const key = columnOf(issue.field);
    if (key === null) {
      root.current
        ?.querySelector<HTMLElement>('[data-vat-choice] [role="combobox"]')
        ?.focus();
      return;
    }
    const column = EDITOR_COLUMNS.indexOf(key);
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
  /** Whether the draft can be worked out with the change: an amount has the most it can hold. */
  const isCalculable = (row: EditorRow, patch: Partial<LineInput>): boolean => {
    try {
      calculateCommercialDocument({
        ...value,
        lines: value.lines.map((line, index) =>
          index === row.index ? { ...line, ...patch } : line
        ),
      });
      return true;
    } catch {
      return false;
    }
  };
  const number = (
    key: EditorColumn,
    label: string,
    read: (line: LineInput) => number | null,
    format: (value: number | null) => string,
    parse: (text: string) => number | null,
    write: (line: LineInput, value: number | null) => Partial<LineInput>,
    empty: number | null,
    width = "minmax(90px, 1fr)",
    refuse: (value: number) => string | null = (typed) =>
      typed < 0 ? t.negative : null
  ): GridColumn<EditorRow> => ({
    key,
    label,
    width,
    align: "end",
    render: (row) => format(read(row.line)),
    edit: {
      text: (row) => format(read(row.line)),
      parse: (text, row) => {
        const isEmpty = text.trim() === "";
        const parsed = isEmpty ? empty : parse(text);
        if (parsed === null && !isEmpty) return { error: t.notNumber };
        const error = parsed === null ? null : refuse(parsed);
        if (error !== null) return { error };
        const patch = write(row.line, parsed);
        return isCalculable(row, patch)
          ? { value: patch }
          : { error: t.tooLarge };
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
      0,
      // Ten digits fit on one line, here and in the amount beside its currency.
      "minmax(126px, 1fr)"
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
      null,
      undefined,
      (rate) => (rate < 0 || rate > WHOLE ? t.discountRange : null)
    ),
    {
      key: "amount",
      label: t.amount,
      width: "minmax(150px, 1fr)",
      align: "end",
      render: (row) => {
        const line = editor.calculation.result.lines[row.index];
        return (
          <span className="hd-commercialdocument-amount">
            {formatMoney(line?.net as Kurus, currency)}
          </span>
        );
      },
    },
    ...(isFinal || isReadOnly
      ? []
      : [
          {
            key: "remove",
            label: t.actions,
            width: "72px",
            align: "end" as const,
            render: (row: EditorRow) => (
              <Button
                type="button"
                variant={UIVariant.GHOST}
                size={UISize.SMALL}
                aria-label={fillText(t.removeNamedLine, {
                  line: row.index + 1,
                })}
                onClick={() => {
                  editor.removeLine(row.index);
                }}
              >
                {t.removeLine}
              </Button>
            ),
          },
        ]),
  ];
  const keyOf = (index: number): string =>
    (editor.rows[index] as EditorRow).key;
  const lineErrors: Record<string, string> = {};
  for (const issue of isChecked ? editor.issues : [])
    if (issue.line !== null && editor.rows[issue.line] !== undefined) {
      const column = columnOf(issue.field);
      if (column === null) continue;
      const id = `${keyOf(issue.line)}:${column}`;
      lineErrors[id] ??= issue.message;
    }
  const { run, running } = useOneAtATime();
  const submit = (): Answer => {
    const first = editor.issues[0];
    if (first === undefined) return run("submit", () => onSubmit?.(value));
    setIsTried(true);
    select(first);
    return undefined;
  };
  useImperativeHandle(ref, () => ({ submit }));
  const submitShortcut = onSaveDraft === undefined ? "Mod+S" : "Mod+Enter";
  // Beside a button the shortcut is the button's; without one it is the editor's own.
  const onKeyDown = useShortcuts([
    {
      shortcut: submitShortcut,
      run: () => void submit(),
      isEnabled:
        isSubmitHidden && onSubmit !== undefined && !isFinal && !isReadOnly,
    },
  ]);
  const actions: DocumentAction[] = [
    ...(onSaveDraft === undefined
      ? []
      : [
          {
            id: "commercialdocument.save-draft",
            label: t.saveDraft,
            shortcut: "Mod+S",
            isDisabled: running === "submit",
            run: () => run("draft", () => onSaveDraft(value)),
          },
        ]),
    ...(onSubmit === undefined || isSubmitHidden
      ? []
      : [
          {
            id: "commercialdocument.submit",
            label: submitLabel ?? t.submit,
            shortcut: submitShortcut,
            isPrimary: true,
            isDisabled: running === "draft",
            run: submit,
          },
        ]),
  ];
  return (
    <div
      ref={root}
      className="hd-commercialdocument-editor"
      onKeyDown={onKeyDown}
    >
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
        {...(addForm === undefined
          ? {}
          : {
              addForm: (
                <div ref={adder} style={{ display: "contents" }}>
                  {addForm}
                </div>
              ),
            })}
        onRemoveLine={(row) => {
          editor.removeLine(row.index);
        }}
        lineErrors={lineErrors}
        totals={documentTotals(value, editor.calculation, texts)}
        actions={actions}
        footer={
          <>
            <VatSection
              value={value}
              onChange={onChange}
              calculation={editor.calculation}
              defaultVatRate={defaultVatRate}
              {...(rateOf === undefined ? {} : { rateOf })}
              isSupplier={type !== null && takesSupplierVat(type)}
              hasReasons={type?.taxDocument === true}
              isInTotals
              isReadOnly={isFinal}
            />
            {isChecked ? (
              <IssueList issues={editor.issues} onSelect={select} />
            ) : null}
          </>
        }
        problem={problem}
      />
    </div>
  );
};

export { CommercialDocumentEditor, documentTotals };
export type { CommercialDocumentEditorHandle, CommercialDocumentEditorProps };
