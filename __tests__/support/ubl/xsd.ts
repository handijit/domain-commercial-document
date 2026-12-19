/**
 * An XML Schema 1.0 validator for GİB's UBL-TR 1.2.1 schema set, covering what that set uses:
 * global and local element declarations (name, type, ref, minOccurs, maxOccurs), complex types
 * with sequence, choice and any (##any, ##other, a list; strict, lax and skip), simple content
 * by extension and restriction, complex content by extension and restriction, attributes
 * (required, optional, prohibited) and anyAttribute, simple types restricted by enumeration,
 * and the built-in types the set names. Anything else in a schema (xsd:group, xsd:all, other
 * facets, default and fixed values, substitution groups) throws while loading, and xsi:type or
 * xsi:nil in a document throws while validating, rather than being validated loosely.
 *
 * A content model is compiled into a nondeterministic automaton and matched against the child
 * elements with the set of all reachable states, so minOccurs/maxOccurs on nested sequences
 * and choices are exact, never a greedy first match.
 */
import { readFileSync } from "node:fs";

import {
  attributeValue,
  childElements,
  documentElement,
  isNcName,
  nodePath,
  parseXml,
  qualifiedName,
} from "./xml";
import type {
  XmlAttribute,
  XmlDocument,
  XmlElement,
  XmlNamespaces,
} from "./xml";
import {
  collapseWhitespace,
  DECIMAL_LEXICAL,
  INTEGER_LEXICAL,
  parseXsdDate,
  parseXsdDateTime,
  parseXsdTime,
  XSD_NAMESPACE,
} from "./xpath";

const XSI_NAMESPACE = "http://www.w3.org/2001/XMLSchema-instance";

type XsdIssue = {
  /** The XML Schema validation rule broken, as Xerces names them ("cvc-complex-type.2.4.a"). */
  readonly rule: string;
  readonly path: string;
  readonly message: string;
};

type Whitespace = "preserve" | "replace" | "collapse";

type Builtin = {
  readonly name: string;
  readonly whitespace: Whitespace;
  readonly valid: (value: string) => boolean;
  readonly id: boolean;
};

type SimpleType = {
  readonly kind: "simple";
  readonly name: string;
  readonly builtin: Builtin;
  readonly whitespace: Whitespace;
  /** One list per restriction step that has enumeration facets; a value must be in each. */
  readonly enumerations: readonly (readonly string[])[];
};

type AttributeUse = {
  readonly namespaceUri: string;
  readonly localName: string;
  readonly required: boolean;
  readonly type: SimpleType;
};

type Wildcard = {
  readonly allows: (namespaceUri: string) => boolean;
  readonly description: string;
  readonly process: "strict" | "lax" | "skip";
};

type ElementDeclaration = {
  readonly namespaceUri: string;
  readonly localName: string;
  readonly type: () => TypeDefinition;
};

type Particle =
  | {
      readonly kind: "element";
      readonly min: number;
      readonly max: number;
      readonly declaration: ElementDeclaration;
    }
  | {
      readonly kind: "any";
      readonly min: number;
      readonly max: number;
      readonly wildcard: Wildcard;
    }
  | {
      readonly kind: "sequence" | "choice";
      readonly min: number;
      readonly max: number;
      readonly particles: readonly Particle[];
    };
type Terminal = Extract<Particle, { kind: "element" | "any" }>;

/** States are numbered; 0 is the start. */
type ContentModel = {
  readonly edges: readonly (readonly {
    readonly terminal: Terminal;
    readonly to: number;
  }[])[];
  readonly epsilon: readonly (readonly number[])[];
  readonly accept: number;
};

type ComplexContent =
  | { readonly kind: "simple"; readonly type: SimpleType }
  | {
      readonly kind: "elements";
      readonly mixed: boolean;
      /** null: no child elements allowed. */
      readonly particle: Particle | null;
      readonly model: () => ContentModel;
    };

type ComplexType = {
  readonly kind: "complex";
  readonly name: string;
  readonly abstract: boolean;
  /** By "{namespace}local". */
  readonly attributes: ReadonlyMap<string, AttributeUse>;
  readonly anyAttribute: Wildcard | null;
  readonly content: ComplexContent;
};

type TypeDefinition = SimpleType | ComplexType;

type SchemaSet = {
  readonly element: (
    namespaceUri: string,
    localName: string
  ) => ElementDeclaration | undefined;
  readonly attribute: (
    namespaceUri: string,
    localName: string
  ) => AttributeUse | undefined;
};

class XsdUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XsdUnsupportedError";
  }
}

// ---------------------------------------------------------------------------------------------
// Built-in types.

const accept = (): boolean => true;
const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=|[A-Za-z0-9+/][AQgw]==)?$/;

const builtin = (
  name: string,
  whitespace: Whitespace,
  valid: (value: string) => boolean,
  id = false
): Builtin => ({ name: `xsd:${name}`, whitespace, valid, id });

/** The built-in types this schema set names, by local name. */
const BUILTINS: ReadonlyMap<string, Builtin> = new Map(
  [
    builtin("anySimpleType", "preserve", accept),
    builtin("string", "preserve", accept),
    // The whitespace facet runs first, so any text is a normalizedString or token.
    builtin("normalizedString", "replace", accept),
    builtin("token", "collapse", accept),
    builtin("language", "collapse", (value) =>
      /^[a-zA-Z]{1,8}(-[a-zA-Z0-9]{1,8})*$/.test(value)
    ),
    builtin("NCName", "collapse", isNcName),
    builtin("ID", "collapse", isNcName, true),
    builtin("decimal", "collapse", (value) => DECIMAL_LEXICAL.test(value)),
    builtin("integer", "collapse", (value) => INTEGER_LEXICAL.test(value)),
    builtin("boolean", "collapse", (value) =>
      ["true", "false", "1", "0"].includes(value)
    ),
    builtin("date", "collapse", (value) => parseXsdDate(value) !== null),
    builtin("time", "collapse", (value) => parseXsdTime(value) !== null),
    builtin(
      "dateTime",
      "collapse",
      (value) => parseXsdDateTime(value) !== null
    ),
    // libxml2 reads base64 with the whitespace removed; so does this.
    builtin("base64Binary", "collapse", (value) =>
      BASE64.test(value.replace(/ /g, ""))
    ),
    // XML Schema 1.0 leaves anyURI's lexical space nearly unconstrained (libxml2 escapes and
    // then accepts almost anything); every string is taken as one here.
    builtin("anyURI", "collapse", accept),
  ].map((type) => [type.name.slice(4), type])
);

const simpleOf = (type: Builtin): SimpleType => ({
  kind: "simple",
  name: type.name,
  builtin: type,
  whitespace: type.whitespace,
  enumerations: [],
});

const ANY_SIMPLE_TYPE: SimpleType = simpleOf(
  builtin("anySimpleType", "preserve", accept)
);

const normalize = (value: string, whitespace: Whitespace): string =>
  whitespace === "collapse"
    ? collapseWhitespace(value)
    : whitespace === "replace"
      ? value.replace(/[\t\n\r]/g, " ")
      : value;

const ANY_WILDCARD: Wildcard = {
  allows: () => true,
  description: "##any",
  process: "lax",
};

/** xsd:anyType, the type of an element declared without one: anything, validated laxly. */
const ANY_TYPE: ComplexType = (() => {
  const particle: Particle = {
    kind: "any",
    min: 0,
    max: Number.POSITIVE_INFINITY,
    wildcard: ANY_WILDCARD,
  };
  let model: ContentModel | undefined;
  return {
    kind: "complex",
    name: "xsd:anyType",
    abstract: false,
    attributes: new Map(),
    anyAttribute: ANY_WILDCARD,
    content: {
      kind: "elements",
      mixed: true,
      particle,
      model: () => (model ??= buildContentModel(particle)),
    },
  };
})();

// ---------------------------------------------------------------------------------------------
// Content models.

const at = <T>(items: readonly T[], index: number): T => {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
};

const buildContentModel = (particle: Particle): ContentModel => {
  const edges: { terminal: Terminal; to: number }[][] = [[]];
  const epsilon: number[][] = [[]];
  const state = (): number => {
    edges.push([]);
    epsilon.push([]);
    return edges.length - 1;
  };
  const link = (from: number, to: number): void => {
    at(epsilon, from).push(to);
  };
  // One occurrence of a particle from a state; returns the state after it.
  const once = (current: Particle, from: number): number => {
    switch (current.kind) {
      case "element":
      case "any": {
        const to = state();
        at(edges, from).push({ terminal: current, to });
        return to;
      }
      case "sequence":
        return current.particles.reduce(
          (position, child) => repeat(child, position),
          from
        );
      case "choice": {
        const end = state();
        for (const child of current.particles) link(repeat(child, from), end);
        return end;
      }
    }
  };
  // minOccurs mandatory copies, then a loop for unbounded or optional copies up to maxOccurs.
  const repeat = (current: Particle, from: number): number => {
    let position = from;
    for (let count = 0; count < current.min; count++)
      position = once(current, position);
    if (current.max === Number.POSITIVE_INFINITY) {
      const loop = state();
      link(position, loop);
      link(once(current, loop), loop);
      return loop;
    }
    if (current.max - current.min > 64)
      throw new XsdUnsupportedError(`maxOccurs="${current.max}"`);
    for (let count = current.min; count < current.max; count++) {
      const end = state();
      link(position, end);
      link(once(current, position), end);
      position = end;
    }
    return position;
  };
  return { edges, epsilon, accept: repeat(particle, 0) };
};

const closure = (
  model: ContentModel,
  states: Iterable<number>
): Set<number> => {
  const reached = new Set(states);
  const pending = [...reached];
  for (let state = pending.pop(); state !== undefined; state = pending.pop())
    for (const next of at(model.epsilon, state))
      if (!reached.has(next)) {
        reached.add(next);
        pending.push(next);
      }
  return reached;
};

const terminalAccepts = (terminal: Terminal, element: XmlElement): boolean =>
  terminal.kind === "element"
    ? terminal.declaration.localName === element.localName &&
      terminal.declaration.namespaceUri === element.namespaceUri
    : terminal.wildcard.allows(element.namespaceUri);

// ---------------------------------------------------------------------------------------------
// Loading.

type SchemaDocument = {
  readonly url: URL;
  readonly targetNamespace: string;
  readonly elementQualified: boolean;
  readonly attributeQualified: boolean;
};

type Raw = { readonly node: XmlElement; readonly document: SchemaDocument };

const isXsd = (node: XmlElement, localName: string): boolean =>
  node.namespaceUri === XSD_NAMESPACE && node.localName === localName;

/** The schema children of a schema element: annotations skipped, foreign elements refused. */
const xsdChildren = (node: XmlElement): XmlElement[] =>
  childElements(node).filter((child) => {
    if (child.namespaceUri !== XSD_NAMESPACE)
      throw new XsdUnsupportedError(
        `${qualifiedName(child)} inside xsd:${node.localName} (line ${child.line})`
      );
    return child.localName !== "annotation";
  });

const requiredAttribute = (node: XmlElement, name: string): string => {
  const value = attributeValue(node, name);
  if (value === undefined)
    throw new Error(
      `xsd:${node.localName} (line ${node.line}) needs '${name}'`
    );
  return value;
};

const refuse = (node: XmlElement, names: readonly string[]): void => {
  for (const name of names)
    if (attributeValue(node, name) !== undefined)
      throw new XsdUnsupportedError(
        `the attribute ${name} on xsd:${node.localName} (line ${node.line})`
      );
};

const key = (namespaceUri: string, localName: string): string =>
  `{${namespaceUri}}${localName}`;

/** A QName in a schema attribute, resolved with the namespaces in scope where it appears. */
const resolveQName = (
  node: XmlElement,
  value: string
): { namespaceUri: string; localName: string } => {
  const colon = value.indexOf(":");
  const prefix = colon === -1 ? "" : value.slice(0, colon);
  const localName = colon === -1 ? value : value.slice(colon + 1);
  const namespaceUri = node.namespaces.get(prefix);
  if (namespaceUri !== undefined) return { namespaceUri, localName };
  if (prefix !== "")
    throw new Error(`the prefix '${prefix}' of '${value}' is not declared`);
  return { namespaceUri: "", localName };
};

/** Reads a schema and everything it imports and includes; compiles every component. */
const loadXsd = (entry: URL): SchemaSet => {
  const documents = new Map<string, SchemaDocument>();
  const rawElements = new Map<string, Raw>();
  const rawTypes = new Map<string, Raw>();
  const rawAttributes = new Map<string, Raw>();

  const register = (
    into: Map<string, Raw>,
    node: XmlElement,
    document: SchemaDocument
  ): void => {
    const name = key(document.targetNamespace, requiredAttribute(node, "name"));
    if (into.has(name)) throw new Error(`${name} is declared twice`);
    into.set(name, { node, document });
  };

  const read = (url: URL, includedInto: string | null): SchemaDocument => {
    const known = documents.get(url.href);
    if (known !== undefined) return known;
    const root = documentElement(parseXml(readFileSync(url, "utf8")));
    if (!isXsd(root, "schema")) throw new Error(`${url.href} is not a schema`);
    const document: SchemaDocument = {
      url,
      targetNamespace: attributeValue(root, "targetNamespace") ?? "",
      elementQualified:
        attributeValue(root, "elementFormDefault") === "qualified",
      attributeQualified:
        attributeValue(root, "attributeFormDefault") === "qualified",
    };
    if (includedInto !== null && document.targetNamespace !== includedInto)
      throw new XsdUnsupportedError(
        `including ${url.href} into another namespace`
      );
    documents.set(url.href, document);
    for (const child of xsdChildren(root))
      switch (child.localName) {
        case "import": {
          const imported = read(
            new URL(requiredAttribute(child, "schemaLocation"), url),
            null
          );
          if (
            imported.targetNamespace !==
            (attributeValue(child, "namespace") ?? "")
          )
            throw new Error(
              `${imported.url.href} is not in the imported namespace`
            );
          break;
        }
        case "include":
          read(
            new URL(requiredAttribute(child, "schemaLocation"), url),
            document.targetNamespace
          );
          break;
        case "element":
          register(rawElements, child, document);
          break;
        case "complexType":
        case "simpleType":
          register(rawTypes, child, document);
          break;
        case "attribute":
          register(rawAttributes, child, document);
          break;
        default:
          throw new XsdUnsupportedError(`xsd:${child.localName} (${url.href})`);
      }
    return document;
  };
  read(entry, null);

  const types = new Map<string, TypeDefinition>();
  const compiling = new Set<string>();
  const globalElements = new Map<string, ElementDeclaration>();
  const globalAttributes = new Map<string, AttributeUse>();

  const typeNamed = (
    namespaceUri: string,
    localName: string
  ): TypeDefinition => {
    if (namespaceUri === XSD_NAMESPACE) {
      if (localName === "anyType") return ANY_TYPE;
      const type = BUILTINS.get(localName);
      if (type === undefined)
        throw new XsdUnsupportedError(`the built-in type xsd:${localName}`);
      return simpleOf(type);
    }
    const name = key(namespaceUri, localName);
    const known = types.get(name);
    if (known !== undefined) return known;
    const raw = rawTypes.get(name);
    if (raw === undefined) throw new Error(`the type ${name} is not declared`);
    if (compiling.has(name))
      throw new Error(`the type ${name} derives from itself`);
    compiling.add(name);
    const type = compileType(raw.node, raw.document, localName);
    compiling.delete(name);
    types.set(name, type);
    return type;
  };

  const typeOf = (node: XmlElement, attribute: string): TypeDefinition => {
    const { namespaceUri, localName } = resolveQName(
      node,
      requiredAttribute(node, attribute)
    );
    return typeNamed(namespaceUri, localName);
  };

  const simpleTypeOf = (node: XmlElement, attribute: string): SimpleType => {
    const type = typeOf(node, attribute);
    if (type.kind !== "simple")
      throw new Error(
        `${attribute} of xsd:${node.localName} (line ${node.line}) is not simple`
      );
    return type;
  };

  const compileType = (
    node: XmlElement,
    document: SchemaDocument,
    name: string
  ): TypeDefinition =>
    node.localName === "simpleType"
      ? compileSimpleType(node, name)
      : compileComplexType(node, document, name);

  /** A restriction's facets applied to its base: only enumeration occurs in this set. */
  const restrict = (
    base: SimpleType,
    facets: readonly XmlElement[],
    name: string
  ): SimpleType => {
    const values: string[] = [];
    for (const facet of facets) {
      if (facet.localName !== "enumeration")
        throw new XsdUnsupportedError(
          `the facet xsd:${facet.localName} (line ${facet.line})`
        );
      values.push(
        normalize(requiredAttribute(facet, "value"), base.whitespace)
      );
    }
    return {
      ...base,
      name,
      enumerations:
        values.length === 0
          ? base.enumerations
          : [...base.enumerations, values],
    };
  };

  const compileSimpleType = (node: XmlElement, name: string): SimpleType => {
    const [derivation, ...extra] = xsdChildren(node);
    if (
      derivation === undefined ||
      extra.length > 0 ||
      derivation.localName !== "restriction"
    )
      throw new XsdUnsupportedError(
        `xsd:simpleType without one xsd:restriction (line ${node.line})`
      );
    const children = xsdChildren(derivation);
    const inline = children.find((child) => child.localName === "simpleType");
    const base =
      inline !== undefined
        ? compileSimpleType(inline, name)
        : simpleTypeOf(derivation, "base");
    return restrict(
      base,
      children.filter((child) => child !== inline),
      name
    );
  };

  const compileWildcard = (
    node: XmlElement,
    document: SchemaDocument
  ): Wildcard => {
    const namespace = attributeValue(node, "namespace") ?? "##any";
    const process = attributeValue(node, "processContents") ?? "strict";
    if (process !== "strict" && process !== "lax" && process !== "skip")
      throw new Error(`processContents="${process}"`);
    const target = document.targetNamespace;
    let allows: (namespaceUri: string) => boolean;
    if (namespace === "##any") allows = () => true;
    // XML Schema 1.0: ##other excludes the target namespace and unqualified names alike.
    else if (namespace === "##other")
      allows = (namespaceUri) => namespaceUri !== target && namespaceUri !== "";
    else {
      const listed = namespace
        .split(/[ \t\n\r]+/)
        .filter((item) => item !== "")
        .map((item) =>
          item === "##targetNamespace" ? target : item === "##local" ? "" : item
        );
      allows = (namespaceUri) => listed.includes(namespaceUri);
    }
    return { allows, description: namespace, process };
  };

  const compileAttributes = (
    nodes: readonly XmlElement[],
    document: SchemaDocument,
    inherited: ReadonlyMap<string, AttributeUse>,
    inheritedWildcard: Wildcard | null
  ): {
    attributes: Map<string, AttributeUse>;
    anyAttribute: Wildcard | null;
  } => {
    const attributes = new Map(inherited);
    let anyAttribute = inheritedWildcard;
    for (const node of nodes)
      switch (node.localName) {
        case "attribute": {
          refuse(node, ["default", "fixed"]);
          const use = attributeValue(node, "use") ?? "optional";
          const reference = attributeValue(node, "ref");
          let declared: Omit<AttributeUse, "required">;
          if (reference !== undefined) {
            const { namespaceUri, localName } = resolveQName(node, reference);
            const global = globalAttribute(namespaceUri, localName);
            if (global === undefined)
              throw new Error(`the attribute ${reference} is not declared`);
            declared = global;
          } else {
            const form =
              attributeValue(node, "form") ??
              (document.attributeQualified ? "qualified" : "unqualified");
            declared = {
              namespaceUri:
                form === "qualified" ? document.targetNamespace : "",
              localName: requiredAttribute(node, "name"),
              type: attributeType(node),
            };
          }
          const name = key(declared.namespaceUri, declared.localName);
          if (use === "prohibited") attributes.delete(name);
          else
            attributes.set(name, { ...declared, required: use === "required" });
          break;
        }
        case "anyAttribute":
          anyAttribute = compileWildcard(node, document);
          break;
        default:
          throw new XsdUnsupportedError(
            `xsd:${node.localName} (line ${node.line})`
          );
      }
    return { attributes, anyAttribute };
  };

  const attributeType = (node: XmlElement): SimpleType => {
    const inline = xsdChildren(node).find(
      (child) => child.localName === "simpleType"
    );
    if (inline !== undefined)
      return compileSimpleType(
        inline,
        `${requiredAttribute(node, "name")} (anonymous)`
      );
    return attributeValue(node, "type") === undefined
      ? ANY_SIMPLE_TYPE
      : simpleTypeOf(node, "type");
  };

  const occurrences = (node: XmlElement): { min: number; max: number } => {
    const minText = attributeValue(node, "minOccurs") ?? "1";
    const maxText = attributeValue(node, "maxOccurs") ?? "1";
    const min = Number(minText);
    const max =
      maxText === "unbounded" ? Number.POSITIVE_INFINITY : Number(maxText);
    if (
      !Number.isInteger(min) ||
      min < 0 ||
      !(max === Number.POSITIVE_INFINITY || Number.isInteger(max)) ||
      max < min
    )
      throw new Error(
        `minOccurs="${minText}" maxOccurs="${maxText}" (line ${node.line})`
      );
    return { min, max };
  };

  const elementDeclaration = (
    node: XmlElement,
    document: SchemaDocument,
    global: boolean
  ): ElementDeclaration => {
    const reference = attributeValue(node, "ref");
    if (reference !== undefined) {
      const { namespaceUri, localName } = resolveQName(node, reference);
      const declaration = globalElement(namespaceUri, localName);
      if (declaration === undefined)
        throw new Error(
          `the element ${reference} is not declared (line ${node.line})`
        );
      return declaration;
    }
    refuse(node, [
      "substitutionGroup",
      "nillable",
      "default",
      "fixed",
      "abstract",
    ]);
    const localName = requiredAttribute(node, "name");
    const form =
      attributeValue(node, "form") ??
      (document.elementQualified ? "qualified" : "unqualified");
    const namespaceUri =
      global || form === "qualified" ? document.targetNamespace : "";
    const children = xsdChildren(node);
    const inline = children.find(
      (child) =>
        child.localName === "complexType" || child.localName === "simpleType"
    );
    if (children.some((child) => child !== inline))
      throw new XsdUnsupportedError(`identity constraints (line ${node.line})`);
    const typeName = attributeValue(node, "type");
    let resolved: TypeDefinition | undefined;
    // Resolved on first use: types refer to each other's elements recursively.
    const type = (): TypeDefinition =>
      (resolved ??=
        typeName !== undefined
          ? typeOf(node, "type")
          : inline !== undefined
            ? compileType(inline, document, `${localName} (anonymous)`)
            : ANY_TYPE);
    return { namespaceUri, localName, type };
  };

  const compileParticle = (
    node: XmlElement,
    document: SchemaDocument
  ): Particle => {
    const { min, max } = occurrences(node);
    switch (node.localName) {
      case "element":
        return {
          kind: "element",
          min,
          max,
          declaration: elementDeclaration(node, document, false),
        };
      case "any":
        return {
          kind: "any",
          min,
          max,
          wildcard: compileWildcard(node, document),
        };
      case "sequence":
      case "choice":
        return {
          kind: node.localName,
          min,
          max,
          particles: xsdChildren(node).map((child) =>
            compileParticle(child, document)
          ),
        };
      default:
        throw new XsdUnsupportedError(
          `xsd:${node.localName} (line ${node.line})`
        );
    }
  };

  const elementsContent = (
    mixed: boolean,
    particle: Particle | null
  ): ComplexContent => {
    let model: ContentModel | undefined;
    return {
      kind: "elements",
      mixed,
      particle,
      model: () => {
        if (particle === null)
          throw new Error("an empty content model has no automaton");
        return (model ??= buildContentModel(particle));
      },
    };
  };

  const PARTICLES = ["sequence", "choice", "all", "group"];

  const compileComplexType = (
    node: XmlElement,
    document: SchemaDocument,
    name: string
  ): ComplexType => {
    refuse(node, ["block", "final"]);
    const abstract = attributeValue(node, "abstract") === "true";
    const mixed = attributeValue(node, "mixed") === "true";
    const children = xsdChildren(node);
    const [first] = children;
    if (
      first !== undefined &&
      (first.localName === "simpleContent" ||
        first.localName === "complexContent")
    ) {
      if (children.length > 1)
        throw new Error(
          `xsd:${first.localName} must be alone (line ${node.line})`
        );
      const [derivation, ...extra] = xsdChildren(first);
      if (
        derivation === undefined ||
        extra.length > 0 ||
        !["extension", "restriction"].includes(derivation.localName)
      )
        throw new Error(
          `xsd:${first.localName} needs one derivation (line ${first.line})`
        );
      const base = typeOf(derivation, "base");
      const parts = xsdChildren(derivation);
      if (first.localName === "simpleContent") {
        if (derivation.localName === "extension") {
          const content =
            base.kind === "simple"
              ? base
              : base.content.kind === "simple"
                ? base.content.type
                : undefined;
          if (content === undefined)
            throw new Error(
              `${name}: simpleContent extension of a complex-content type`
            );
          const { attributes, anyAttribute } = compileAttributes(
            parts,
            document,
            base.kind === "complex" ? base.attributes : new Map(),
            base.kind === "complex" ? base.anyAttribute : null
          );
          return {
            kind: "complex",
            name,
            abstract,
            attributes,
            anyAttribute,
            content: { kind: "simple", type: content },
          };
        }
        if (base.kind !== "complex" || base.content.kind !== "simple")
          throw new Error(
            `${name}: simpleContent restriction of a type without simple content`
          );
        const attributeNodes = parts.filter(
          (part) =>
            part.localName === "attribute" || part.localName === "anyAttribute"
        );
        const facets = parts.filter((part) => !attributeNodes.includes(part));
        if (facets.some((facet) => facet.localName === "simpleType"))
          throw new XsdUnsupportedError(
            `an inline simpleType in a simpleContent restriction (${name})`
          );
        // A restriction keeps the base's attributes unless it redeclares or prohibits them.
        const { attributes, anyAttribute } = compileAttributes(
          attributeNodes,
          document,
          base.attributes,
          null
        );
        return {
          kind: "complex",
          name,
          abstract,
          attributes,
          anyAttribute,
          // Without facets the content keeps its type, and its name in messages.
          content: {
            kind: "simple",
            type:
              facets.length === 0
                ? base.content.type
                : restrict(base.content.type, facets, name),
          },
        };
      }
      if (base.kind !== "complex" || base.content.kind !== "elements")
        throw new Error(
          `${name}: complexContent derived from a type without element content`
        );
      const contentMixed = mixed || attributeValue(first, "mixed") === "true";
      const [maybeParticle] = parts;
      const own =
        maybeParticle !== undefined &&
        PARTICLES.includes(maybeParticle.localName)
          ? compileParticle(maybeParticle, document)
          : null;
      const attributeNodes = own === null ? parts : parts.slice(1);
      if (derivation.localName === "extension") {
        const inheritedParticle = base.content.particle;
        const particle: Particle | null =
          inheritedParticle !== null && own !== null
            ? {
                kind: "sequence",
                min: 1,
                max: 1,
                particles: [inheritedParticle, own],
              }
            : (inheritedParticle ?? own);
        const { attributes, anyAttribute } = compileAttributes(
          attributeNodes,
          document,
          base.attributes,
          base.anyAttribute
        );
        return {
          kind: "complex",
          name,
          abstract,
          attributes,
          anyAttribute,
          content: elementsContent(contentMixed, particle),
        };
      }
      const { attributes, anyAttribute } = compileAttributes(
        attributeNodes,
        document,
        base.attributes,
        null
      );
      return {
        kind: "complex",
        name,
        abstract,
        attributes,
        anyAttribute,
        content: elementsContent(contentMixed, own),
      };
    }
    // The shorthand: a restriction of xsd:anyType with its own particle and attributes.
    const particle =
      first !== undefined && PARTICLES.includes(first.localName)
        ? compileParticle(first, document)
        : null;
    const { attributes, anyAttribute } = compileAttributes(
      particle === null ? children : children.slice(1),
      document,
      new Map(),
      null
    );
    return {
      kind: "complex",
      name,
      abstract,
      attributes,
      anyAttribute,
      content: elementsContent(mixed, particle),
    };
  };

  const globalElement = (
    namespaceUri: string,
    localName: string
  ): ElementDeclaration | undefined => {
    const name = key(namespaceUri, localName);
    const known = globalElements.get(name);
    if (known !== undefined) return known;
    const raw = rawElements.get(name);
    if (raw === undefined) return undefined;
    const declaration = elementDeclaration(raw.node, raw.document, true);
    globalElements.set(name, declaration);
    return declaration;
  };

  const globalAttribute = (
    namespaceUri: string,
    localName: string
  ): AttributeUse | undefined => {
    const name = key(namespaceUri, localName);
    const known = globalAttributes.get(name);
    if (known !== undefined) return known;
    const raw = rawAttributes.get(name);
    if (raw === undefined) return undefined;
    refuse(raw.node, ["default", "fixed"]);
    const declaration: AttributeUse = {
      namespaceUri,
      localName,
      required: false,
      type: attributeType(raw.node),
    };
    globalAttributes.set(name, declaration);
    return declaration;
  };

  // Compile everything now: an unsupported construct anywhere in the set fails the load, not
  // a later validation that happens to reach it.
  for (const raw of rawTypes.values())
    typeNamed(
      raw.document.targetNamespace,
      requiredAttribute(raw.node, "name")
    );
  for (const raw of rawElements.values())
    globalElement(
      raw.document.targetNamespace,
      requiredAttribute(raw.node, "name")
    )?.type();
  for (const raw of rawAttributes.values())
    globalAttribute(
      raw.document.targetNamespace,
      requiredAttribute(raw.node, "name")
    );

  return { element: globalElement, attribute: globalAttribute };
};

// ---------------------------------------------------------------------------------------------
// Validation.

type Run = {
  readonly schema: SchemaSet;
  readonly issues: XsdIssue[];
  readonly ids: Set<string>;
};

const excerpt = (value: string): string =>
  value.length > 60 ? `${value.slice(0, 57)}...` : value;

const report = (
  run: Run,
  rule: string,
  node: XmlElement | XmlAttribute,
  message: string
): void => {
  run.issues.push({ rule, path: nodePath(node), message });
};

/** A schema name written with a prefix the document binds to its namespace, where it can. */
const displayName = (
  scope: XmlNamespaces,
  namespaceUri: string,
  localName: string
): string => {
  if (namespaceUri === "") return localName;
  for (const [prefix, uri] of scope)
    if (uri === namespaceUri)
      return prefix === "" ? localName : `${prefix}:${localName}`;
  return `{${namespaceUri}}${localName}`;
};

const describeExpected = (
  model: ContentModel,
  states: ReadonlySet<number>,
  scope: XmlNamespaces
): string => {
  const names: string[] = [];
  for (const state of states)
    for (const { terminal } of at(model.edges, state)) {
      const name =
        terminal.kind === "element"
          ? displayName(
              scope,
              terminal.declaration.namespaceUri,
              terminal.declaration.localName
            )
          : `any element (${terminal.wildcard.description})`;
      if (!names.includes(name)) names.push(name);
    }
  if (names.length === 0) return "no further child element";
  return names.length === 1
    ? `${names[0] ?? ""}`
    : `one of ${names.join(", ")}`;
};

const validateValue = (
  run: Run,
  node: XmlElement | XmlAttribute,
  raw: string,
  type: SimpleType
): void => {
  const value = normalize(raw, type.whitespace);
  const subject =
    node.kind === "attribute"
      ? `attribute '${qualifiedName(node)}'`
      : `element '${qualifiedName(node)}'`;
  if (!type.builtin.valid(value)) {
    const named = type.name === type.builtin.name ? "" : ` (type ${type.name})`;
    report(
      run,
      "cvc-datatype-valid.1.2.1",
      node,
      `'${excerpt(raw)}' is not a valid ${type.builtin.name} value${named} for ${subject}`
    );
    return;
  }
  for (const values of type.enumerations)
    if (!values.includes(value))
      report(
        run,
        "cvc-enumeration-valid",
        node,
        `'${excerpt(value)}' of ${subject} is not one of ${values.join(", ")}`
      );
  if (type.builtin.id) {
    if (run.ids.has(value))
      report(
        run,
        "cvc-id.2",
        node,
        `the ID '${value}' of ${subject} is not unique`
      );
    run.ids.add(value);
  }
};

/** xsi:schemaLocation hints are ignored, as with a schema given explicitly to xmllint. */
const checkInstanceAttributes = (run: Run, element: XmlElement): void => {
  for (const attribute of element.attributes) {
    if (attribute.namespaceUri !== XSI_NAMESPACE) continue;
    if (attribute.localName === "type" || attribute.localName === "nil")
      throw new XsdUnsupportedError(
        `xsi:${attribute.localName} (at ${nodePath(attribute)})`
      );
    if (
      attribute.localName !== "schemaLocation" &&
      attribute.localName !== "noNamespaceSchemaLocation"
    )
      report(
        run,
        "cvc-complex-type.3.2.2",
        attribute,
        `attribute '${qualifiedName(attribute)}' is not an XML Schema instance attribute`
      );
  }
};

const textOf = (element: XmlElement): string =>
  element.children
    .map((child) => (child.kind === "text" ? child.value : ""))
    .join("");

const validateAttributes = (
  run: Run,
  element: XmlElement,
  type: ComplexType
): void => {
  for (const attribute of element.attributes) {
    if (attribute.namespaceUri === XSI_NAMESPACE) continue;
    const use = type.attributes.get(
      key(attribute.namespaceUri, attribute.localName)
    );
    if (use !== undefined) {
      validateValue(run, attribute, attribute.value, use.type);
      continue;
    }
    const wildcard = type.anyAttribute;
    if (wildcard !== null && wildcard.allows(attribute.namespaceUri)) {
      if (wildcard.process === "skip") continue;
      const global = run.schema.attribute(
        attribute.namespaceUri,
        attribute.localName
      );
      if (global !== undefined)
        validateValue(run, attribute, attribute.value, global.type);
      else if (wildcard.process === "strict")
        report(
          run,
          "cvc-complex-type.3.2.2",
          attribute,
          `attribute '${qualifiedName(attribute)}' has no global declaration, which the strict attribute wildcard of ${type.name} requires`
        );
      continue;
    }
    report(
      run,
      "cvc-complex-type.3.2.2",
      attribute,
      `attribute '${qualifiedName(attribute)}' is not allowed on element '${qualifiedName(element)}' (type ${type.name})`
    );
  }
  for (const use of type.attributes.values())
    if (
      use.required &&
      !element.attributes.some(
        (attribute) =>
          attribute.localName === use.localName &&
          attribute.namespaceUri === use.namespaceUri
      )
    )
      report(
        run,
        "cvc-complex-type.4",
        element,
        `element '${qualifiedName(element)}' lacks the required attribute '${displayName(element.namespaces, use.namespaceUri, use.localName)}'`
      );
};

/**
 * Matches the child elements against the content model, following every reachable state.
 * Returns the particle each child matched; after a mismatch, later children are paired with a
 * declaration of their name where the model has one, so their own content is still checked.
 */
const matchContent = (
  run: Run,
  element: XmlElement,
  children: readonly XmlElement[],
  model: ContentModel
): (Terminal | undefined)[] => {
  const matched: (Terminal | undefined)[] = [];
  let current = closure(model, [0]);
  for (const [index, child] of children.entries()) {
    const next = new Set<number>();
    let terminal: Terminal | undefined;
    for (const state of current)
      for (const edge of at(model.edges, state))
        if (terminalAccepts(edge.terminal, child)) {
          next.add(edge.to);
          // The schemas obey Unique Particle Attribution: every edge here is one particle.
          terminal ??= edge.terminal;
        }
    if (next.size === 0) {
      // Xerces: 2.4.a when other elements could come here, 2.4.d when none could.
      const open = [...current].some(
        (state) => at(model.edges, state).length > 0
      );
      report(
        run,
        open ? "cvc-complex-type.2.4.a" : "cvc-complex-type.2.4.d",
        child,
        `element '${qualifiedName(child)}' is not expected in '${qualifiedName(element)}'; expected ${describeExpected(model, current, element.namespaces)}`
      );
      for (const rest of children.slice(index))
        matched.push(
          model.edges
            .flat()
            .find(
              (edge) =>
                edge.terminal.kind === "element" &&
                terminalAccepts(edge.terminal, rest)
            )?.terminal
        );
      return matched;
    }
    matched.push(terminal);
    current = closure(model, next);
  }
  if (!current.has(model.accept))
    report(
      run,
      "cvc-complex-type.2.4.b",
      element,
      `element '${qualifiedName(element)}' is incomplete; expected ${describeExpected(model, current, element.namespaces)}`
    );
  return matched;
};

/** Lax assessment of an element nothing declares: its children are validated where declared. */
const assessLaxly = (run: Run, element: XmlElement): void => {
  for (const child of childElements(element)) {
    const declaration = run.schema.element(child.namespaceUri, child.localName);
    if (declaration !== undefined) validateElement(run, child, declaration);
    else assessLaxly(run, child);
  }
};

const validateMatched = (
  run: Run,
  child: XmlElement,
  terminal: Terminal | undefined
): void => {
  if (terminal === undefined) return;
  if (terminal.kind === "element") {
    validateElement(run, child, terminal.declaration);
    return;
  }
  if (terminal.wildcard.process === "skip") return;
  const declaration = run.schema.element(child.namespaceUri, child.localName);
  if (declaration !== undefined) validateElement(run, child, declaration);
  else if (terminal.wildcard.process === "lax") assessLaxly(run, child);
  else
    report(
      run,
      "cvc-complex-type.2.4.c",
      child,
      `element '${qualifiedName(child)}' has no global declaration, which the strict wildcard (${terminal.wildcard.description}) requires`
    );
};

const validateElement = (
  run: Run,
  element: XmlElement,
  declaration: ElementDeclaration
): void => {
  checkInstanceAttributes(run, element);
  const type = declaration.type();
  const children = childElements(element);
  if (type.kind === "simple") {
    for (const attribute of element.attributes)
      if (attribute.namespaceUri !== XSI_NAMESPACE)
        report(
          run,
          "cvc-type.3.1.1",
          attribute,
          `attribute '${qualifiedName(attribute)}' is not allowed: element '${qualifiedName(element)}' has the simple type ${type.name}`
        );
    const [firstChild] = children;
    if (firstChild !== undefined)
      report(
        run,
        "cvc-type.3.1.2",
        firstChild,
        `element '${qualifiedName(element)}' has the simple type ${type.name} and cannot contain elements`
      );
    else validateValue(run, element, textOf(element), type);
    return;
  }
  if (type.abstract) {
    report(
      run,
      "cvc-type.2",
      element,
      `the type ${type.name} of element '${qualifiedName(element)}' is abstract`
    );
    return;
  }
  validateAttributes(run, element, type);
  const content = type.content;
  if (content.kind === "simple") {
    const [firstChild] = children;
    if (firstChild !== undefined)
      report(
        run,
        "cvc-complex-type.2.2",
        firstChild,
        `element '${qualifiedName(element)}' has simple content (${type.name}) and cannot contain elements`
      );
    else validateValue(run, element, textOf(element), content.type);
    return;
  }
  if (!content.mixed && /[^ \t\n\r]/.test(textOf(element)))
    report(
      run,
      "cvc-complex-type.2.3",
      element,
      `element '${qualifiedName(element)}' cannot contain text: ${type.name} has element-only content`
    );
  if (content.particle === null) {
    const [firstChild] = children;
    if (firstChild !== undefined)
      report(
        run,
        "cvc-complex-type.2.1",
        firstChild,
        `element '${qualifiedName(element)}' must be empty (${type.name}), not contain '${qualifiedName(firstChild)}'`
      );
    return;
  }
  const matched = matchContent(run, element, children, content.model());
  children.forEach((child, index) =>
    validateMatched(run, child, matched[index])
  );
};

/** Validates a parsed document against the schema set; an empty list means valid. */
const validateXsd = (schema: SchemaSet, document: XmlDocument): XsdIssue[] => {
  const run: Run = { schema, issues: [], ids: new Set() };
  const root = documentElement(document);
  const declaration = schema.element(root.namespaceUri, root.localName);
  if (declaration === undefined)
    report(
      run,
      "cvc-elt.1",
      root,
      `no global declaration for the root element {${root.namespaceUri}}${root.localName}`
    );
  else validateElement(run, root, declaration);
  return run.issues;
};

export { loadXsd, validateXsd, XsdUnsupportedError };
export type { SchemaSet, XsdIssue };
