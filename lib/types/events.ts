import type { CommercialDocument, QuoteDecision, StockLine } from "./model";

/**
 * What the service tells the engine after a write, inside the same transaction (engine
 * specification §4.8 item 6; `@handijitcom/engine-kit`'s bus takes it as `onEvent`). The stock
 * engine writes its movements from `stock`, with the line as their source (`commercialdocument.line`); a
 * sector package writes its own rows; a throw undoes the whole write, the number included.
 */
type CommercialDocumentEvent =
  | {
      readonly type: "commercialdocument.finalized";
      readonly document: CommercialDocument;
      /** The lines whose stock moves (or is reserved), already net of earlier dispatches. */
      readonly stock: readonly StockLine[];
    }
  | {
      readonly type: "commercialdocument.cancelled";
      readonly document: CommercialDocument;
      /**
       * What to reverse: the lines the final document handed over, their `release` as it stands
       * now (nothing goes back to an order closed by hand); for an order, what it still holds
       * (its undelivered rest; nothing once closed by hand, the close released it).
       */
      readonly stock: readonly StockLine[];
      readonly reason: string;
    }
  | {
      readonly type: "commercialdocument.closed";
      readonly document: CommercialDocument;
      /** What a manual close leaves undelivered: an order's reservation to release. */
      readonly stock: readonly StockLine[];
    }
  | {
      readonly type: "commercialdocument.reopened";
      readonly document: CommercialDocument;
      /** An order opened again: its undelivered rest, to reserve again (the close released it). */
      readonly stock: readonly StockLine[];
    }
  | {
      readonly type: "commercialdocument.rejected";
      readonly document: CommercialDocument;
      /** What to reverse, as for a cancellation: the receiver rejected the document. */
      readonly stock: readonly StockLine[];
      readonly reason: string;
    }
  | {
      readonly type: "commercialdocument.undelivered";
      readonly document: CommercialDocument;
      /**
       * What came back of a dispatch (its undelivered quantities), to reverse as a cancellation's
       * lines are: an open order's line takes back its reservation by `release`.
       */
      readonly stock: readonly StockLine[];
      readonly lines: readonly {
        readonly lineId: string;
        readonly quantity: StockLine["quantity"];
        readonly reason: string;
      }[];
    }
  | {
      readonly type: "commercialdocument.numbered";
      readonly document: CommercialDocument;
    }
  | {
      readonly type: "commercialdocument.decided";
      readonly document: CommercialDocument;
      readonly outcome: QuoteDecision;
      /** The accepted option of a quote with options, else null. */
      readonly option: string | null;
    };
/** The type names of `CommercialDocumentEvent`. */
type CommercialDocumentEventType = CommercialDocumentEvent["type"];

export type { CommercialDocumentEvent, CommercialDocumentEventType };
