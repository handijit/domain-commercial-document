/**
 * An XPath 2.0 evaluator for GİB's UBL-TR schematron. The schematron uses XPath 2.0 (matches(),
 * xs:date(), current-date(), castable as, value comparisons, a function call as a path step),
 * so XPath 2.0 semantics apply throughout, as in the Saxon run of the ISO skeleton that GİB's
 * notes assume: node values are untypedAtomic, a general comparison casts untypedAtomic to the
 * other operand's type, and a function given more items than its signature allows raises
 * XPTY0004 instead of taking the first. What the schematron does not use is rejected when the
 * expression is compiled (XPathUnsupportedError), never evaluated loosely.
 */
import { ncNameEnd, qualifiedName, stringValue, XML_NAMESPACE } from "./xml";
import type { XmlDocument, XmlElement, XmlNamespaces, XmlNode } from "./xml";

const XSD_NAMESPACE = "http://www.w3.org/2001/XMLSchema";
const FN_NAMESPACE = "http://www.w3.org/2005/xpath-functions";

/**
 * The implicit timezone of a date without one: Türkiye's +03:00, where GİB's validator runs.
 * It only matters when a date with a timezone meets one without, as in TimeCheck's
 * `xs:date('2005-01-01+04:00') le xs:date(.)`.
 */
const IMPLICIT_TIMEZONE_MINUTES = 180;

class XPathSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XPathSyntaxError";
  }
}

/** A construct this evaluator does not implement: raised instead of guessing a result. */
class XPathUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XPathUnsupportedError";
  }
}

/** A dynamic error the XPath 2.0 specification defines, with its error code. */
class XPathDynamicError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "XPathDynamicError";
    this.code = code;
  }
}

/** A namespace node, made on demand: elements keep their in-scope namespaces as a map. */
type XPathNamespaceNode = {
  readonly kind: "namespace";
  readonly prefix: string;
  readonly uri: string;
  readonly parent: XmlElement;
  readonly order: number;
};
type XPathNode = XmlNode | XPathNamespaceNode;

type XsdDate = {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  /** Minutes east of UTC; null when the value has no timezone. */
  readonly timezone: number | null;
};
type XsdTime = {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly timezone: number | null;
};
type XsdDateTime = XsdDate & {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
};

type NumericType = "integer" | "decimal" | "double";
type XPathAtomic =
  | { readonly type: "string" | "untypedAtomic"; readonly value: string }
  | { readonly type: "boolean"; readonly value: boolean }
  | { readonly type: NumericType; readonly value: number }
  | { readonly type: "date"; readonly value: XsdDate }
  | { readonly type: "time"; readonly value: XsdTime }
  | { readonly type: "dateTime"; readonly value: XsdDateTime };
type AtomicTypeName = XPathAtomic["type"];
type XPathItem = XPathNode | XPathAtomic;
type XPathValue = readonly XPathItem[];

type XPathEnvironment = {
  /** A variable's value; the schematron layer resolves rule, pattern and schema lets. */
  readonly variable: (name: string) => XPathValue;
  readonly currentDate: XsdDate;
  /** Results of context-free expressions (absolute paths), for one document. */
  readonly cache: Map<Expr, XPathValue>;
};

type Context = {
  readonly item: XPathItem | null;
  readonly position: number;
  readonly size: number;
  readonly environment: XPathEnvironment;
};

// ---------------------------------------------------------------------------------------------
// Lexical forms of the XML Schema types (shared with the XSD validator).

const DECIMAL_LEXICAL = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
const INTEGER_LEXICAL = /^[+-]?\d+$/;
const DOUBLE_LEXICAL = /^([+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?|-?INF|NaN)$/;
const DATE_LEXICAL = /^(-?)(\d{4,})-(\d{2})-(\d{2})(Z|[+-]\d{2}:\d{2})?$/;
const TIME_LEXICAL = /^(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})?$/;
const DATE_TIME_LEXICAL =
  /^(-?)(\d{4,})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})?$/;

/** XML whitespace collapsed to single spaces and trimmed (the XSD "collapse" facet). */
const collapseWhitespace = (text: string): string =>
  text.replace(/[ \t\n\r]+/g, " ").replace(/^ | $/g, "");

const group = (match: RegExpExecArray, index: number): string =>
  match[index] ?? "";

const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const daysInMonth = (year: number, month: number): number =>
  month === 2
    ? isLeapYear(year)
      ? 29
      : 28
    : [4, 6, 9, 11].includes(month)
      ? 30
      : 31;

/** Minutes east of UTC, null for none, undefined when the timezone is out of range. */
const parseTimezone = (text: string): number | null | undefined => {
  if (text === "") return null;
  if (text === "Z") return 0;
  const hours = Number(text.slice(1, 3));
  const minutes = Number(text.slice(4, 6));
  if (hours > 14 || minutes > 59 || (hours === 14 && minutes !== 0))
    return undefined;
  return (text.startsWith("-") ? -1 : 1) * (hours * 60 + minutes);
};

const parseYearMonthDay = (
  sign: string,
  yearText: string,
  monthText: string,
  dayText: string
): Omit<XsdDate, "timezone"> | null => {
  // XML Schema 1.0: more than four year digits only without a leading zero, and no year 0000.
  if (yearText.length > 4 && yearText.startsWith("0")) return null;
  const year = Number(yearText) * (sign === "-" ? -1 : 1);
  const month = Number(monthText);
  const day = Number(dayText);
  if (year === 0 || month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
};

const parseHourMinuteSecond = (
  hourText: string,
  minuteText: string,
  secondText: string
): Omit<XsdTime, "timezone"> | null => {
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  // 24:00:00 is the end of a day in XML Schema 1.0; any other 24th hour is invalid.
  if (hour === 24 ? minute !== 0 || second !== 0 : hour > 23) return null;
  if (minute > 59 || second >= 60) return null;
  return { hour, minute, second };
};

const parseXsdDate = (lexical: string): XsdDate | null => {
  const match = DATE_LEXICAL.exec(lexical);
  if (match === null) return null;
  const date = parseYearMonthDay(
    group(match, 1),
    group(match, 2),
    group(match, 3),
    group(match, 4)
  );
  const timezone = parseTimezone(group(match, 5));
  return date === null || timezone === undefined ? null : { ...date, timezone };
};

const parseXsdTime = (lexical: string): XsdTime | null => {
  const match = TIME_LEXICAL.exec(lexical);
  if (match === null) return null;
  const time = parseHourMinuteSecond(
    group(match, 1),
    group(match, 2),
    group(match, 3)
  );
  const timezone = parseTimezone(group(match, 4));
  return time === null || timezone === undefined ? null : { ...time, timezone };
};

const parseXsdDateTime = (lexical: string): XsdDateTime | null => {
  const match = DATE_TIME_LEXICAL.exec(lexical);
  if (match === null) return null;
  const date = parseYearMonthDay(
    group(match, 1),
    group(match, 2),
    group(match, 3),
    group(match, 4)
  );
  const time = parseHourMinuteSecond(
    group(match, 5),
    group(match, 6),
    group(match, 7)
  );
  const timezone = parseTimezone(group(match, 8));
  return date === null || time === null || timezone === undefined
    ? null
    : { ...date, ...time, timezone };
};

/** An xs:double from its lexical form, or null when the text is not one. */
const parseXsdDouble = (lexical: string): number | null => {
  if (!DOUBLE_LEXICAL.test(lexical)) return null;
  if (lexical === "INF") return Number.POSITIVE_INFINITY;
  if (lexical === "-INF") return Number.NEGATIVE_INFINITY;
  return lexical === "NaN" ? Number.NaN : Number(lexical);
};

/** Milliseconds since the epoch of a moment, the implicit timezone standing in for none. */
const instant = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timezone: number | null
): number => {
  const moment = new Date(0);
  // setUTCFullYear, unlike Date.UTC, does not map the years 0-99 to 1900-1999.
  moment.setUTCFullYear(year, month - 1, day);
  moment.setUTCHours(hour, minute, 0, 0);
  return (
    moment.getTime() +
    second * 1000 -
    (timezone ?? IMPLICIT_TIMEZONE_MINUTES) * 60_000
  );
};

const pad = (value: number, width = 2): string =>
  String(Math.trunc(Math.abs(value))).padStart(width, "0");

const formatTimezone = (timezone: number | null): string => {
  if (timezone === null) return "";
  if (timezone === 0) return "Z";
  const sign = timezone < 0 ? "-" : "+";
  return `${sign}${pad(Math.abs(timezone) / 60)}:${pad(Math.abs(timezone) % 60)}`;
};

const formatSeconds = (second: number): string => {
  const whole = pad(second);
  const fraction = second - Math.trunc(second);
  return fraction === 0
    ? whole
    : `${whole}${String(fraction).slice(1).replace(/0+$/, "")}`;
};

const formatDate = (date: XsdDate): string =>
  `${date.year < 0 ? "-" : ""}${pad(date.year, 4)}-${pad(date.month)}-${pad(date.day)}${formatTimezone(date.timezone)}`;

const formatTime = (time: XsdTime): string =>
  `${pad(time.hour)}:${pad(time.minute)}:${formatSeconds(time.second)}${formatTimezone(time.timezone)}`;

const formatDateTime = (value: XsdDateTime): string =>
  `${formatDate({ ...value, timezone: null })}T${formatTime(value)}`;

// ---------------------------------------------------------------------------------------------
// Atomic values.

const stringItem = (value: string): XPathAtomic => ({ type: "string", value });
const booleanItem = (value: boolean): XPathAtomic => ({
  type: "boolean",
  value,
});
const numeric = (type: NumericType, value: number): XPathAtomic => ({
  type,
  value,
});

const isNode = (item: XPathItem): item is XPathNode => "kind" in item;

const isNumeric = (
  item: XPathAtomic
): item is { readonly type: NumericType; readonly value: number } =>
  item.type === "integer" || item.type === "decimal" || item.type === "double";

const decimalToString = (value: number): string => {
  if (Number.isInteger(value)) return value.toFixed(0);
  const text = String(value);
  return text.includes("e")
    ? value.toFixed(20).replace(/0+$/, "").replace(/\.$/, "")
    : text;
};

/** XPath 2.0 casts an xs:double to a string in exponent form outside [1e-6, 1e6). */
const doubleToString = (value: number): string => {
  if (Number.isNaN(value)) return "NaN";
  if (value === Number.POSITIVE_INFINITY) return "INF";
  if (value === Number.NEGATIVE_INFINITY) return "-INF";
  if (value === 0) return Object.is(value, -0) ? "-0" : "0";
  const magnitude = Math.abs(value);
  if (magnitude >= 1e-6 && magnitude < 1e6) return decimalToString(value);
  const [mantissa = "", exponent = "0"] = value.toExponential().split("e");
  return `${mantissa.includes(".") ? mantissa : `${mantissa}.0`}E${Number(exponent)}`;
};

const atomicToString = (item: XPathAtomic): string => {
  switch (item.type) {
    case "string":
    case "untypedAtomic":
      return item.value;
    case "boolean":
      return item.value ? "true" : "false";
    case "integer":
      return item.value.toFixed(0);
    case "decimal":
      return decimalToString(item.value);
    case "double":
      return doubleToString(item.value);
    case "date":
      return formatDate(item.value);
    case "time":
      return formatTime(item.value);
    case "dateTime":
      return formatDateTime(item.value);
  }
};

const nodeString = (node: XPathNode): string =>
  node.kind === "namespace" ? node.uri : stringValue(node);

/** The string value of an item: a node's text, an atomic value's canonical form. */
const itemToString = (item: XPathItem): string =>
  isNode(item) ? nodeString(item) : atomicToString(item);

/** Atomization: an untyped tree's elements and attributes give xs:untypedAtomic values. */
const atomize = (value: XPathValue): XPathAtomic[] =>
  value.map((item) => {
    if (!isNode(item)) return item;
    if (
      item.kind === "namespace" ||
      item.kind === "comment" ||
      item.kind === "processing-instruction"
    )
      return stringItem(nodeString(item));
    return { type: "untypedAtomic", value: nodeString(item) };
  });

const effectiveBooleanValue = (value: XPathValue): boolean => {
  const first = value[0];
  if (first === undefined) return false;
  if (isNode(first)) return true;
  if (value.length > 1)
    throw new XPathDynamicError(
      "FORG0006",
      "the effective boolean value of a sequence of more than one atomic value is undefined"
    );
  switch (first.type) {
    case "boolean":
      return first.value;
    case "string":
    case "untypedAtomic":
      return first.value !== "";
    case "integer":
    case "decimal":
    case "double":
      return first.value !== 0 && !Number.isNaN(first.value);
    default:
      throw new XPathDynamicError(
        "FORG0006",
        `xs:${first.type} has no effective boolean value`
      );
  }
};

/** Casting, as `cast as` and the xs:* constructor functions do it. */
const castAtomic = (item: XPathAtomic, target: AtomicTypeName): XPathAtomic => {
  if (item.type === target) return item;
  const lexical =
    item.type === "string" || item.type === "untypedAtomic"
      ? collapseWhitespace(item.value)
      : null;
  const invalid = (): never => {
    throw new XPathDynamicError(
      "FORG0001",
      `'${atomicToString(item)}' cannot be cast to xs:${target}`
    );
  };
  switch (target) {
    case "string":
      return stringItem(atomicToString(item));
    case "untypedAtomic":
      return { type: "untypedAtomic", value: atomicToString(item) };
    case "boolean":
      if (lexical !== null) {
        if (lexical === "true" || lexical === "1") return booleanItem(true);
        if (lexical === "false" || lexical === "0") return booleanItem(false);
        return invalid();
      }
      if (isNumeric(item))
        return booleanItem(item.value !== 0 && !Number.isNaN(item.value));
      break;
    case "double": {
      if (lexical !== null) {
        const parsed = parseXsdDouble(lexical);
        return parsed === null ? invalid() : numeric("double", parsed);
      }
      if (isNumeric(item)) return numeric("double", item.value);
      if (item.type === "boolean") return numeric("double", item.value ? 1 : 0);
      break;
    }
    case "decimal":
    case "integer": {
      const pattern = target === "decimal" ? DECIMAL_LEXICAL : INTEGER_LEXICAL;
      if (lexical !== null)
        return pattern.test(lexical)
          ? numeric(target, Number(lexical))
          : invalid();
      if (isNumeric(item)) {
        if (!Number.isFinite(item.value))
          throw new XPathDynamicError(
            "FOCA0002",
            `${atomicToString(item)} cannot be cast to xs:${target}`
          );
        return numeric(
          target,
          target === "integer" ? Math.trunc(item.value) : item.value
        );
      }
      if (item.type === "boolean") return numeric(target, item.value ? 1 : 0);
      break;
    }
    case "date": {
      if (lexical !== null) {
        const parsed = parseXsdDate(lexical);
        return parsed === null ? invalid() : { type: "date", value: parsed };
      }
      if (item.type === "dateTime") {
        const { year, month, day, timezone } = item.value;
        return { type: "date", value: { year, month, day, timezone } };
      }
      break;
    }
    case "time": {
      if (lexical !== null) {
        const parsed = parseXsdTime(lexical);
        return parsed === null ? invalid() : { type: "time", value: parsed };
      }
      if (item.type === "dateTime") {
        const { hour, minute, second, timezone } = item.value;
        return { type: "time", value: { hour, minute, second, timezone } };
      }
      break;
    }
    case "dateTime": {
      if (lexical !== null) {
        const parsed = parseXsdDateTime(lexical);
        return parsed === null
          ? invalid()
          : { type: "dateTime", value: parsed };
      }
      if (item.type === "date")
        return {
          type: "dateTime",
          value: { ...item.value, hour: 0, minute: 0, second: 0 },
        };
      break;
    }
  }
  throw new XPathDynamicError(
    "XPTY0004",
    `xs:${item.type} cannot be cast to xs:${target}`
  );
};

/** Compares by Unicode code point, the default collation (JavaScript compares UTF-16 units). */
const compareCodePoints = (left: string, right: string): number => {
  if (left === right) return 0;
  const a = Array.from(left);
  const b = Array.from(right);
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const x = a[index]?.codePointAt(0) ?? 0;
    const y = b[index]?.codePointAt(0) ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
};

const order = (left: number, right: number): number =>
  Number.isNaN(left) || Number.isNaN(right)
    ? Number.NaN
    : left < right
      ? -1
      : left > right
        ? 1
        : 0;

type Comparator = "eq" | "ne" | "lt" | "le" | "gt" | "ge";

const dateInstant = (date: XsdDate): number =>
  instant(date.year, date.month, date.day, 0, 0, 0, date.timezone);
const timeInstant = (time: XsdTime): number =>
  instant(1972, 12, 31, time.hour, time.minute, time.second, time.timezone);
const dateTimeInstant = (value: XsdDateTime): number =>
  instant(
    value.year,
    value.month,
    value.day,
    value.hour,
    value.minute,
    value.second,
    value.timezone
  );

/** A value comparison of two atomic values of comparable types. */
const compareAtomics = (
  comparator: Comparator,
  left: XPathAtomic,
  right: XPathAtomic
): boolean => {
  let result: number;
  if (isNumeric(left) && isNumeric(right))
    result = order(left.value, right.value);
  else if (
    (left.type === "string" || left.type === "untypedAtomic") &&
    (right.type === "string" || right.type === "untypedAtomic")
  )
    result = compareCodePoints(left.value, right.value);
  else if (left.type === "boolean" && right.type === "boolean")
    result = Number(left.value) - Number(right.value);
  else if (left.type === "date" && right.type === "date")
    result = order(dateInstant(left.value), dateInstant(right.value));
  else if (left.type === "time" && right.type === "time")
    result = order(timeInstant(left.value), timeInstant(right.value));
  else if (left.type === "dateTime" && right.type === "dateTime")
    result = order(dateTimeInstant(left.value), dateTimeInstant(right.value));
  else
    throw new XPathDynamicError(
      "XPTY0004",
      `xs:${left.type} cannot be compared with xs:${right.type}`
    );
  if (Number.isNaN(result)) return comparator === "ne";
  switch (comparator) {
    case "eq":
      return result === 0;
    case "ne":
      return result !== 0;
    case "lt":
      return result < 0;
    case "le":
      return result <= 0;
    case "gt":
      return result > 0;
    case "ge":
      return result >= 0;
  }
};

type GeneralOperator = "=" | "!=" | "<" | "<=" | ">" | ">=";
const GENERAL_COMPARATORS: ReadonlyMap<string, Comparator> = new Map([
  ["=", "eq"],
  ["!=", "ne"],
  ["<", "lt"],
  ["<=", "le"],
  [">", "gt"],
  [">=", "ge"],
]);
const VALUE_COMPARATORS: ReadonlySet<string> = new Set([
  "eq",
  "ne",
  "lt",
  "le",
  "gt",
  "ge",
]);

/** XPath 2.0's general comparison: true when any pair of atomized items compares true. */
const generalCompare = (
  operator: GeneralOperator,
  leftValue: XPathValue,
  rightValue: XPathValue
): boolean => {
  const comparator = GENERAL_COMPARATORS.get(operator) ?? "eq";
  const left = atomize(leftValue);
  const right = atomize(rightValue);
  // untypedAtomic meets untypedAtomic as strings, a number as xs:double, anything else as
  // that thing's type.
  const convert = (item: XPathAtomic, other: XPathAtomic): XPathAtomic => {
    if (item.type !== "untypedAtomic") return item;
    if (other.type === "untypedAtomic" || other.type === "string")
      return stringItem(item.value);
    return castAtomic(item, isNumeric(other) ? "double" : other.type);
  };
  for (const a of left)
    for (const b of right)
      if (compareAtomics(comparator, convert(a, b), convert(b, a))) return true;
  return false;
};

const tooManyItems = (what: string): XPathDynamicError =>
  new XPathDynamicError(
    "XPTY0004",
    `a sequence of more than one item is not allowed as ${what}`
  );

/** At most one atomized item, for an operand typed `xs:anyAtomicType?`. */
const optionalAtomic = (
  value: XPathValue,
  what: string
): XPathAtomic | null => {
  const atomics = atomize(value);
  if (atomics.length > 1) throw tooManyItems(what);
  return atomics[0] ?? null;
};

const valueCompare = (
  comparator: Comparator,
  leftValue: XPathValue,
  rightValue: XPathValue
): XPathValue => {
  const left = optionalAtomic(
    leftValue,
    `the first operand of '${comparator}'`
  );
  const right = optionalAtomic(
    rightValue,
    `the second operand of '${comparator}'`
  );
  if (left === null || right === null) return [];
  // A value comparison treats untypedAtomic as xs:string.
  const asString = (item: XPathAtomic): XPathAtomic =>
    item.type === "untypedAtomic" ? stringItem(item.value) : item;
  return [
    booleanItem(compareAtomics(comparator, asString(left), asString(right))),
  ];
};

const numericOperand = (
  item: XPathAtomic,
  what: string
): { readonly type: NumericType; readonly value: number } => {
  if (item.type === "untypedAtomic") {
    const cast = castAtomic(item, "double");
    return { type: "double", value: isNumeric(cast) ? cast.value : Number.NaN };
  }
  if (isNumeric(item)) return item;
  if (item.type === "date" || item.type === "time" || item.type === "dateTime")
    throw new XPathUnsupportedError(`date and time arithmetic (${what})`);
  throw new XPathDynamicError(
    "XPTY0004",
    `xs:${item.type} is not a number in ${what}`
  );
};

type ArithmeticOperator = "+" | "-" | "*" | "div" | "idiv" | "mod";

const arithmetic = (
  operator: ArithmeticOperator,
  leftValue: XPathValue,
  rightValue: XPathValue
): XPathValue => {
  const what = `'${operator}'`;
  const leftItem = optionalAtomic(leftValue, `the first operand of ${what}`);
  const rightItem = optionalAtomic(rightValue, `the second operand of ${what}`);
  if (leftItem === null || rightItem === null) return [];
  const left = numericOperand(leftItem, what);
  const right = numericOperand(rightItem, what);
  const type: NumericType =
    left.type === "double" || right.type === "double"
      ? "double"
      : operator === "div" ||
          left.type === "decimal" ||
          right.type === "decimal"
        ? "decimal"
        : "integer";
  const divisionByZero = (): never => {
    throw new XPathDynamicError("FOAR0001", "division by zero");
  };
  switch (operator) {
    case "+":
      return [numeric(type, left.value + right.value)];
    case "-":
      return [numeric(type, left.value - right.value)];
    case "*":
      return [numeric(type, left.value * right.value)];
    case "div":
      if (type !== "double" && right.value === 0) return divisionByZero();
      return [numeric(type, left.value / right.value)];
    case "mod":
      if (type !== "double" && right.value === 0) return divisionByZero();
      return [numeric(type, left.value % right.value)];
    case "idiv": {
      if (right.value === 0) return divisionByZero();
      const quotient = Math.trunc(left.value / right.value);
      if (!Number.isFinite(quotient))
        throw new XPathDynamicError("FOAR0002", "integer division overflow");
      return [numeric("integer", quotient)];
    }
  }
};

// ---------------------------------------------------------------------------------------------
// XML Schema regular expressions (fn:matches) translated to JavaScript.

const REGEX_CACHE = new Map<string, RegExp>();
const JS_SYNTAX_CHARACTERS = "^$\\.*+?()[]{}|/";
const XSD_SINGLE_ESCAPES = "nrt\\|.?*+(){}-[]^$";

/** One escape: the JavaScript text for it and how many pattern characters it used. */
const translateEscape = (
  next: string | undefined,
  inClass: boolean
): string => {
  switch (next) {
    case "n":
      return "\\n";
    case "r":
      return "\\r";
    case "t":
      return "\\t";
    // XML Schema's \s is four characters; JavaScript's would add Unicode spaces.
    case "s":
      return inClass ? " \\t\\n\\r" : "[ \\t\\n\\r]";
    case "S":
      if (inClass)
        throw new XPathUnsupportedError("\\S inside a character class");
      return "[^ \\t\\n\\r]";
    // XML Schema's \d is any Unicode decimal digit.
    case "d":
      return "\\p{Nd}";
    case "D":
      return "\\P{Nd}";
  }
  if (next !== undefined && XSD_SINGLE_ESCAPES.includes(next)) {
    if (next === "-") return inClass ? "\\-" : "-";
    return JS_SYNTAX_CHARACTERS.includes(next) ? `\\${next}` : next;
  }
  throw new XPathUnsupportedError(
    `the regular expression escape '\\${next ?? ""}'`
  );
};

const classLiteral = (character: string): string =>
  "\\]^-[".includes(character) ? `\\${character}` : character;

const translateRegex = (pattern: string): RegExp => {
  const cached = REGEX_CACHE.get(pattern);
  if (cached !== undefined) return cached;
  const characters = Array.from(pattern);
  let result = "";
  let index = 0;
  while (index < characters.length) {
    const character = characters[index] ?? "";
    if (character === "\\") {
      result += translateEscape(characters[index + 1], false);
      index += 2;
    } else if (character === "[") {
      index++;
      let body = "";
      if (characters[index] === "^") {
        body += "^";
        index++;
      }
      let first = true;
      while (
        index < characters.length &&
        (characters[index] !== "]" || first)
      ) {
        const member = characters[index] ?? "";
        if (member === "\\") {
          body += translateEscape(characters[index + 1], true);
          index += 2;
        } else if (member === "-" && characters[index + 1] === "[") {
          throw new XPathUnsupportedError("character class subtraction");
        } else if (
          member === "-" &&
          !first &&
          characters[index + 1] !== "]" &&
          characters[index + 1] !== undefined
        ) {
          body += "-";
          index++;
        } else {
          body += classLiteral(member);
          index++;
        }
        first = false;
      }
      if (characters[index] !== "]")
        throw new XPathSyntaxError(`unclosed character class in /${pattern}/`);
      result += `[${body}]`;
      index++;
    } else if (character === ".") {
      // Without the s flag, XML Schema's '.' excludes only line feed and carriage return.
      result += "[^\\n\\r]";
      index++;
    } else if (character === "(" && characters[index + 1] === "?") {
      throw new XPathUnsupportedError(`'(?' groups in /${pattern}/`);
    } else if ("^$|()*+?{}".includes(character)) {
      result += character;
      index++;
    } else if (character === "]") {
      throw new XPathSyntaxError(`unescaped ']' in /${pattern}/`);
    } else {
      result += JS_SYNTAX_CHARACTERS.includes(character)
        ? `\\${character}`
        : character;
      index++;
    }
  }
  let compiled: RegExp;
  try {
    compiled = new RegExp(result, "u");
  } catch (error) {
    throw new XPathUnsupportedError(
      `the regular expression /${pattern}/ (${error instanceof Error ? error.message : String(error)})`
    );
  }
  REGEX_CACHE.set(pattern, compiled);
  return compiled;
};

// ---------------------------------------------------------------------------------------------
// The syntax tree.

type Axis =
  | "child"
  | "descendant"
  | "descendant-or-self"
  | "self"
  | "parent"
  | "ancestor"
  | "ancestor-or-self"
  | "following-sibling"
  | "preceding-sibling"
  | "following"
  | "preceding"
  | "attribute"
  | "namespace";

const AXES: ReadonlySet<string> = new Set<Axis>([
  "child",
  "descendant",
  "descendant-or-self",
  "self",
  "parent",
  "ancestor",
  "ancestor-or-self",
  "following-sibling",
  "preceding-sibling",
  "following",
  "preceding",
  "attribute",
  "namespace",
]);
const REVERSE_AXES: ReadonlySet<Axis> = new Set<Axis>([
  "parent",
  "ancestor",
  "ancestor-or-self",
  "preceding-sibling",
  "preceding",
]);

type NodeTest =
  | {
      readonly kind: "name";
      /** null matches any namespace ("*:local"). */
      readonly namespaceUri: string | null;
      /** null matches any local name ("*", "prefix:*"). */
      readonly localName: string | null;
    }
  | { readonly kind: "node" | "text" | "comment" }
  | { readonly kind: "processing-instruction"; readonly target: string | null };

type Step =
  | {
      readonly kind: "axis";
      readonly axis: Axis;
      readonly test: NodeTest;
      readonly predicates: readonly Expr[];
    }
  | { readonly kind: "expression"; readonly expression: Expr };

type XPathFunction = {
  readonly minArity: number;
  readonly maxArity: number;
  readonly call: (args: readonly XPathValue[], context: Context) => XPathValue;
};

type Expr =
  | { readonly kind: "literal"; readonly value: XPathAtomic }
  | { readonly kind: "sequence"; readonly items: readonly Expr[] }
  | { readonly kind: "variable"; readonly name: string }
  | { readonly kind: "context-item" }
  | {
      readonly kind: "logical";
      readonly operator: "or" | "and";
      readonly left: Expr;
      readonly right: Expr;
    }
  | {
      readonly kind: "general-comparison";
      readonly operator: GeneralOperator;
      readonly left: Expr;
      readonly right: Expr;
    }
  | {
      readonly kind: "value-comparison";
      readonly operator: Comparator;
      readonly left: Expr;
      readonly right: Expr;
    }
  | {
      readonly kind: "arithmetic";
      readonly operator: ArithmeticOperator;
      readonly left: Expr;
      readonly right: Expr;
    }
  | {
      readonly kind: "unary";
      readonly negative: boolean;
      readonly operand: Expr;
    }
  | { readonly kind: "union"; readonly left: Expr; readonly right: Expr }
  | {
      readonly kind: "cast";
      readonly castable: boolean;
      readonly operand: Expr;
      readonly target: AtomicTypeName;
      readonly allowEmpty: boolean;
    }
  | {
      readonly kind: "call";
      readonly name: string;
      readonly function: XPathFunction;
      readonly args: readonly Expr[];
    }
  | {
      readonly kind: "path";
      readonly absolute: boolean;
      readonly steps: readonly Step[];
      /** Absolute and free of variables: one result per document, so it is cached. */
      readonly contextFree: boolean;
    }
  | {
      readonly kind: "filter";
      readonly primary: Expr;
      readonly predicates: readonly Expr[];
    };

type CompiledXPath = {
  readonly source: string;
  readonly expression: Expr;
  /** Every variable the expression reads, for the schematron's static check. */
  readonly variables: ReadonlySet<string>;
};

// ---------------------------------------------------------------------------------------------
// Functions.

const contextItemOf = (context: Context, what: string): XPathItem => {
  if (context.item === null)
    throw new XPathDynamicError("XPDY0002", `${what} needs a context item`);
  return context.item;
};

const contextNodeOf = (context: Context, what: string): XPathNode => {
  const item = contextItemOf(context, what);
  if (!isNode(item))
    throw new XPathDynamicError("XPTY0020", `${what} needs a context node`);
  return item;
};

/** An argument typed `xs:string?`: empty is "", untypedAtomic is cast. */
const stringArgument = (
  value: XPathValue | undefined,
  functionName: string,
  position: number
): string => {
  const item = optionalAtomic(
    value ?? [],
    `argument ${position} of ${functionName}()`
  );
  if (item === null) return "";
  if (item.type === "string" || item.type === "untypedAtomic")
    return item.value;
  throw new XPathDynamicError(
    "XPTY0004",
    `argument ${position} of ${functionName}() must be a string, not xs:${item.type}`
  );
};

/** An argument typed `xs:double` (exactly one): untypedAtomic is cast. */
const doubleArgument = (
  value: XPathValue | undefined,
  functionName: string,
  position: number
): number => {
  const item = optionalAtomic(
    value ?? [],
    `argument ${position} of ${functionName}()`
  );
  if (item === null)
    throw new XPathDynamicError(
      "XPTY0004",
      `argument ${position} of ${functionName}() must not be empty`
    );
  return numericOperand(item, `${functionName}()`).value;
};

/** The string a 0/1-argument string function works on: its argument or the context item. */
const stringOrContext = (
  args: readonly XPathValue[],
  context: Context,
  functionName: string
): string =>
  args.length === 0
    ? itemToString(contextItemOf(context, `${functionName}()`))
    : stringArgument(args[0], functionName, 1);

/** The node of name() and local-name(): its argument or the context item. */
const nodeArgument = (
  args: readonly XPathValue[],
  context: Context,
  functionName: string
): XPathNode | null => {
  if (args.length === 0) return contextNodeOf(context, `${functionName}()`);
  const value = args[0] ?? [];
  if (value.length > 1) throw tooManyItems(`argument 1 of ${functionName}()`);
  const item = value[0];
  if (item === undefined) return null;
  if (!isNode(item))
    throw new XPathDynamicError(
      "XPTY0004",
      `argument 1 of ${functionName}() must be a node`
    );
  return item;
};

/** fn:substring's rounding rules, on code points. */
const substring = (
  text: string,
  start: number,
  length: number | null
): string => {
  const characters = Array.from(text);
  const first = Math.round(start);
  const end =
    length === null ? Number.POSITIVE_INFINITY : first + Math.round(length);
  return characters
    .filter((_, index) => index + 1 >= first && index + 1 < end)
    .join("");
};

const translate = (text: string, map: string, replacement: string): string => {
  const from = Array.from(map);
  const to = Array.from(replacement);
  return Array.from(text)
    .map((character) => {
      const index = from.indexOf(character);
      return index === -1 ? character : (to[index] ?? "");
    })
    .join("");
};

const nameOf = (node: XPathNode, local: boolean): string => {
  switch (node.kind) {
    case "element":
    case "attribute":
      return local ? node.localName : qualifiedName(node);
    case "processing-instruction":
      return node.target;
    case "namespace":
      return node.prefix;
    default:
      return "";
  }
};

const fn = (
  minArity: number,
  maxArity: number,
  call: XPathFunction["call"]
): XPathFunction => ({ minArity, maxArity, call });

const castFunction = (target: AtomicTypeName): XPathFunction =>
  fn(1, 1, ([value]) => {
    const item = optionalAtomic(value ?? [], `the argument of xs:${target}()`);
    return item === null ? [] : [castAtomic(item, target)];
  });

/** The functions the UBL-TR schematron calls, and a few trivially related ones. */
const FUNCTIONS: ReadonlyMap<string, XPathFunction> = new Map([
  [
    `{${FN_NAMESPACE}}not`,
    fn(1, 1, ([value]) => [booleanItem(!effectiveBooleanValue(value ?? []))]),
  ],
  [
    `{${FN_NAMESPACE}}boolean`,
    fn(1, 1, ([value]) => [booleanItem(effectiveBooleanValue(value ?? []))]),
  ],
  [`{${FN_NAMESPACE}}true`, fn(0, 0, () => [booleanItem(true)])],
  [`{${FN_NAMESPACE}}false`, fn(0, 0, () => [booleanItem(false)])],
  [
    `{${FN_NAMESPACE}}count`,
    fn(1, 1, ([value]) => [numeric("integer", (value ?? []).length)]),
  ],
  [
    `{${FN_NAMESPACE}}exists`,
    fn(1, 1, ([value]) => [booleanItem((value ?? []).length > 0)]),
  ],
  [
    `{${FN_NAMESPACE}}empty`,
    fn(1, 1, ([value]) => [booleanItem((value ?? []).length === 0)]),
  ],
  [
    `{${FN_NAMESPACE}}string`,
    fn(0, 1, (args, context) => {
      if (args.length === 0)
        return [stringItem(itemToString(contextItemOf(context, "string()")))];
      const value = args[0] ?? [];
      if (value.length > 1) throw tooManyItems("argument 1 of string()");
      const item = value[0];
      return [stringItem(item === undefined ? "" : itemToString(item))];
    }),
  ],
  [
    `{${FN_NAMESPACE}}normalize-space`,
    fn(0, 1, (args, context) => [
      stringItem(
        collapseWhitespace(stringOrContext(args, context, "normalize-space"))
      ),
    ]),
  ],
  [
    `{${FN_NAMESPACE}}string-length`,
    fn(0, 1, (args, context) => [
      numeric(
        "integer",
        Array.from(stringOrContext(args, context, "string-length")).length
      ),
    ]),
  ],
  [
    `{${FN_NAMESPACE}}contains`,
    fn(2, 2, ([text, part]) => [
      booleanItem(
        stringArgument(text, "contains", 1).includes(
          stringArgument(part, "contains", 2)
        )
      ),
    ]),
  ],
  [
    `{${FN_NAMESPACE}}starts-with`,
    fn(2, 2, ([text, prefix]) => [
      booleanItem(
        stringArgument(text, "starts-with", 1).startsWith(
          stringArgument(prefix, "starts-with", 2)
        )
      ),
    ]),
  ],
  [
    `{${FN_NAMESPACE}}concat`,
    fn(2, Number.POSITIVE_INFINITY, (args) => [
      stringItem(
        args
          .map((value, index) => {
            const item = optionalAtomic(
              value,
              `argument ${index + 1} of concat()`
            );
            return item === null ? "" : atomicToString(item);
          })
          .join("")
      ),
    ]),
  ],
  [
    `{${FN_NAMESPACE}}substring`,
    fn(2, 3, ([text, start, length]) => [
      stringItem(
        substring(
          stringArgument(text, "substring", 1),
          doubleArgument(start, "substring", 2),
          length === undefined ? null : doubleArgument(length, "substring", 3)
        )
      ),
    ]),
  ],
  [
    `{${FN_NAMESPACE}}translate`,
    fn(3, 3, ([text, map, replacement]) => [
      stringItem(
        translate(
          stringArgument(text, "translate", 1),
          stringArgument(map, "translate", 2),
          stringArgument(replacement, "translate", 3)
        )
      ),
    ]),
  ],
  [
    `{${FN_NAMESPACE}}matches`,
    fn(2, 2, ([text, pattern]) => {
      if ((pattern ?? []).length !== 1)
        throw new XPathDynamicError(
          "XPTY0004",
          "the pattern of matches() must be one string"
        );
      return [
        booleanItem(
          translateRegex(stringArgument(pattern, "matches", 2)).test(
            stringArgument(text, "matches", 1)
          )
        ),
      ];
    }),
  ],
  [
    `{${FN_NAMESPACE}}number`,
    fn(0, 1, (args, context) => {
      const item =
        args.length === 0
          ? (atomize([contextItemOf(context, "number()")])[0] ?? null)
          : optionalAtomic(args[0] ?? [], "argument 1 of number()");
      if (item === null) return [numeric("double", Number.NaN)];
      if (isNumeric(item)) return [numeric("double", item.value)];
      if (item.type === "boolean")
        return [numeric("double", item.value ? 1 : 0)];
      if (item.type === "string" || item.type === "untypedAtomic")
        return [
          numeric(
            "double",
            parseXsdDouble(collapseWhitespace(item.value)) ?? Number.NaN
          ),
        ];
      return [numeric("double", Number.NaN)];
    }),
  ],
  [
    `{${FN_NAMESPACE}}name`,
    fn(0, 1, (args, context) => {
      const node = nodeArgument(args, context, "name");
      return [stringItem(node === null ? "" : nameOf(node, false))];
    }),
  ],
  [
    `{${FN_NAMESPACE}}local-name`,
    fn(0, 1, (args, context) => {
      const node = nodeArgument(args, context, "local-name");
      return [stringItem(node === null ? "" : nameOf(node, true))];
    }),
  ],
  [
    `{${FN_NAMESPACE}}current-date`,
    fn(0, 0, (_args, context) => [
      { type: "date", value: context.environment.currentDate },
    ]),
  ],
  [`{${XSD_NAMESPACE}}date`, castFunction("date")],
  [`{${XSD_NAMESPACE}}time`, castFunction("time")],
  [`{${XSD_NAMESPACE}}dateTime`, castFunction("dateTime")],
  [`{${XSD_NAMESPACE}}string`, castFunction("string")],
  [`{${XSD_NAMESPACE}}decimal`, castFunction("decimal")],
  [`{${XSD_NAMESPACE}}integer`, castFunction("integer")],
  [`{${XSD_NAMESPACE}}double`, castFunction("double")],
  [`{${XSD_NAMESPACE}}boolean`, castFunction("boolean")],
]);

/** The atomic types `cast as` and `castable as` accept. */
const CAST_TARGETS: ReadonlySet<string> = new Set<AtomicTypeName>([
  "date",
  "time",
  "dateTime",
  "string",
  "untypedAtomic",
  "decimal",
  "integer",
  "double",
  "boolean",
]);

// ---------------------------------------------------------------------------------------------
// Tokenizer and parser.

type Token = {
  readonly kind: "name" | "string" | "number" | "symbol" | "end";
  readonly value: string;
  readonly position: number;
};

const NUMBER_TOKEN = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const TWO_CHARACTER_SYMBOLS: ReadonlySet<string> = new Set([
  "//",
  "!=",
  "<=",
  ">=",
  "<<",
  ">>",
  "::",
  "..",
]);
const ONE_CHARACTER_SYMBOLS = "()[],@$/|+-*=<>.?";

const tokenize = (source: string): Token[] => {
  const tokens: Token[] = [];
  let position = 0;
  const error = (message: string): XPathSyntaxError =>
    new XPathSyntaxError(`${message} at offset ${position} in: ${source}`);
  while (position < source.length) {
    const character = source[position] ?? "";
    if (" \t\n\r".includes(character)) {
      position++;
      continue;
    }
    if (source.startsWith("(:", position)) {
      // XPath 2.0 comments nest.
      let depth = 0;
      do {
        if (source.startsWith("(:", position)) {
          depth++;
          position += 2;
        } else if (source.startsWith(":)", position)) {
          depth--;
          position += 2;
        } else if (position >= source.length) throw error("unclosed comment");
        else position++;
      } while (depth > 0);
      continue;
    }
    if (character === "'" || character === '"') {
      let value = "";
      let cursor = position + 1;
      for (;;) {
        const close = source.indexOf(character, cursor);
        if (close === -1) throw error("unterminated string literal");
        value += source.slice(cursor, close);
        cursor = close + 1;
        // A doubled delimiter stands for one.
        if (source[cursor] !== character) break;
        value += character;
        cursor++;
      }
      tokens.push({ kind: "string", value, position });
      position = cursor;
      continue;
    }
    NUMBER_TOKEN.lastIndex = position;
    const number = NUMBER_TOKEN.exec(source);
    if (number !== null) {
      tokens.push({ kind: "number", value: number[0], position });
      position = NUMBER_TOKEN.lastIndex;
      continue;
    }
    const pair = source.slice(position, position + 2);
    if (TWO_CHARACTER_SYMBOLS.has(pair)) {
      tokens.push({ kind: "symbol", value: pair, position });
      position += 2;
      continue;
    }
    if (character === "*" && source[position + 1] === ":") {
      const localEnd = ncNameEnd(source, position + 2);
      if (localEnd > position + 2) {
        tokens.push({
          kind: "name",
          value: source.slice(position, localEnd),
          position,
        });
        position = localEnd;
        continue;
      }
    }
    if (ONE_CHARACTER_SYMBOLS.includes(character)) {
      tokens.push({ kind: "symbol", value: character, position });
      position++;
      continue;
    }
    let end = ncNameEnd(source, position);
    if (end === position) throw error(`unexpected character '${character}'`);
    // A colon joins a prefix to a local name or '*', unless it starts an axis's '::'.
    if (source[end] === ":" && source[end + 1] !== ":") {
      const localEnd =
        source[end + 1] === "*" ? end + 2 : ncNameEnd(source, end + 1);
      if (localEnd === end + 1)
        throw error(`incomplete name '${source.slice(position, end)}:'`);
      end = localEnd;
    }
    tokens.push({ kind: "name", value: source.slice(position, end), position });
    position = end;
  }
  tokens.push({ kind: "end", value: "", position });
  return tokens;
};

const KIND_TESTS: ReadonlySet<string> = new Set([
  "node",
  "text",
  "comment",
  "processing-instruction",
]);
const UNSUPPORTED_KIND_TESTS: ReadonlySet<string> = new Set([
  "element",
  "attribute",
  "document-node",
  "schema-element",
  "schema-attribute",
  "item",
  "empty-sequence",
  "typeswitch",
]);

const DESCENDANT_OR_SELF_NODE: Step = {
  kind: "axis",
  axis: "descendant-or-self",
  test: { kind: "node" },
  predicates: [],
};

const usesVariables = (expression: Expr): boolean => {
  switch (expression.kind) {
    case "variable":
      return true;
    case "literal":
    case "context-item":
      return false;
    case "sequence":
      return expression.items.some(usesVariables);
    case "logical":
    case "general-comparison":
    case "value-comparison":
    case "arithmetic":
    case "union":
      return usesVariables(expression.left) || usesVariables(expression.right);
    case "unary":
    case "cast":
      return usesVariables(expression.operand);
    case "call":
      return expression.args.some(usesVariables);
    case "filter":
      return (
        usesVariables(expression.primary) ||
        expression.predicates.some(usesVariables)
      );
    case "path":
      return expression.steps.some((step) =>
        step.kind === "axis"
          ? step.predicates.some(usesVariables)
          : usesVariables(step.expression)
      );
  }
};

/**
 * Builds a path, folding `descendant-or-self::node()/child::x` (what `//x` abbreviates) into
 * `descendant::x` when the child step has no predicate, where the two mean the same.
 */
const makePath = (absolute: boolean, input: readonly Step[]): Expr => {
  const steps: Step[] = [];
  for (const step of input) {
    const previous = steps.at(-1);
    if (
      previous === DESCENDANT_OR_SELF_NODE &&
      step.kind === "axis" &&
      step.axis === "child" &&
      step.predicates.length === 0
    )
      steps[steps.length - 1] = { ...step, axis: "descendant" };
    else steps.push(step);
  }
  const path = { kind: "path" as const, absolute, steps, contextFree: false };
  return { ...path, contextFree: absolute && !usesVariables(path) };
};

const collectVariables = (expression: Expr, names: Set<string>): void => {
  switch (expression.kind) {
    case "variable":
      names.add(expression.name);
      return;
    case "literal":
    case "context-item":
      return;
    case "sequence":
      expression.items.forEach((item) => collectVariables(item, names));
      return;
    case "logical":
    case "general-comparison":
    case "value-comparison":
    case "arithmetic":
    case "union":
      collectVariables(expression.left, names);
      collectVariables(expression.right, names);
      return;
    case "unary":
    case "cast":
      collectVariables(expression.operand, names);
      return;
    case "call":
      expression.args.forEach((arg) => collectVariables(arg, names));
      return;
    case "filter":
      collectVariables(expression.primary, names);
      expression.predicates.forEach((predicate) =>
        collectVariables(predicate, names)
      );
      return;
    case "path":
      for (const step of expression.steps)
        if (step.kind === "axis")
          step.predicates.forEach((predicate) =>
            collectVariables(predicate, names)
          );
        else collectVariables(step.expression, names);
  }
};

/** Prefixes every expression may use without a declaration, as an XSLT stylesheet has them. */
const BUILT_IN_PREFIXES: ReadonlyMap<string, string> = new Map([
  ["xs", XSD_NAMESPACE],
  ["fn", FN_NAMESPACE],
  ["xml", XML_NAMESPACE],
]);

const parse = (source: string, namespaces: XmlNamespaces): Expr => {
  const tokens = tokenize(source);
  let index = 0;
  const END: Token = { kind: "end", value: "", position: source.length };
  const peek = (offset = 0): Token => tokens[index + offset] ?? END;
  const advance = (): Token => {
    const token = peek();
    index++;
    return token;
  };
  const isSymbol = (value: string, offset = 0): boolean => {
    const token = peek(offset);
    return token.kind === "symbol" && token.value === value;
  };
  const isName = (value: string, offset = 0): boolean => {
    const token = peek(offset);
    return token.kind === "name" && token.value === value;
  };
  const syntaxError = (message: string): XPathSyntaxError =>
    new XPathSyntaxError(
      `${message} at offset ${peek().position} in: ${source}`
    );
  const unsupported = (what: string): XPathUnsupportedError =>
    new XPathUnsupportedError(`${what} in: ${source}`);
  const expectSymbol = (value: string): void => {
    if (!isSymbol(value)) throw syntaxError(`'${value}' expected`);
    advance();
  };
  const resolvePrefix = (prefix: string): string => {
    const uri = namespaces.get(prefix) ?? BUILT_IN_PREFIXES.get(prefix);
    if (uri === undefined)
      throw syntaxError(`the prefix '${prefix}' is not declared`);
    return uri;
  };
  const splitQName = (name: string): readonly [string, string] => {
    const colon = name.indexOf(":");
    return colon === -1
      ? ["", name]
      : [name.slice(0, colon), name.slice(colon + 1)];
  };

  const parseExpr = (): Expr => {
    const items = [parseExprSingle()];
    while (isSymbol(",")) {
      advance();
      items.push(parseExprSingle());
    }
    return items.length === 1 && items[0] !== undefined
      ? items[0]
      : { kind: "sequence", items };
  };

  const parseExprSingle = (): Expr => {
    const token = peek();
    if (
      token.kind === "name" &&
      ["for", "some", "every"].includes(token.value) &&
      isSymbol("$", 1)
    )
      throw unsupported(`'${token.value}' expressions`);
    if (isName("if") && isSymbol("(", 1)) throw unsupported("'if' expressions");
    return parseOr();
  };

  const parseOr = (): Expr => {
    let left = parseAnd();
    while (isName("or")) {
      advance();
      left = { kind: "logical", operator: "or", left, right: parseAnd() };
    }
    return left;
  };

  const parseAnd = (): Expr => {
    let left = parseComparison();
    while (isName("and")) {
      advance();
      left = {
        kind: "logical",
        operator: "and",
        left,
        right: parseComparison(),
      };
    }
    return left;
  };

  const parseComparison = (): Expr => {
    const left = parseRange();
    const token = peek();
    if (token.kind === "symbol" && GENERAL_COMPARATORS.has(token.value)) {
      advance();
      return {
        kind: "general-comparison",
        operator: token.value as GeneralOperator,
        left,
        right: parseRange(),
      };
    }
    if (token.kind === "name" && VALUE_COMPARATORS.has(token.value)) {
      advance();
      return {
        kind: "value-comparison",
        operator: token.value as Comparator,
        left,
        right: parseRange(),
      };
    }
    if (isSymbol("<<") || isSymbol(">>") || isName("is"))
      throw unsupported("node comparisons");
    return left;
  };

  const parseRange = (): Expr => {
    const left = parseAdditive();
    if (isName("to")) throw unsupported("range expressions");
    return left;
  };

  const parseAdditive = (): Expr => {
    let left = parseMultiplicative();
    while (isSymbol("+") || isSymbol("-")) {
      const operator = advance().value as ArithmeticOperator;
      left = {
        kind: "arithmetic",
        operator,
        left,
        right: parseMultiplicative(),
      };
    }
    return left;
  };

  const parseMultiplicative = (): Expr => {
    let left = parseUnion();
    for (;;) {
      let operator: ArithmeticOperator;
      if (isSymbol("*")) operator = "*";
      else if (isName("div") || isName("idiv") || isName("mod"))
        operator = peek().value as ArithmeticOperator;
      else return left;
      advance();
      left = { kind: "arithmetic", operator, left, right: parseUnion() };
    }
  };

  const parseUnion = (): Expr => {
    let left = parseIntersect();
    while (isSymbol("|") || isName("union")) {
      advance();
      left = { kind: "union", left, right: parseIntersect() };
    }
    return left;
  };

  const parseIntersect = (): Expr => {
    const left = parseTypeOperators();
    if (isName("intersect") || isName("except"))
      throw unsupported(`'${peek().value}' expressions`);
    return left;
  };

  const parseTypeOperators = (): Expr => {
    const operand = parseCastable();
    if (isName("instance") && isName("of", 1))
      throw unsupported("'instance of' expressions");
    if (isName("treat") && isName("as", 1))
      throw unsupported("'treat as' expressions");
    return operand;
  };

  const parseSingleType = (): {
    target: AtomicTypeName;
    allowEmpty: boolean;
  } => {
    const token = advance();
    if (token.kind !== "name") throw syntaxError("a type name expected");
    const [prefix, local] = splitQName(token.value);
    if (resolvePrefix(prefix) !== XSD_NAMESPACE || !CAST_TARGETS.has(local))
      throw unsupported(`casting to ${token.value}`);
    const allowEmpty = isSymbol("?");
    if (allowEmpty) advance();
    return { target: local as AtomicTypeName, allowEmpty };
  };

  const parseCastable = (): Expr => {
    const operand = parseCast();
    if (!(isName("castable") && isName("as", 1))) return operand;
    advance();
    advance();
    return { kind: "cast", castable: true, operand, ...parseSingleType() };
  };

  const parseCast = (): Expr => {
    const operand = parseUnary();
    if (!(isName("cast") && isName("as", 1))) return operand;
    advance();
    advance();
    return { kind: "cast", castable: false, operand, ...parseSingleType() };
  };

  const parseUnary = (): Expr => {
    let signs = 0;
    let negative = false;
    while (isSymbol("-") || isSymbol("+")) {
      if (advance().value === "-") negative = !negative;
      signs++;
    }
    const operand = parsePath();
    return signs === 0 ? operand : { kind: "unary", negative, operand };
  };

  const startsStep = (): boolean => {
    const token = peek();
    if (
      token.kind === "name" ||
      token.kind === "string" ||
      token.kind === "number"
    )
      return true;
    return (
      token.kind === "symbol" &&
      ["(", "@", ".", "..", "*", "$"].includes(token.value)
    );
  };

  const parsePath = (): Expr => {
    if (isSymbol("/")) {
      advance();
      return makePath(true, startsStep() ? parseRelativeSteps() : []);
    }
    if (isSymbol("//")) {
      advance();
      return makePath(true, [DESCENDANT_OR_SELF_NODE, ...parseRelativeSteps()]);
    }
    const steps = parseRelativeSteps();
    const [only] = steps;
    if (steps.length === 1 && only?.kind === "expression")
      return only.expression;
    return makePath(false, steps);
  };

  const parseRelativeSteps = (): Step[] => {
    const steps = [parseStep()];
    for (;;) {
      if (isSymbol("/")) {
        advance();
        steps.push(parseStep());
      } else if (isSymbol("//")) {
        advance();
        steps.push(DESCENDANT_OR_SELF_NODE, parseStep());
      } else return steps;
    }
  };

  const parsePredicates = (): Expr[] => {
    const predicates: Expr[] = [];
    while (isSymbol("[")) {
      advance();
      predicates.push(parseExpr());
      expectSymbol("]");
    }
    return predicates;
  };

  const expressionStep = (expression: Expr): Step => {
    const predicates = parsePredicates();
    return {
      kind: "expression",
      expression:
        predicates.length === 0
          ? expression
          : { kind: "filter", primary: expression, predicates },
    };
  };

  const axisStep = (axis: Axis): Step => {
    const test = parseNodeTest(axis);
    return { kind: "axis", axis, test, predicates: parsePredicates() };
  };

  const parseNodeTest = (axis: Axis): NodeTest => {
    const token = advance();
    if (token.kind === "symbol" && token.value === "*")
      return { kind: "name", namespaceUri: null, localName: null };
    if (token.kind !== "name") throw syntaxError("a node test expected");
    if (isSymbol("(")) {
      if (UNSUPPORTED_KIND_TESTS.has(token.value))
        throw unsupported(`the kind test ${token.value}()`);
      if (!KIND_TESTS.has(token.value))
        throw syntaxError(`'${token.value}' is not a node test`);
      advance();
      let target: string | null = null;
      if (token.value === "processing-instruction" && !isSymbol(")")) {
        const argument = advance();
        if (argument.kind !== "name" && argument.kind !== "string")
          throw syntaxError("a processing-instruction target expected");
        target = argument.value;
      }
      expectSymbol(")");
      return token.value === "processing-instruction"
        ? { kind: "processing-instruction", target }
        : { kind: token.value as "node" | "text" | "comment" };
    }
    if (token.value.startsWith("*:"))
      return {
        kind: "name",
        namespaceUri: null,
        localName: token.value.slice(2),
      };
    const [prefix, local] = splitQName(token.value);
    // Unprefixed names are in no namespace: the ISO skeleton sets no default namespace, and
    // namespace nodes are named by their prefix alone.
    const namespaceUri =
      prefix === "" || axis === "namespace" ? "" : resolvePrefix(prefix);
    if (axis === "namespace" && prefix !== "")
      throw syntaxError("a namespace node test has no prefix");
    return {
      kind: "name",
      namespaceUri,
      localName: local === "*" ? null : local,
    };
  };

  const parseFunctionCall = (name: string): Expr => {
    const [prefix, local] = splitQName(name);
    const uri = prefix === "" ? FN_NAMESPACE : resolvePrefix(prefix);
    expectSymbol("(");
    const args: Expr[] = [];
    if (!isSymbol(")")) {
      args.push(parseExprSingle());
      while (isSymbol(",")) {
        advance();
        args.push(parseExprSingle());
      }
    }
    expectSymbol(")");
    const definition = FUNCTIONS.get(`{${uri}}${local}`);
    if (definition === undefined) throw unsupported(`the function ${name}()`);
    if (args.length < definition.minArity || args.length > definition.maxArity)
      throw syntaxError(`${name}() does not take ${args.length} arguments`);
    // A literal pattern is translated now, so an unsupported construct fails the load.
    const [, pattern] = args;
    if (
      uri === FN_NAMESPACE &&
      local === "matches" &&
      pattern?.kind === "literal" &&
      pattern.value.type === "string"
    )
      translateRegex(pattern.value.value);
    return { kind: "call", name, function: definition, args };
  };

  const parseStep = (): Step => {
    const token = peek();
    if (token.kind === "string") {
      advance();
      return expressionStep({
        kind: "literal",
        value: stringItem(token.value),
      });
    }
    if (token.kind === "number") {
      advance();
      const type: NumericType = /[eE]/.test(token.value)
        ? "double"
        : token.value.includes(".")
          ? "decimal"
          : "integer";
      return expressionStep({
        kind: "literal",
        value: numeric(type, Number(token.value)),
      });
    }
    if (token.kind === "symbol") {
      switch (token.value) {
        case "..":
          advance();
          return {
            kind: "axis",
            axis: "parent",
            test: { kind: "node" },
            predicates: parsePredicates(),
          };
        case ".":
          advance();
          return expressionStep({ kind: "context-item" });
        case "@":
          advance();
          return axisStep("attribute");
        case "*":
          return axisStep("child");
        case "$": {
          advance();
          const name = advance();
          if (name.kind !== "name")
            throw syntaxError("a variable name expected");
          return expressionStep({ kind: "variable", name: name.value });
        }
        case "(": {
          advance();
          if (isSymbol(")")) {
            advance();
            return expressionStep({ kind: "sequence", items: [] });
          }
          const inner = parseExpr();
          expectSymbol(")");
          return expressionStep(inner);
        }
      }
      throw syntaxError(`unexpected '${token.value}'`);
    }
    if (token.kind === "name") {
      if (isSymbol("::", 1)) {
        if (!AXES.has(token.value))
          throw syntaxError(`'${token.value}' is not an axis`);
        advance();
        advance();
        return axisStep(token.value as Axis);
      }
      if (isSymbol("(", 1)) {
        if (
          KIND_TESTS.has(token.value) ||
          UNSUPPORTED_KIND_TESTS.has(token.value)
        )
          return axisStep("child");
        advance();
        return expressionStep(parseFunctionCall(token.value));
      }
      return axisStep("child");
    }
    throw syntaxError("unexpected end of expression");
  };

  const expression = parseExpr();
  if (peek().kind !== "end") throw syntaxError(`unexpected '${peek().value}'`);
  return expression;
};

/**
 * Compiles an expression; the namespace map binds the prefixes it uses (`sch:ns` in a
 * schematron). Syntax errors, undeclared prefixes and unsupported constructs all throw here.
 */
const compileXPath = (
  source: string,
  namespaces: XmlNamespaces
): CompiledXPath => {
  const expression = parse(source, namespaces);
  const variables = new Set<string>();
  collectVariables(expression, variables);
  return { source, expression, variables };
};

/**
 * Compiles an XSLT match pattern (a schematron rule context): a union of paths that only use
 * the child and attribute axes and `//`. A relative pattern matches a node when the path
 * selects it from some ancestor, the same as selecting it with `//` before the path from the
 * root, which is how it is compiled.
 */
const compileMatchPattern = (
  source: string,
  namespaces: XmlNamespaces
): CompiledXPath => {
  const compiled = compileXPath(source, namespaces);
  const root = (expression: Expr): Expr => {
    if (expression.kind === "union")
      return {
        kind: "union",
        left: root(expression.left),
        right: root(expression.right),
      };
    if (expression.kind !== "path")
      throw new XPathUnsupportedError(`the match pattern '${source}'`);
    for (const step of expression.steps)
      if (
        step.kind !== "axis" ||
        !(
          step.axis === "child" ||
          step.axis === "attribute" ||
          step.axis === "descendant" ||
          step === DESCENDANT_OR_SELF_NODE
        )
      )
        throw new XPathUnsupportedError(`the match pattern '${source}'`);
    return expression.absolute
      ? expression
      : makePath(true, [DESCENDANT_OR_SELF_NODE, ...expression.steps]);
  };
  return { ...compiled, expression: root(compiled.expression) };
};

// ---------------------------------------------------------------------------------------------
// Evaluation.

const childNodes = (node: XPathNode): readonly XPathNode[] =>
  node.kind === "element" || node.kind === "document" ? node.children : [];

const appendDescendants = (node: XPathNode, into: XPathNode[]): void => {
  if (node.kind !== "element" && node.kind !== "document") return;
  for (const child of node.children) {
    into.push(child);
    appendDescendants(child, into);
  }
};

const namespaceNodes = (element: XmlElement): XPathNamespaceNode[] =>
  [...element.namespaces]
    .filter(([, uri]) => uri !== "")
    .map(([prefix, uri]) => ({
      kind: "namespace",
      prefix,
      uri,
      parent: element,
      // Namespace nodes come after their element and before its attributes.
      order: element.order + 0.5,
    }));

const siblingsOf = (node: XPathNode): readonly XPathNode[] =>
  node.kind === "attribute" ||
  node.kind === "namespace" ||
  node.kind === "document"
    ? []
    : node.parent.children;

/** The nodes of an axis, in axis order (reverse axes nearest first). */
const axisNodes = (axis: Axis, node: XPathNode): XPathNode[] => {
  switch (axis) {
    case "child":
      return [...childNodes(node)];
    case "attribute":
      return node.kind === "element" ? [...node.attributes] : [];
    case "namespace":
      return node.kind === "element" ? namespaceNodes(node) : [];
    case "self":
      return [node];
    case "parent":
      return node.parent === null ? [] : [node.parent];
    case "descendant":
    case "descendant-or-self": {
      const nodes: XPathNode[] = axis === "descendant" ? [] : [node];
      appendDescendants(node, nodes);
      return nodes;
    }
    case "ancestor":
    case "ancestor-or-self": {
      const nodes: XPathNode[] = axis === "ancestor" ? [] : [node];
      for (let parent = node.parent; parent !== null; parent = parent.parent)
        nodes.push(parent);
      return nodes;
    }
    case "following-sibling": {
      const siblings = siblingsOf(node);
      return siblings.slice(siblings.indexOf(node) + 1);
    }
    case "preceding-sibling": {
      const siblings = siblingsOf(node);
      return siblings.slice(0, Math.max(siblings.indexOf(node), 0)).reverse();
    }
    case "following": {
      const nodes: XPathNode[] = [];
      // An attribute's following nodes start with its element's content.
      let current: XPathNode = node;
      if (node.kind === "attribute" || node.kind === "namespace") {
        current = node.parent;
        appendDescendants(current, nodes);
      }
      for (let at: XPathNode = current; at.parent !== null; at = at.parent)
        for (const sibling of axisNodes("following-sibling", at)) {
          nodes.push(sibling);
          appendDescendants(sibling, nodes);
        }
      return nodes;
    }
    case "preceding": {
      const nodes: XPathNode[] = [];
      const start: XPathNode =
        node.kind === "attribute" || node.kind === "namespace"
          ? node.parent
          : node;
      for (let at: XPathNode = start; at.parent !== null; at = at.parent)
        for (const sibling of axisNodes("preceding-sibling", at)) {
          const subtree: XPathNode[] = [sibling];
          appendDescendants(sibling, subtree);
          nodes.push(...subtree.reverse());
        }
      return nodes;
    }
  }
};

const matchesNodeTest = (
  test: NodeTest,
  axis: Axis,
  node: XPathNode
): boolean => {
  switch (test.kind) {
    case "node":
      return true;
    case "text":
    case "comment":
      return node.kind === test.kind;
    case "processing-instruction":
      return (
        node.kind === "processing-instruction" &&
        (test.target === null || node.target === test.target)
      );
    case "name": {
      const principal =
        axis === "attribute"
          ? "attribute"
          : axis === "namespace"
            ? "namespace"
            : "element";
      if (node.kind !== principal) return false;
      if (node.kind === "namespace")
        return test.localName === null || test.localName === node.prefix;
      if (node.kind !== "element" && node.kind !== "attribute") return false;
      return (
        (test.localName === null || test.localName === node.localName) &&
        (test.namespaceUri === null || test.namespaceUri === node.namespaceUri)
      );
    }
  }
};

const inDocumentOrder = (nodes: readonly XPathNode[]): XPathNode[] =>
  [...new Set(nodes)].sort((a, b) => a.order - b.order);

const rootOf = (node: XPathNode): XmlDocument => {
  let top: XPathNode = node;
  while (top.parent !== null) top = top.parent;
  if (top.kind !== "document")
    throw new XPathDynamicError("XPDY0050", "the root is not a document node");
  return top;
};

const applyPredicates = (
  items: XPathValue,
  predicates: readonly Expr[],
  environment: XPathEnvironment
): XPathValue => {
  let current = items;
  for (const predicate of predicates) {
    const size = current.length;
    current = current.filter((item, index) => {
      const value = evaluate(predicate, {
        item,
        position: index + 1,
        size,
        environment,
      });
      const [first] = value;
      // A single number selects by position; anything else by its effective boolean value.
      if (
        value.length === 1 &&
        first !== undefined &&
        !isNode(first) &&
        isNumeric(first)
      )
        return first.value === index + 1;
      return effectiveBooleanValue(value);
    });
  }
  return current;
};

const evaluateStep = (step: Step, context: Context): XPathValue => {
  if (step.kind === "expression") return evaluate(step.expression, context);
  const node = contextNodeOf(context, `the step ${step.axis}::`);
  const nodes = axisNodes(step.axis, node).filter((candidate) =>
    matchesNodeTest(step.test, step.axis, candidate)
  );
  const selected = applyPredicates(nodes, step.predicates, context.environment);
  return REVERSE_AXES.has(step.axis) ? [...selected].reverse() : selected;
};

const evaluatePath = (
  path: Extract<Expr, { kind: "path" }>,
  context: Context
): XPathValue => {
  const environment = context.environment;
  if (path.contextFree) {
    const cached = environment.cache.get(path);
    if (cached !== undefined) return cached;
  }
  let current: XPathValue;
  let steps = path.steps;
  if (path.absolute) {
    current = [rootOf(contextNodeOf(context, "an absolute path"))];
  } else {
    const [first, ...rest] = steps;
    if (first === undefined) return [];
    current = evaluateStep(first, context);
    steps = rest;
    if (first.kind === "expression" && current.every(isNode))
      current = inDocumentOrder(current as XPathNode[]);
  }
  for (const step of steps) {
    const results: XPathItem[] = [];
    let atomics = 0;
    const size = current.length;
    current.forEach((item, index) => {
      if (!isNode(item))
        throw new XPathDynamicError(
          "XPTY0019",
          "a path step was applied to an atomic value"
        );
      for (const result of evaluateStep(step, {
        item,
        position: index + 1,
        size,
        environment,
      })) {
        if (!isNode(result)) atomics++;
        results.push(result);
      }
    });
    if (atomics > 0 && atomics < results.length)
      throw new XPathDynamicError(
        "XPTY0018",
        "a path step returned both nodes and atomic values"
      );
    current =
      atomics === 0 && (size > 1 || step.kind === "expression")
        ? inDocumentOrder(results as XPathNode[])
        : results;
  }
  if (path.contextFree) environment.cache.set(path, current);
  return current;
};

const evaluate = (expression: Expr, context: Context): XPathValue => {
  switch (expression.kind) {
    case "literal":
      return [expression.value];
    case "sequence":
      return expression.items.flatMap((item) => evaluate(item, context));
    case "variable":
      return context.environment.variable(expression.name);
    case "context-item":
      return [contextItemOf(context, "'.'")];
    case "logical": {
      const left = effectiveBooleanValue(evaluate(expression.left, context));
      if (expression.operator === "or" ? left : !left)
        return [booleanItem(left)];
      return [
        booleanItem(effectiveBooleanValue(evaluate(expression.right, context))),
      ];
    }
    case "general-comparison":
      return [
        booleanItem(
          generalCompare(
            expression.operator,
            evaluate(expression.left, context),
            evaluate(expression.right, context)
          )
        ),
      ];
    case "value-comparison":
      return valueCompare(
        expression.operator,
        evaluate(expression.left, context),
        evaluate(expression.right, context)
      );
    case "arithmetic":
      return arithmetic(
        expression.operator,
        evaluate(expression.left, context),
        evaluate(expression.right, context)
      );
    case "unary": {
      const item = optionalAtomic(
        evaluate(expression.operand, context),
        "the operand of a unary sign"
      );
      if (item === null) return [];
      const operand = numericOperand(item, "a unary sign");
      return [
        numeric(
          operand.type,
          expression.negative ? -operand.value : operand.value
        ),
      ];
    }
    case "union": {
      const items = [
        ...evaluate(expression.left, context),
        ...evaluate(expression.right, context),
      ];
      if (!items.every(isNode))
        throw new XPathDynamicError(
          "XPTY0004",
          "a union operand is not a sequence of nodes"
        );
      return inDocumentOrder(items as XPathNode[]);
    }
    case "cast": {
      const atomics = atomize(evaluate(expression.operand, context));
      const [item] = atomics;
      if (
        atomics.length > 1 ||
        (item === undefined && !expression.allowEmpty)
      ) {
        if (expression.castable) return [booleanItem(false)];
        throw new XPathDynamicError(
          "XPTY0004",
          `cast as xs:${expression.target} needs exactly one item`
        );
      }
      if (item === undefined)
        return expression.castable ? [booleanItem(true)] : [];
      if (!expression.castable) return [castAtomic(item, expression.target)];
      try {
        castAtomic(item, expression.target);
        return [booleanItem(true)];
      } catch (error) {
        if (error instanceof XPathDynamicError) return [booleanItem(false)];
        throw error;
      }
    }
    case "call":
      return expression.function.call(
        expression.args.map((arg) => evaluate(arg, context)),
        context
      );
    case "path":
      return evaluatePath(expression, context);
    case "filter":
      return applyPredicates(
        evaluate(expression.primary, context),
        expression.predicates,
        context.environment
      );
  }
};

/**
 * An environment for one document. Environments of the same document may share a cache: it
 * only holds absolute paths without variables.
 */
const createXPathEnvironment = (options: {
  readonly variable: (name: string) => XPathValue;
  readonly currentDate: XsdDate;
  readonly cache?: Map<Expr, XPathValue>;
}): XPathEnvironment => ({
  variable: options.variable,
  currentDate: options.currentDate,
  cache: options.cache ?? new Map(),
});

/** Evaluates a compiled expression with a context item (a node, usually). */
const evaluateXPath = (
  compiled: CompiledXPath,
  item: XPathItem | null,
  environment: XPathEnvironment
): XPathValue =>
  evaluate(compiled.expression, { item, position: 1, size: 1, environment });

/** The nodes a compiled match pattern matches in a document. */
const selectMatches = (
  pattern: CompiledXPath,
  document: XmlDocument,
  environment: XPathEnvironment
): XPathNode[] => evaluateXPath(pattern, document, environment).filter(isNode);

/** What xsl:value-of writes: the items' string values joined by single spaces. */
const valueToString = (value: XPathValue): string =>
  value.map(itemToString).join(" ");

/** Today in the implicit timezone, the value of current-date() when none is given. */
const today = (): XsdDate => {
  const now = new Date(Date.now() + IMPLICIT_TIMEZONE_MINUTES * 60_000);
  return {
    year: now.getUTCFullYear(),
    month: now.getUTCMonth() + 1,
    day: now.getUTCDate(),
    timezone: IMPLICIT_TIMEZONE_MINUTES,
  };
};

export {
  collapseWhitespace,
  compileMatchPattern,
  compileXPath,
  createXPathEnvironment,
  DECIMAL_LEXICAL,
  effectiveBooleanValue,
  evaluateXPath,
  IMPLICIT_TIMEZONE_MINUTES,
  INTEGER_LEXICAL,
  parseXsdDate,
  parseXsdDateTime,
  parseXsdTime,
  selectMatches,
  today,
  valueToString,
  XPathDynamicError,
  XPathSyntaxError,
  XPathUnsupportedError,
  XSD_NAMESPACE,
};
export type {
  CompiledXPath,
  XPathAtomic,
  XPathEnvironment,
  XPathItem,
  XPathNode,
  XPathValue,
  XsdDate,
};
