/**
 * A namespace-aware XML 1.0 parser for the UBL-TR test validators. It reads a document into a
 * small read-only tree (the XPath 2.0 data model's shape: document, element, attribute, text,
 * comment and processing-instruction nodes with parent links and a document-order index) that
 * the XSD validator and the XPath evaluator walk. Only what these documents need: no external
 * entities and no DTD processing; an internal DOCTYPE subset is skipped, so a reference to an
 * entity it declares is reported rather than silently expanded wrongly.
 */

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";

/** In-scope namespace bindings: prefix ("" for the default namespace) to namespace URI. */
type XmlNamespaces = ReadonlyMap<string, string>;

type XmlDocument = {
  readonly kind: "document";
  readonly parent: null;
  readonly children: readonly XmlChild[];
  readonly order: number;
};

type XmlElement = {
  readonly kind: "element";
  readonly namespaceUri: string;
  readonly localName: string;
  readonly prefix: string;
  readonly attributes: readonly XmlAttribute[];
  readonly children: readonly XmlChild[];
  readonly parent: XmlElement | XmlDocument;
  readonly namespaces: XmlNamespaces;
  readonly order: number;
  readonly line: number;
};

type XmlAttribute = {
  readonly kind: "attribute";
  readonly namespaceUri: string;
  readonly localName: string;
  readonly prefix: string;
  readonly value: string;
  readonly parent: XmlElement;
  readonly order: number;
};

type XmlText = {
  readonly kind: "text";
  readonly value: string;
  readonly parent: XmlElement;
  readonly order: number;
};

type XmlComment = {
  readonly kind: "comment";
  readonly value: string;
  readonly parent: XmlElement | XmlDocument;
  readonly order: number;
};

type XmlProcessingInstruction = {
  readonly kind: "processing-instruction";
  readonly target: string;
  readonly value: string;
  readonly parent: XmlElement | XmlDocument;
  readonly order: number;
};

type XmlChild = XmlElement | XmlText | XmlComment | XmlProcessingInstruction;
type XmlNode = XmlDocument | XmlChild | XmlAttribute;

class XmlSyntaxError extends Error {
  readonly line: number;
  readonly column: number;

  constructor(message: string, line: number, column: number) {
    super(`${message} (line ${line}, column ${column})`);
    this.name = "XmlSyntaxError";
    this.line = line;
    this.column = column;
  }
}

// The XML 1.0 (fifth edition) name characters, by code point: a regular expression with these
// ranges mixes combining marks and joiners into a character class. A colon is handled by the
// callers, because the namespace rules allow one, between a prefix and a local part.
const isNameStartCode = (code: number): boolean =>
  (code >= 0x61 && code <= 0x7a) ||
  (code >= 0x41 && code <= 0x5a) ||
  code === 0x5f ||
  (code >= 0xc0 && code <= 0xd6) ||
  (code >= 0xd8 && code <= 0xf6) ||
  (code >= 0xf8 && code <= 0x2ff) ||
  (code >= 0x370 && code <= 0x37d) ||
  (code >= 0x37f && code <= 0x1fff) ||
  code === 0x200c ||
  code === 0x200d ||
  (code >= 0x2070 && code <= 0x218f) ||
  (code >= 0x2c00 && code <= 0x2fef) ||
  (code >= 0x3001 && code <= 0xd7ff) ||
  (code >= 0xf900 && code <= 0xfdcf) ||
  (code >= 0xfdf0 && code <= 0xfffd) ||
  (code >= 0x10000 && code <= 0xeffff);

const isNameCode = (code: number): boolean =>
  isNameStartCode(code) ||
  code === 0x2d ||
  code === 0x2e ||
  (code >= 0x30 && code <= 0x39) ||
  code === 0xb7 ||
  (code >= 0x300 && code <= 0x36f) ||
  code === 0x203f ||
  code === 0x2040;

/** Where the NCName starting at `position` ends; `position` itself when none starts there. */
const ncNameEnd = (text: string, position: number): number => {
  const first = text.codePointAt(position);
  if (first === undefined || !isNameStartCode(first)) return position;
  let end = position + (first > 0xffff ? 2 : 1);
  for (;;) {
    const code = text.codePointAt(end);
    if (code === undefined || !isNameCode(code)) return end;
    end += code > 0xffff ? 2 : 1;
  }
};

const isNcName = (name: string): boolean =>
  name !== "" && ncNameEnd(name, 0) === name.length;

const WHITESPACE_AT = /[ \t\n]+/y;
const EQUALS_AT = /[ \t\n]*=[ \t\n]*/y;
const TAG_END_AT = /[ \t\n]*(\/?)>/y;
const END_TAG_AT = /[ \t\n]*>/y;

/** The characters XML 1.0 forbids anywhere in a document (C0 controls but tab, LF and CR). */
const firstForbiddenCharacter = (text: string): number => {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
      return index;
    if (code === 0xfffe || code === 0xffff) return index;
  }
  return -1;
};

const isXmlCharCode = (code: number): boolean =>
  code === 0x09 ||
  code === 0x0a ||
  code === 0x0d ||
  (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) ||
  (code >= 0x10000 && code <= 0x10ffff);

const PREDEFINED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["lt", "<"],
  ["gt", ">"],
  ["amp", "&"],
  ["apos", "'"],
  ["quot", '"'],
]);

type OpenElement = {
  readonly element: XmlElement;
  readonly children: XmlChild[];
  readonly qualifiedName: string;
};

/**
 * Parses an XML document. A UTF-8 byte order mark is dropped and line ends are normalised to
 * LF first, as an XML processor must; adjacent text and CDATA sections become one text node.
 */
const parseXml = (input: string): XmlDocument => {
  const source = (
    input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  ).replace(/\r\n?/g, "\n");

  // Line numbers are counted incrementally: positions only move forward while parsing.
  let lineCursor = 0;
  let lineNumber = 1;
  const lineAt = (position: number): number => {
    if (position < lineCursor) {
      lineCursor = 0;
      lineNumber = 1;
    }
    for (let index = lineCursor; index < position; index++)
      if (source.charCodeAt(index) === 0x0a) lineNumber++;
    lineCursor = position;
    return lineNumber;
  };
  // A declaration rather than an arrow: TypeScript narrows after a call only to a function
  // declared with an explicit `never` return type.
  function fail(message: string, position: number): never {
    const line = lineAt(position);
    const lineStart = source.lastIndexOf("\n", position - 1) + 1;
    throw new XmlSyntaxError(message, line, position - lineStart + 1);
  }

  const forbidden = firstForbiddenCharacter(source);
  if (forbidden !== -1)
    fail(
      `character U+${source.charCodeAt(forbidden).toString(16).padStart(4, "0")} is not allowed in XML`,
      forbidden
    );

  const resolveReference = (reference: string, position: number): string => {
    const predefined = PREDEFINED_ENTITIES.get(reference);
    if (predefined !== undefined) return predefined;
    let code = Number.NaN;
    if (/^#x[0-9A-Fa-f]+$/.test(reference))
      code = Number.parseInt(reference.slice(2), 16);
    else if (/^#[0-9]+$/.test(reference))
      code = Number.parseInt(reference.slice(1), 10);
    else if (isNcName(reference))
      fail(`undeclared entity '&${reference};'`, position);
    else fail(`malformed reference '&${reference};'`, position);
    if (!isXmlCharCode(code))
      fail(
        `character reference '&${reference};' is not an XML character`,
        position
      );
    return String.fromCodePoint(code);
  };

  /** Replaces references; in attribute values literal whitespace also becomes a space. */
  const decode = (
    raw: string,
    position: number,
    attribute: boolean
  ): string => {
    const plain = (chunk: string): string =>
      attribute ? chunk.replace(/[\t\n]/g, " ") : chunk;
    if (!raw.includes("&")) return plain(raw);
    let result = "";
    let cursor = 0;
    for (;;) {
      const ampersand = raw.indexOf("&", cursor);
      if (ampersand === -1) return result + plain(raw.slice(cursor));
      result += plain(raw.slice(cursor, ampersand));
      const semicolon = raw.indexOf(";", ampersand);
      if (semicolon === -1)
        fail("unterminated entity reference", position + ampersand);
      result += resolveReference(
        raw.slice(ampersand + 1, semicolon),
        position + ampersand
      );
      cursor = semicolon + 1;
    }
  };

  let order = 0;
  const documentChildren: XmlChild[] = [];
  const document: XmlDocument = {
    kind: "document",
    parent: null,
    children: documentChildren,
    order: order++,
  };
  const stack: OpenElement[] = [];
  let rootSeen = false;
  let doctypeSeen = false;
  let pendingText = "";

  const flushText = (): void => {
    const open = stack.at(-1);
    if (open === undefined || pendingText === "") {
      pendingText = "";
      return;
    }
    open.children.push({
      kind: "text",
      value: pendingText,
      parent: open.element,
      order: order++,
    });
    pendingText = "";
  };

  const addText = (text: string, position: number): void => {
    if (stack.length === 0) {
      if (/[^ \t\n]/.test(text))
        fail("text is not allowed outside the root element", position);
      return;
    }
    pendingText += text;
  };

  const parent = (): XmlElement | XmlDocument =>
    stack.at(-1)?.element ?? document;
  const siblings = (): XmlChild[] => stack.at(-1)?.children ?? documentChildren;

  /** A qualified name: an NCName, or two joined by the one colon namespaces allow. */
  const readName = (position: number): string => {
    let end = ncNameEnd(source, position);
    if (end === position) return fail("a name was expected", position);
    if (source[end] === ":") {
      const localEnd = ncNameEnd(source, end + 1);
      if (localEnd === end + 1 || source[localEnd] === ":")
        fail("not a valid qualified name", position);
      end = localEnd;
    }
    return source.slice(position, end);
  };

  const splitName = (name: string): readonly [string, string] => {
    const colon = name.indexOf(":");
    return colon === -1
      ? ["", name]
      : [name.slice(0, colon), name.slice(colon + 1)];
  };

  const parseStartTag = (start: number): number => {
    const qualifiedName = readName(start + 1);
    let position = start + 1 + qualifiedName.length;
    const rawAttributes: { name: string; value: string; at: number }[] = [];
    let tagEnd: RegExpExecArray | null;
    for (;;) {
      TAG_END_AT.lastIndex = position;
      tagEnd = TAG_END_AT.exec(source);
      if (tagEnd !== null) break;
      WHITESPACE_AT.lastIndex = position;
      if (WHITESPACE_AT.exec(source) === null)
        fail("whitespace is required before an attribute", position);
      position = WHITESPACE_AT.lastIndex;
      const name = readName(position);
      position += name.length;
      EQUALS_AT.lastIndex = position;
      if (EQUALS_AT.exec(source) === null)
        fail(`'=' is expected after attribute '${name}'`, position);
      position = EQUALS_AT.lastIndex;
      const quote = source[position];
      if (quote !== '"' && quote !== "'")
        fail(`the value of attribute '${name}' must be quoted`, position);
      const close = source.indexOf(quote, position + 1);
      if (close === -1)
        fail(`the value of attribute '${name}' is not closed`, position);
      const raw = source.slice(position + 1, close);
      if (raw.includes("<"))
        fail(
          `'<' is not allowed in the value of attribute '${name}'`,
          position
        );
      rawAttributes.push({
        name,
        value: decode(raw, position + 1, true),
        at: position,
      });
      position = close + 1;
    }

    const selfClosing = tagEnd[1] === "/";
    position = TAG_END_AT.lastIndex;

    // Namespace declarations first: they apply to the element's own name and attributes.
    const outer = stack.at(-1)?.element.namespaces;
    let namespaces: Map<string, string> | undefined;
    const declare = (prefix: string, uri: string, at: number): void => {
      if (prefix === "xmlns") fail("the prefix 'xmlns' cannot be declared", at);
      if (prefix === "xml" && uri !== XML_NAMESPACE)
        fail("the prefix 'xml' cannot be rebound", at);
      if (prefix !== "" && uri === "")
        fail(`the prefix '${prefix}' cannot be undeclared in XML 1.0`, at);
      namespaces ??= new Map(outer ?? [["xml", XML_NAMESPACE]]);
      namespaces.set(prefix, uri);
    };
    for (const attribute of rawAttributes) {
      if (attribute.name === "xmlns")
        declare("", attribute.value, attribute.at);
      else if (attribute.name.startsWith("xmlns:"))
        declare(attribute.name.slice(6), attribute.value, attribute.at);
    }
    const scope: XmlNamespaces =
      namespaces ?? outer ?? new Map([["xml", XML_NAMESPACE]]);

    const [prefix, localName] = splitName(qualifiedName);
    const namespaceUri = scope.get(prefix) ?? "";
    if (prefix !== "" && !scope.has(prefix))
      fail(`the prefix '${prefix}' is not declared`, start + 1);

    flushText();
    if (stack.length === 0) {
      if (rootSeen) fail("only one root element is allowed", start);
      rootSeen = true;
    }
    const attributes: XmlAttribute[] = [];
    const children: XmlChild[] = [];
    const element: XmlElement = {
      kind: "element",
      namespaceUri,
      localName,
      prefix,
      attributes,
      children,
      parent: parent(),
      namespaces: scope,
      order: order++,
      line: lineAt(start),
    };
    const seen = new Set<string>();
    for (const attribute of rawAttributes) {
      if (attribute.name === "xmlns" || attribute.name.startsWith("xmlns:"))
        continue;
      const [attributePrefix, attributeLocal] = splitName(attribute.name);
      if (attributePrefix !== "" && !scope.has(attributePrefix))
        fail(`the prefix '${attributePrefix}' is not declared`, attribute.at);
      // An unprefixed attribute is in no namespace, whatever the default namespace is.
      const attributeNamespace =
        attributePrefix === "" ? "" : (scope.get(attributePrefix) ?? "");
      const key = `{${attributeNamespace}}${attributeLocal}`;
      if (seen.has(key))
        fail(`attribute '${attribute.name}' is repeated`, attribute.at);
      seen.add(key);
      attributes.push({
        kind: "attribute",
        namespaceUri: attributeNamespace,
        localName: attributeLocal,
        prefix: attributePrefix,
        value: attribute.value,
        parent: element,
        order: order++,
      });
    }
    siblings().push(element);
    if (!selfClosing) stack.push({ element, children, qualifiedName });
    return position;
  };

  const parseEndTag = (start: number): number => {
    const name = readName(start + 2);
    END_TAG_AT.lastIndex = start + 2 + name.length;
    if (END_TAG_AT.exec(source) === null)
      fail(`end tag '${name}' is not closed`, start);
    const open = stack.at(-1);
    if (open === undefined) return fail(`unexpected end tag '${name}'`, start);
    if (open.qualifiedName !== name)
      fail(
        `end tag '${name}' does not match start tag '${open.qualifiedName}' (line ${open.element.line})`,
        start
      );
    flushText();
    stack.pop();
    return END_TAG_AT.lastIndex;
  };

  const parseProcessingInstruction = (start: number): number => {
    const target = readName(start + 2);
    const close = source.indexOf("?>", start + 2);
    if (close === -1) fail("processing instruction is not closed", start);
    const rest = source.slice(start + 2 + target.length, close);
    if (rest !== "" && !/^[ \t\n]/.test(rest))
      fail(
        "whitespace is required after a processing instruction target",
        start
      );
    if (target.toLowerCase() === "xml") {
      // The XML declaration: only at the very start; the input is already decoded text.
      if (start !== 0 || target !== "xml")
        fail("the XML declaration is only allowed at the start", start);
      if (!/^[ \t\n]+version[ \t\n]*=/.test(rest))
        fail("the XML declaration must start with a version", start);
      return close + 2;
    }
    if (target.includes(":"))
      fail("a processing instruction target cannot contain ':'", start);
    flushText();
    siblings().push({
      kind: "processing-instruction",
      target,
      value: rest.replace(/^[ \t\n]+/, ""),
      parent: parent(),
      order: order++,
    });
    return close + 2;
  };

  const parseComment = (start: number): number => {
    const close = source.indexOf("--", start + 4);
    if (close === -1) fail("comment is not closed", start);
    if (source[close + 2] !== ">")
      fail("'--' is not allowed inside a comment", close);
    flushText();
    siblings().push({
      kind: "comment",
      value: source.slice(start + 4, close),
      parent: parent(),
      order: order++,
    });
    return close + 3;
  };

  const parseCdata = (start: number): number => {
    if (stack.length === 0)
      fail("a CDATA section is not allowed outside the root element", start);
    const close = source.indexOf("]]>", start + 9);
    if (close === -1) fail("CDATA section is not closed", start);
    addText(source.slice(start + 9, close), start);
    return close + 3;
  };

  /** Skips a document type declaration, internal subset included (quotes and comments too). */
  const skipDoctype = (start: number): number => {
    if (rootSeen || doctypeSeen)
      fail("a DOCTYPE is only allowed once, before the root element", start);
    doctypeSeen = true;
    let position = start + 9;
    let inSubset = false;
    while (position < source.length) {
      const character = source[position];
      if (character === '"' || character === "'") {
        const close = source.indexOf(character, position + 1);
        if (close === -1) break;
        position = close + 1;
      } else if (inSubset && source.startsWith("<!--", position)) {
        const close = source.indexOf("-->", position + 4);
        if (close === -1) break;
        position = close + 3;
      } else if (character === "[") {
        inSubset = true;
        position++;
      } else if (character === "]") {
        inSubset = false;
        position++;
      } else if (character === ">" && !inSubset) {
        return position + 1;
      } else position++;
    }
    return fail("DOCTYPE is not closed", start);
  };

  let position = 0;
  while (position < source.length) {
    const open = source.indexOf("<", position);
    const textEnd = open === -1 ? source.length : open;
    if (textEnd > position) {
      const raw = source.slice(position, textEnd);
      const terminator = raw.indexOf("]]>");
      if (terminator !== -1)
        fail("']]>' is not allowed in text", position + terminator);
      addText(decode(raw, position, false), position);
    }
    if (open === -1) break;
    if (source.startsWith("<?", open))
      position = parseProcessingInstruction(open);
    else if (source.startsWith("<!--", open)) position = parseComment(open);
    else if (source.startsWith("<![CDATA[", open)) position = parseCdata(open);
    else if (source.startsWith("<!DOCTYPE", open)) position = skipDoctype(open);
    else if (source.startsWith("</", open)) position = parseEndTag(open);
    else if (source.startsWith("<!", open))
      position = fail("unsupported markup declaration", open);
    else position = parseStartTag(open);
  }
  const unclosed = stack.at(-1);
  if (unclosed !== undefined)
    fail(
      `element '${unclosed.qualifiedName}' (line ${unclosed.element.line}) is not closed`,
      source.length
    );
  if (!rootSeen) fail("the document has no root element", source.length);
  return document;
};

/** The document's single element child. */
const documentElement = (document: XmlDocument): XmlElement => {
  const root = document.children.find(
    (child): child is XmlElement => child.kind === "element"
  );
  if (root === undefined) throw new Error("the document has no root element");
  return root;
};

const childElements = (node: XmlElement | XmlDocument): XmlElement[] =>
  node.children.filter(
    (child): child is XmlElement => child.kind === "element"
  );

/** The name as written in the document: "prefix:local", or "local" without a prefix. */
const qualifiedName = (node: XmlElement | XmlAttribute): string =>
  node.prefix === "" ? node.localName : `${node.prefix}:${node.localName}`;

const attributeValue = (
  element: XmlElement,
  localName: string,
  namespaceUri = ""
): string | undefined =>
  element.attributes.find(
    (attribute) =>
      attribute.localName === localName &&
      attribute.namespaceUri === namespaceUri
  )?.value;

/** The XPath string value: the text of all descendant text nodes, in document order. */
const stringValue = (node: XmlNode): string => {
  switch (node.kind) {
    case "attribute":
    case "text":
    case "comment":
    case "processing-instruction":
      return node.value;
    case "element":
    case "document": {
      const parts: string[] = [];
      appendText(node, parts);
      return parts.join("");
    }
  }
};

const appendText = (node: XmlElement | XmlDocument, parts: string[]): void => {
  for (const child of node.children) {
    if (child.kind === "text") parts.push(child.value);
    else if (child.kind === "element") appendText(child, parts);
  }
};

/**
 * A readable location for messages: the qualified names from the root, with a 1-based
 * position where an element has same-named siblings ("/Invoice/cac:InvoiceLine[2]/cbc:ID").
 */
const nodePath = (node: XmlNode): string => {
  switch (node.kind) {
    case "document":
      return "/";
    case "attribute":
      return `${nodePath(node.parent)}/@${qualifiedName(node)}`;
    case "text":
    case "comment":
    case "processing-instruction":
      return `${nodePath(node.parent)}/${node.kind}()`;
    case "element": {
      const parentPath =
        node.parent.kind === "document" ? "" : nodePath(node.parent);
      const namesakes = childElements(node.parent).filter(
        (sibling) =>
          sibling.localName === node.localName &&
          sibling.namespaceUri === node.namespaceUri
      );
      const index =
        namesakes.length > 1 ? `[${namesakes.indexOf(node) + 1}]` : "";
      return `${parentPath}/${qualifiedName(node)}${index}`;
    }
  }
};

export {
  attributeValue,
  childElements,
  documentElement,
  isNcName,
  ncNameEnd,
  nodePath,
  parseXml,
  qualifiedName,
  stringValue,
  XML_NAMESPACE,
  XmlSyntaxError,
};
export type {
  XmlAttribute,
  XmlChild,
  XmlComment,
  XmlDocument,
  XmlElement,
  XmlNamespaces,
  XmlNode,
  XmlProcessingInstruction,
  XmlText,
};
