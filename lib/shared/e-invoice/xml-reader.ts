/** An element of an XML file: its name without the prefix, its attributes, children and text. */
type XmlElement = {
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  readonly text: string;
};

type Draft = {
  name: string;
  attributes: Record<string, string>;
  children: Draft[];
  text: string;
};

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  quot: '"',
};

/** Text with its references read; one XML does not define stays as it is written. */
const decode = (text: string): string =>
  text.replaceAll(
    /&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]+));/gi,
    (whole, hex: string | undefined, decimal: string | undefined, name) => {
      if (hex === undefined && decimal === undefined)
        return ENTITIES[name as string] ?? whole;
      const code =
        hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
  );

const localName = (name: string): string => name.slice(name.indexOf(":") + 1);

/**
 * A comment, a CDATA section, an instruction, a document type or a tag, each whole. A quoted
 * attribute may hold a `>`.
 */
const MARKUP =
  /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<(!DOCTYPE)|<(\/?)([^\s<>/!?]+)((?:"[^"]*"|'[^']*'|[^<>"'])*)>/g;
const ATTRIBUTE = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * The root element of an XML file, or null when the text is not a whole one. A document type is
 * refused (no invoice has one), so no entity of the file's own is ever expanded.
 */
const readXml = (xml: string): XmlElement | null => {
  const root: Draft = { name: "", attributes: {}, children: [], text: "" };
  const open: Draft[] = [root];
  let at = 0;
  for (const match of xml.matchAll(MARKUP)) {
    const parent = open.at(-1) as Draft;
    parent.text += decode(xml.slice(at, match.index));
    at = match.index + match[0].length;
    const [, cdata, doctype, closing, name, rest] = match;
    if (doctype !== undefined) return null;
    if (cdata !== undefined) parent.text += cdata;
    if (name === undefined) continue;
    if (closing === "/") {
      if (open.length === 1 || parent.name !== localName(name)) return null;
      open.pop();
      continue;
    }
    const element: Draft = {
      name: localName(name),
      attributes: Object.fromEntries(
        [...(rest as string).matchAll(ATTRIBUTE)].map(
          ([, key, double, single]) => [
            localName(key as string),
            decode(double ?? (single as string)),
          ]
        )
      ),
      children: [],
      text: "",
    };
    parent.children.push(element);
    if (!(rest as string).endsWith("/")) open.push(element);
  }
  return open.length === 1 && root.children.length === 1
    ? (root.children[0] as XmlElement)
    : null;
};

/** The first element at a path of names under `element`. */
const childAt = (
  element: XmlElement | undefined,
  ...path: readonly string[]
): XmlElement | undefined =>
  path.reduce<XmlElement | undefined>(
    (from, name) => from?.children.find((child) => child.name === name),
    element
  );

/** The trimmed text at a path; empty when there is no such element. */
const textAt = (
  element: XmlElement | undefined,
  ...path: readonly string[]
): string => childAt(element, ...path)?.text.trim() ?? "";

const childrenOf = (
  element: XmlElement | undefined,
  name: string
): readonly XmlElement[] =>
  element?.children.filter((child) => child.name === name) ?? [];

export type { XmlElement };
export { childAt, childrenOf, readXml, textAt };
