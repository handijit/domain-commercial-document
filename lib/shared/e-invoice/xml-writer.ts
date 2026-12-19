// A small XML writer for the e-invoice: elements in the order they are given, text escaped,
// characters XML 1.0 does not allow left out, one tab per level and `\n` line ends, so the same
// document always gives the same bytes.

/** An element: its qualified name, attributes in order, and either text or child elements. */
type XmlNode = {
  readonly name: string;
  readonly attributes: readonly (readonly [string, string])[];
  readonly text: string | null;
  readonly children: readonly XmlNode[];
};

/** Characters outside XML 1.0's `Char` production (C0 controls but tab and line ends, U+FFFE, U+FFFF, lone surrogates). */
const NOT_XML =
  /[^\t\n\r\u0020-\uD7FF\uD800-\uDFFF\uE000-\uFFFD]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

const escapeText = (value: string): string =>
  value
    .replace(NOT_XML, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const escapeAttribute = (value: string): string =>
  escapeText(value).replace(/"/g, "&quot;");

const attributesOf = (
  attributes: Readonly<Record<string, string>>
): readonly (readonly [string, string])[] => Object.entries(attributes);

/** An element holding text. */
const leaf = (
  name: string,
  text: string,
  attributes: Readonly<Record<string, string>> = {}
): XmlNode => ({
  name,
  attributes: attributesOf(attributes),
  text,
  children: [],
});

/** An element holding text, or none when there is no text (null or blank). */
const optionalLeaf = (name: string, text: string | null): XmlNode | null =>
  text === null || text.trim() === "" ? null : leaf(name, text.trim());

/** An element holding elements; the null ones are left out. */
const node = (
  name: string,
  children: readonly (XmlNode | null)[],
  attributes: Readonly<Record<string, string>> = {}
): XmlNode => ({
  name,
  attributes: attributesOf(attributes),
  text: null,
  children: children.filter((child): child is XmlNode => child !== null),
});

const write = (element: XmlNode, depth: number): string => {
  const indent = "\t".repeat(depth);
  const open = `${element.name}${element.attributes
    .map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`)
    .join("")}`;
  if (element.text !== null)
    return `${indent}<${open}>${escapeText(element.text)}</${element.name}>`;
  if (element.children.length === 0) return `${indent}<${open}/>`;
  return [
    `${indent}<${open}>`,
    ...element.children.map((child) => write(child, depth + 1)),
    `${indent}</${element.name}>`,
  ].join("\n");
};

/** The document: the XML declaration (UTF-8) and the root element, ending with a line end. */
const xmlDocument = (root: XmlNode): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n${write(root, 0)}\n`;

export { leaf, node, optionalLeaf, xmlDocument };
export type { XmlNode };
