import type { Kurus, Pct2, Price4, Qty4 } from "@handijitcom/decimal";

/** Whole and fractional units at the data contract's scales, for readable tests. */
const q = (units: number): Qty4 => Math.round(units * 10_000) as Qty4;
const p = (lira: number): Price4 => Math.round(lira * 10_000) as Price4;
const pct = (percent: number): Pct2 => Math.round(percent * 100) as Pct2;
const tl = (lira: number): Kurus => Math.round(lira * 100) as Kurus;

export { p, pct, q, tl };
