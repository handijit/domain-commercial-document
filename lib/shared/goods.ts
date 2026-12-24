import type { Kurus, Pct2, Price4, Qty4 } from "@handijitcom/decimal";

import type { VatCorrection } from "../types/model";
import { calculateCommercialDocument } from "./calculate";
import type { CalculationInput } from "./calculate";

/** A product of a delivery with what the supplier's paper says of it. */
type GoodsLineInput = {
  readonly product: string;
  readonly name?: string;
  /** qty4. */
  readonly quantity: number;
  /** price4, with its VAT. */
  readonly unitPrice: number;
  /** pct2. */
  readonly vatRate: number;
};

/** What `goodsPaper` takes. */
type GoodsPaperInput = {
  /** `YYYY-MM-DD`. */
  readonly date: string;
  readonly lines: readonly GoodsLineInput[];
  readonly vatCorrections?: readonly VatCorrection[];
  /** What the host calls a product in its documents' lines. Default `product.product`. */
  readonly itemType?: string;
};

/** A delivery as the document its VAT is worked out on: the prices have their VAT in them. */
const goodsPaper = ({
  date,
  lines,
  vatCorrections = [],
  itemType = "product.product",
}: GoodsPaperInput): CalculationInput => ({
  date,
  pricesIncludeVat: true,
  lines: lines.map(({ product, name = "", quantity, unitPrice, vatRate }) => ({
    item: { type: itemType, id: product },
    description: name,
    quantity: quantity as Qty4,
    unitPrice: unitPrice as Price4,
    vatRate: vatRate as Pct2,
  })),
  vatCorrections,
});

/** What a delivery comes to (`goodsSums`). */
type GoodsSums = {
  readonly total: Kurus;
  readonly vat: Kurus;
  readonly vatRates: readonly {
    readonly rate: number;
    readonly amount: Kurus;
  }[];
  readonly lines: readonly { readonly base: Kurus; readonly vat: Kurus }[];
};

/** What the delivery comes to, its VAT by rate and each line's own VAT. */
const goodsSums = (paper: CalculationInput): GoodsSums => {
  const { result } = calculateCommercialDocument(paper);
  return {
    total: result.grandTotal,
    vat: result.vatTotal,
    vatRates: result.taxes.flatMap(({ type, rate, amount }) =>
      type === "kdv" && rate !== null ? [{ rate, amount }] : []
    ),
    lines: result.lines.map(({ base, vat }) => ({ base, vat })),
  };
};

export type { GoodsLineInput, GoodsPaperInput, GoodsSums };
export { goodsPaper, goodsSums };
