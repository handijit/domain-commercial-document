import type { DraftInput, LineInput } from "../../lib/index";
import { isCommercialDocumentError } from "../../lib/index";
import { generator } from "./random";
import { p, pct, q } from "./units";
import type { World } from "./world";

const TYPES = [
  "sales_invoice",
  "sales_invoice",
  "sales_invoice",
  "purchase_invoice",
  "sales_return",
  "sales_order",
  "purchase_order",
  "sales_dispatch",
  "quote",
  "quote",
  "proforma",
  "receipt",
] as const;

// Names that compare equal in Turkish (typed composed and decomposed), and letters the plain
// byte order would misplace.
const NAMES = [
  "Çınar",
  "C\u0327ınar",
  "Cem",
  "Ilgaz",
  "İnci",
  "Şule",
  "Zeki",
  "ali",
  "Ali",
];

/** Runs a step a random document may refuse (already closed, nothing left): then it is skipped. */
const attempt = <T>(step: () => T): T | null => {
  try {
    return step();
  } catch (error) {
    if (isCommercialDocumentError(error)) return null;
    throw error;
  }
};

/**
 * Fills a file with documents in every state: drafts, held and given back ones, orders and
 * dispatches carried on in part, quotes with options and every outcome, invoices paid in part
 * or whole, cancelled and rejected ones, removed drafts, documents without a party.
 */
const fillRandomly = (world: World, seed: number, count: number): void => {
  const { service, party } = world;
  const rng = generator(seed);
  const has = (share: number): boolean => rng.next() < share;
  const pick = <T>(from: readonly T[]): T =>
    from[rng.int(0, from.length - 1)] as T;
  const day = (): string =>
    `2026-11-${String(rng.int(1, 28)).padStart(2, "0")}`;
  const lineOf = (option: string | null): LineInput => ({
    description: "İş",
    quantity: q(has(0.1) ? 0 : rng.int(1, 9)),
    unitCode: "C62",
    unitPrice: p(rng.int(100, 90_000) / 100),
    vatRate: pct(pick([1, 10, 20])),
    ...(has(0.15)
      ? {
          otherTaxes: [
            {
              kind: "percent" as const,
              code: "0059",
              rate: pct(2),
              inVatBase: false,
            },
          ],
        }
      : {}),
    ...(option === null ? {} : { option }),
  });
  for (let n = 0; n < count; n += 1) {
    const type = pick(TYPES);
    const isBuying = type.startsWith("purchase");
    const options =
      type === "quote" && has(0.5)
        ? [
            { key: "A", name: "Bir" },
            { key: "B", name: "İki" },
          ]
        : [];
    const input: DraftInput = {
      type,
      date: day(),
      ...(type === "receipt" && has(0.5)
        ? {}
        : { accountId: isBuying ? world.supplier : world.ali }),
      ...(has(0.8) ? { party: { name: pick(NAMES) } } : {}),
      ...(has(0.5) ? { dueDate: "2026-12-15" } : {}),
      ...(type === "quote" && has(0.7) ? { validUntil: "2026-12-01" } : {}),
      ...(options.length > 0 ? { options } : {}),
      lines: Array.from({ length: rng.int(1, 3) }, (_, index) =>
        lineOf(options.length > 0 && index > 0 ? pick(["A", "B"]) : null)
      ),
    };
    const draft = attempt(() => service.createDraft(input));
    if (draft === null) continue;
    if (has(0.25)) {
      const { id, version } = draft;
      const step = rng.next();
      if (step < 0.3)
        attempt(() =>
          service.returnToPreparer(
            [id],
            [{ field: "party", message: "Adres eksik" }]
          )
        );
      else if (step < 0.5) attempt(() => service.requestApproval(id, version));
      else if (step < 0.6) service.removeDraft(id, version);
      else if (step < 0.7)
        attempt(() => service.setHold(id, "payment_pending"));
      continue;
    }
    const final = attempt(() =>
      service.finalize(
        draft.id,
        draft.version,
        type === "receipt" ? { number: `M-${String(n)}` } : {}
      )
    );
    if (final === null) continue;
    const { id } = final;
    if (type === "quote") {
      if (has(0.5))
        attempt(() =>
          service.setOutcome(
            id,
            pick(["accepted", "rejected", "considering", "lost"] as const),
            "Neden",
            options.length > 0 ? pick(["A", "B"]) : null
          )
        );
      else if (has(0.4)) {
        const revision = attempt(() => service.revise(id));
        if (revision !== null && has(0.7))
          attempt(() => service.finalize(revision.id, revision.version));
      }
    }
    const target = {
      quote: "sales_order",
      sales_order: "sales_dispatch",
      purchase_order: "purchase_invoice",
      sales_dispatch: "sales_invoice",
      sales_invoice: "sales_return",
    }[type as string];
    if (target !== undefined && has(0.5)) {
      const next = attempt(() =>
        service.convert([id], target, { date: day() })
      );
      if (next !== null) {
        const [first] = next.lines;
        // Half of them only a part of what is left.
        const made =
          first !== undefined && has(0.5)
            ? attempt(() =>
                service.updateDraft(next.id, next.version, {
                  lines: [{ ...first, quantity: q(1) }],
                })
              )
            : next;
        const carried =
          made === null
            ? null
            : attempt(() => service.finalize(made.id, made.version));
        if (carried !== null && has(0.3))
          attempt(() =>
            service.recordUndelivered(carried.id, {
              date: "2026-11-28",
              lines: [
                {
                  lineId: carried.lines[0]?.id as string,
                  quantity: q(1),
                  reason: "Eksik",
                },
              ],
            })
          );
        if (carried !== null && has(0.2))
          attempt(() =>
            service.cancel(carried.id, { reason: "Yanlış", date: "2026-11-28" })
          );
      }
    }
    if (final.movementId !== null && has(0.5)) {
      const owed = final.openAmount as number;
      const isWhole = has(0.6);
      party.ledger.post({
        accountId: final.accountId as never,
        date: "2026-11-28",
        kind: isBuying ? "payment" : "collection",
        side: isBuying || type === "sales_return" ? "debit" : "credit",
        amount: (isWhole ? owed : Math.max(1, Math.floor(owed / 2))) as never,
        sourceType: "x.payment",
        sourceId: id,
      });
      party.ledger.autoAllocate(final.accountId as never);
    }
    const end = rng.next();
    if (end < 0.15)
      attempt(() =>
        service.cancel(id, { reason: "Yanlış", date: "2026-11-28" })
      );
    else if (end < 0.25)
      attempt(() => service.reject(id, { reason: "Ret", date: "2026-11-28" }));
    else if (end < 0.4) {
      attempt(() => service.close(id));
      if (has(0.4)) attempt(() => service.reopen(id));
    }
    if (has(0.3))
      attempt(() =>
        service.recordEDocument(id, {
          number: `GIB2026${String(n).padStart(9, "0")}`,
          uuid: null,
        })
      );
    if (has(0.2)) attempt(() => service.recordSent(id, { channel: "email" }));
  }
};

export { fillRandomly };
