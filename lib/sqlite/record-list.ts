import { compareTr } from "@handijitcom/tr";

// The shapes of `@handijitcom/engine-kit`'s `RecordService`, which this package fits without
// depending on it, and the order and page of rows read whole.

/** A row as a record service answers it. */
type RecordRow = Readonly<Record<string, unknown>> & {
  readonly id: string;
  readonly version: number;
};

/** A filter's value, by the filter's kind. */
type RecordFilterValue =
  | readonly string[]
  | boolean
  | { readonly from?: number | null; readonly to?: number | null }
  | { readonly from?: string | null; readonly to?: string | null };

/** A list request: words, filters by id, an order and a page. */
type RecordListQuery = {
  readonly search: string;
  readonly filters: Readonly<Record<string, RecordFilterValue>>;
  readonly sort: {
    readonly field: string;
    readonly direction: "asc" | "desc";
  };
  readonly offset: number;
  readonly limit: number;
};

type RecordItem = { readonly id: string; readonly version: number };

/** The given fields' values of a save; a field the form does not have is not among them. */
type RecordValues = Readonly<Record<string, unknown>>;

type RecordSave = {
  readonly id: string | null;
  readonly version: number | null;
  readonly values: RecordValues;
};

type RecordList<Row> = {
  readonly rows: readonly Row[];
  readonly total: number;
};

/** Text in Turkish order, numbers and booleans by value; an empty value last either way. */
const compareValues = (a: unknown, b: unknown, sign: number): number => {
  if (a == null || b == null) return Number(a == null) - Number(b == null);
  return (
    sign *
    (typeof a === "string" ? compareTr(a, String(b)) : Number(a) - Number(b))
  );
};

/** Rows read whole, in the query's order (ties as they came) and cut to its page. */
const pageOf = <Row extends RecordRow>(
  rows: readonly Row[],
  { sort, offset, limit }: RecordListQuery
): RecordList<Row> => {
  const sign = sort.direction === "desc" ? -1 : 1;
  return {
    rows: [...rows]
      .sort((a, b) => compareValues(a[sort.field], b[sort.field], sign))
      .slice(offset, offset + limit),
    total: rows.length,
  };
};

export type {
  RecordFilterValue,
  RecordItem,
  RecordList,
  RecordListQuery,
  RecordRow,
  RecordSave,
  RecordValues,
};
export { pageOf };
