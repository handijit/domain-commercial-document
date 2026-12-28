import {
  fillText,
  formatDay,
  formatMoney,
  formatPrice,
  formatQuantity,
} from "@handijitcom/app-kit";
import { ContentCard, RecordPage } from "@handijitcom/app-kit/react";
import type { RecordAction, RecordNextStep } from "@handijitcom/app-kit/react";
import type { DocumentRecordLine } from "@handijitcom/domain-commercial-document";
import {
  Alert,
  DataTable,
  FormGrid,
  FormGridItem,
  ReadOnlyValue,
  toast,
  TotalsList,
} from "@handijitcom/ui";
import { useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { DraftIssues, useEDocument } from "./e-document";
import type { EDocumentPort } from "./e-document";
import { ExemptionDialog } from "./exemption";
import {
  invoiceBadge,
  isIssued,
  isReturn,
  numberOf,
  partyLink,
} from "./invoice-list";
import type { SalesInvoiceRow } from "./invoice-list";
import { useCommercialDocumentTexts } from "./texts-context";
import { sentenceOf, useLoad } from "./use-load";

/** What the page reaches: the invoice and its printout. A refusal's sentence is shown as it is. */
type SalesInvoicePort<Row extends SalesInvoiceRow = SalesInvoiceRow> = {
  readonly get: (id: string) => Promise<Row>;
  readonly print: (id: string) => unknown;
  /**
   * Issues a draft, with the code of its lines without VAT when it was asked (`issue` of
   * `createSalesInvoices`): the page then offers "Faturayı kes" itself, and asks for the code
   * first when a line has none. A refusal may name `exemption`.
   */
  readonly issue?: (invoice: Row, exemption: string | null) => Promise<unknown>;
  /**
   * Writes a code on some lines of a draft beforehand (`exempt`): for lines with different
   * reasons, or over a wrong one.
   */
  readonly exempt?: (
    invoice: Row,
    exemption: string,
    lineIds: readonly string[]
  ) => Promise<unknown>;
};

/** What a dialog the program draws over the page takes. */
type SalesInvoiceDialog<Row extends SalesInvoiceRow = SalesInvoiceRow> = {
  readonly invoice: Row;
  readonly onClose: () => void;
  /** Closes it and reads the invoice again. */
  readonly onDone: () => void;
};

type PageProps<Row extends SalesInvoiceRow> = {
  readonly id: string;
  /** To the invoice list. */
  readonly onBack: () => void;
  /** The record the invoice was made from ("İş emri", "IE-1042"); null when it has none. */
  readonly origin?: (invoice: Row) => {
    readonly label: string;
    readonly value: string | null;
    readonly onOpen?: () => void;
  } | null;
  readonly onOpenParty?: (account: string) => void;
  /** To the company's details: offered where the e-document is missing some of them. */
  readonly onOpenCompany?: () => void;
  /**
   * What the program has to say about a draft before it is issued ("e-Fatura mükellefi: faturayı
   * e-Fatura olarak gönderin."), one sentence over its details; null says nothing. It stops nothing.
   */
  readonly note?: (invoice: Row) => string | null;
  /** Opens a return, or the invoice a return gives back. */
  readonly onOpenInvoice?: (id: string) => void;
  /** The program's collection dialog: "Tahsil et" is offered while something is unpaid. */
  readonly renderCollect?: (dialog: SalesInvoiceDialog<Row>) => ReactNode;
  /** The program's return dialog: "İade et" is offered until the invoice is given back whole. */
  readonly renderReturn?: (dialog: SalesInvoiceDialog<Row>) => ReactNode;
  /**
   * The program's next step for an invoice that has none on the page (a draft's "Faturayı kes",
   * without the port's `issue`); "Tahsil et" stands first.
   */
  readonly nextStep?: (invoice: Row) => RecordNextStep | null;
  /** The program's own actions, after the page's; one that writes says `isWrite`. */
  readonly actions?: (invoice: Row) => readonly RecordAction[];
};

/** Props of `SalesInvoicePage`: with `eInvoice={false}` the port needs no e-document operations. */
type SalesInvoicePageProps<Row extends SalesInvoiceRow = SalesInvoiceRow> =
  PageProps<Row> &
    (
      | {
          readonly eInvoice?: true;
          readonly port: SalesInvoicePort<Row> & EDocumentPort;
        }
      | { readonly eInvoice: false; readonly port: SalesInvoicePort<Row> }
    );

/**
 * A sales invoice or its return (app-kit's `RecordPage`): its customer, source and amounts, what
 * is unpaid, the collection, return and printout, and with e-invoices GİB's file, the e-Arşiv
 * portal's form, what is missing and the recorded e-document.
 */
const SalesInvoicePage = <Row extends SalesInvoiceRow = SalesInvoiceRow>(
  props: SalesInvoicePageProps<Row>
): ReactElement => (
  // Another invoice starts anew: no dialog or answer of the one before stays.
  <InvoicePage key={props.id} {...props} />
);

const InvoicePage = <Row extends SalesInvoiceRow>(
  props: SalesInvoicePageProps<Row>
): ReactElement => {
  const { id, port, onBack, onOpenParty, onOpenInvoice } = props;
  const { renderCollect, renderReturn } = props;
  const texts = useCommercialDocumentTexts();
  const { invoicePage: t, fields } = texts;
  const { data: invoice, error, reload } = useLoad(() => port.get(id), id);
  const [dialog, setDialog] = useState<
    "collect" | "exempt" | "issue" | "return" | null
  >(null);
  const issued = invoice !== null && isIssued(invoice) ? invoice : null;
  const eDocument = useEDocument(
    issued,
    props.eInvoice === false ? null : props.port,
    reload,
    props.onOpenCompany
  );
  const canReturn =
    issued !== null && !isReturn(issued) && issued.return_state !== "full";
  const canCollect = canReturn && (issued.open_amount ?? 0) > 0;
  const origin = invoice === null ? null : (props.origin?.(invoice) ?? null);

  const draft = invoice?.status === "draft" ? invoice : null;
  const note = draft === null ? null : (props.note?.(draft) ?? null);
  const { count = 0, unsaid = 0 } = draft?.untaxed ?? {};
  const { exempt, issue } = props.port;
  /** Issues the draft; one with a line that does not say why it has no VAT is asked first. */
  const issueDraft = async (
    row: Row,
    run: NonNullable<typeof issue>
  ): Promise<void> => {
    if (unsaid > 0) {
      setDialog("issue");
      return;
    }
    try {
      await run(row, null);
      toast.success(t.issued);
      reload();
    } catch (caught) {
      toast.error(sentenceOf(caught, t.issueFailed));
    }
  };

  const print = async (): Promise<void> => {
    try {
      await port.print(id);
    } catch (caught) {
      toast.error(sentenceOf(caught, t.printFailed));
    }
  };
  const actions: RecordAction[] =
    invoice === null
      ? []
      : [
          { id: "print", label: t.print, onSelect: print },
          ...eDocument.record,
          ...(origin?.onOpen === undefined
            ? []
            : [
                {
                  id: "origin",
                  label: fillText(t.openSource, { source: origin.label }),
                  onSelect: origin.onOpen,
                },
              ]),
          ...(canReturn && renderReturn !== undefined
            ? [
                {
                  id: "return",
                  label: t.giveBack,
                  isWrite: true,
                  onSelect: () => {
                    setDialog("return");
                  },
                },
              ]
            : []),
          ...(exempt !== undefined && count > 0
            ? [
                {
                  id: "exemption",
                  label: texts.exemption.title,
                  isWrite: true,
                  onSelect: () => {
                    setDialog("exempt");
                  },
                },
              ]
            : []),
          ...(props.actions?.(invoice) ?? []),
        ];
  const nextStep: RecordNextStep | null =
    canCollect && renderCollect !== undefined
      ? {
          label: t.collect,
          isWrite: true,
          onClick: () => {
            setDialog("collect");
          },
        }
      : draft !== null && issue !== undefined
        ? {
            label: t.issue,
            isWrite: true,
            onClick: () => issueDraft(draft, issue),
          }
        : invoice === null
          ? null
          : (props.nextStep?.(invoice) ?? null);
  const render = dialog === "collect" ? renderCollect : renderReturn;
  return (
    <>
      <RecordPage
        title={
          invoice === null
            ? t.invoice
            : [numberOf(invoice, texts), invoice.party_name]
                .filter((part) => part !== null)
                .join(" · ")
        }
        {...(invoice === null
          ? {}
          : {
              status: invoiceBadge(invoice, texts),
              meta: `${formatDay(invoice.date)} · ${formatMoney(invoice.payable, invoice.currency)}`,
            })}
        back={{ label: t.list, onClick: onBack }}
        {...(nextStep === null ? {} : { nextStep })}
        secondaryActions={eDocument.save}
        actions={actions}
        isLoading={invoice === null && error === null}
        error={error === null ? null : sentenceOf(error, t.loadFailed)}
        onRetry={reload}
        testId="invoice"
        tabs={[
          {
            id: "summary",
            label: t.summary,
            frame: "cards",
            content:
              invoice === null ? null : (
                <>
                  {draft === null || props.eInvoice === false ? null : (
                    <DraftIssues
                      id={draft.id}
                      port={props.port}
                      onOpenCompany={props.onOpenCompany}
                    />
                  )}
                  {note === null ? null : (
                    <Alert tone="info" testId="draft-note">
                      {note}
                    </Alert>
                  )}
                  <ContentCard>
                    <FormGrid>
                      <Fact
                        label={fields.party_name}
                        value={invoice.party_name}
                        onOpen={partyLink(invoice, onOpenParty)}
                      />
                      {origin === null ? null : <Fact {...origin} />}
                      <Fact
                        label={fields.date}
                        value={formatDay(invoice.date)}
                      />
                      {invoice.due_date === null ? null : (
                        <Fact
                          label={fields.due_date}
                          value={formatDay(invoice.due_date)}
                        />
                      )}
                      {(invoice.related ?? []).map((related) => (
                        <Fact
                          key={related.id}
                          label={
                            isReturn(invoice) ? t.returned : t.returnInvoice
                          }
                          value={related.number}
                          onOpen={
                            onOpenInvoice === undefined
                              ? undefined
                              : () => {
                                  onOpenInvoice(related.id);
                                }
                          }
                        />
                      ))}
                      <Fact label={fields.note} value={invoice.note} />
                      <FormGridItem span={6}>
                        <Amounts invoice={invoice} />
                      </FormGridItem>
                    </FormGrid>
                  </ContentCard>
                  {invoice.lines === undefined ? null : (
                    <ContentCard title={t.lines}>
                      <Lines
                        lines={invoice.lines}
                        currency={invoice.currency}
                      />
                    </ContentCard>
                  )}
                  {eDocument.card}
                </>
              ),
          },
        ]}
      />
      {eDocument.dialog}
      {draft?.untaxed !== undefined &&
      (dialog === "issue" || dialog === "exempt") ? (
        <ExemptionDialog
          untaxed={draft.untaxed}
          {...(dialog === "issue"
            ? { submitLabel: t.issue, savedMessage: t.issued }
            : { isByLine: true })}
          onSubmit={(chosen, lineIds) =>
            dialog === "issue"
              ? (issue as NonNullable<typeof issue>)(draft, chosen)
              : (exempt as NonNullable<typeof exempt>)(draft, chosen, lineIds)
          }
          onClose={() => {
            setDialog(null);
          }}
          onDone={() => {
            setDialog(null);
            reload();
          }}
        />
      ) : null}
      {dialog === null ||
      dialog === "issue" ||
      dialog === "exempt" ||
      invoice === null
        ? null
        : render?.({
            invoice,
            onClose: () => {
              setDialog(null);
            },
            onDone: () => {
              setDialog(null);
              reload();
            },
          })}
    </>
  );
};

/** A value of the invoice; one that names another record opens it. */
const Fact = ({
  label,
  value,
  onOpen,
}: {
  readonly label: string;
  readonly value: string | null;
  readonly onOpen?: (() => void) | undefined;
}): ReactElement => (
  <FormGridItem span={4}>
    <ReadOnlyValue
      label={label}
      value={value}
      {...(onOpen === undefined ? {} : { onOpen })}
    />
  </FormGridItem>
);

/** What the invoice is of, its prices as the printout has them; VAT stands in the amounts only. */
const Lines = ({
  lines,
  currency,
}: {
  readonly lines: readonly DocumentRecordLine[];
  readonly currency: string;
}): ReactElement => {
  const { invoicePage: t } = useCommercialDocumentTexts();
  return (
    <DataTable<DocumentRecordLine>
      label={t.lines}
      rows={[...lines]}
      getRowKey={({ id }) => id}
      columns={[
        {
          key: "description",
          label: t.description,
          isAlwaysVisible: true,
          render: ({ description }) => description,
        },
        {
          key: "quantity",
          label: t.quantity,
          align: "end",
          render: ({ quantity, unit }) =>
            formatQuantity(quantity, 4, unit ?? undefined),
        },
        {
          key: "unit_price",
          label: t.unitPrice,
          align: "end",
          render: (line) => formatPrice(line.unit_price, currency),
        },
        {
          key: "amount",
          label: t.amount,
          align: "end",
          render: ({ amount }) => formatMoney(amount, currency),
        },
      ]}
    />
  );
};

/** The amounts down to the total, and what is left of it when its debt is known. */
const Amounts = ({
  invoice,
}: {
  readonly invoice: SalesInvoiceRow;
}): ReactElement => {
  const { invoicePage, fields } = useCommercialDocumentTexts();
  const money = (amount: SalesInvoiceRow["payable"]): string =>
    formatMoney(amount, invoice.currency);
  const otherTaxes = (isAdded: boolean) =>
    (invoice.other_taxes ?? [])
      .filter(({ amount }) => amount > 0 === isAdded)
      .map(({ name, amount }) => ({ term: name, description: money(amount) }));
  return (
    <TotalsList
      items={[
        ...(invoice.before_discount ?? []).map(({ label, amount }) => ({
          term: label,
          description: money(amount),
        })),
        { term: fields.subtotal, description: money(invoice.subtotal) },
        { term: fields.vat_total, description: money(invoice.vat_total) },
        ...otherTaxes(true),
        ...(invoice.withholding_total === 0
          ? []
          : [
              {
                term: fields.withholding_total,
                description: `-${money(invoice.withholding_total)}`,
              },
            ]),
        ...otherTaxes(false),
        {
          term: invoicePage.total,
          description: money(invoice.payable),
          isTotal: true,
        },
        ...(invoice.open_amount === null
          ? []
          : [
              {
                term: fields.open_amount,
                description: money(invoice.open_amount),
              },
            ]),
      ]}
    />
  );
};

export { SalesInvoicePage };
export type { SalesInvoiceDialog, SalesInvoicePageProps, SalesInvoicePort };
