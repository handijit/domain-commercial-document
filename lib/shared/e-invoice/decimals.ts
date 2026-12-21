import { toDecimalText } from "@handijitcom/decimal";

// The data contract's scaled integers (ORTAK §4) as the decimals of the UBL document, by
// `@handijitcom/decimal`'s machine text: digits and a point, no grouping.

/** An amount in the minor unit of a currency with `digits` decimals (`Kurus`): all of them. */
const amountOf = (value: number, digits: number): string =>
  toDecimalText(value, digits, { minFractionDigits: digits });

/** A quantity (`Qty4`): `2`, `0.5`, `1.25`. */
const quantityOf = (value: number): string => toDecimalText(value, 4);

/** A unit price of `scale` decimals: at least two are written (`125.50`, `125.5025`). */
const priceOf = (value: number, scale: number): string =>
  toDecimalText(value, scale, { minFractionDigits: 2 });

/** A percentage (`Pct2`): `20`, `12.5`. */
const percentOf = (value: number): string => toDecimalText(value, 2);

/** An exchange rate (`Rate6`): `34.1234`. */
const rateOf = (value: number): string => toDecimalText(value, 6);

export { amountOf, percentOf, priceOf, quantityOf, rateOf };
