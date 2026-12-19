/**
 * An ISO Schematron interpreter for GİB's UBL-TR schematron. It follows what the ISO pipeline
 * (iso_dsdl_include, iso_abstract_expand, then the skeleton compiled to XSLT 2.0) does with
 * this schema:
 * - `sch:include href="file#id"` is replaced by the element with that id;
 * - `sch:extends rule="X"` copies abstract rule X's lets and assertions into the rule, and
 *   each issue is named after X;
 * - lets at schema and pattern level are global, evaluated with the document node as context;
 *   a schema-level let can be overridden as an XSLT parameter (GİB's `type`);
 * - within a pattern, a node is handled by the first rule whose context matches it (the
 *   skeleton gives earlier rules a higher template priority), visiting elements and attributes;
 * - rules written directly under sch:schema, outside any pattern, land in the template mode of
 *   the schema's first child pattern (both are numbered from their parent's position, 0), so
 *   they run as part of that pattern.
 * Anything else the standard allows (phases, diagnostics, abstract patterns) is rejected.
 */
import { readFileSync } from "node:fs";

import {
  attributeValue,
  childElements,
  documentElement,
  nodePath,
  parseXml,
} from "./xml";
import type { XmlDocument, XmlElement, XmlNamespaces } from "./xml";
import {
  collapseWhitespace,
  compileMatchPattern,
  compileXPath,
  createXPathEnvironment,
  effectiveBooleanValue,
  evaluateXPath,
  IMPLICIT_TIMEZONE_MINUTES,
  parseXsdDate,
  selectMatches,
  today,
  valueToString,
  XPathDynamicError,
} from "./xpath";
import type {
  CompiledXPath,
  XPathEnvironment,
  XPathNode,
  XPathValue,
  XsdDate,
} from "./xpath";

const SCHEMATRON_NAMESPACE = "http://purl.oclc.org/dsdl/schematron";

type MessagePart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "value-of"; readonly select: CompiledXPath };

type Assertion = {
  readonly kind: "assert" | "report";
  readonly test: CompiledXPath;
  readonly message: readonly MessagePart[];
  /** The abstract rule the assertion came from, else the rule's id or context. */
  readonly rule: string;
};

type Let = { readonly name: string; readonly value: CompiledXPath };

type Rule = {
  readonly context: CompiledXPath;
  readonly lets: readonly Let[];
  readonly assertions: readonly Assertion[];
};

type Pattern = { readonly id: string; readonly rules: readonly Rule[] };

type CompiledSchematron = {
  readonly globals: ReadonlyMap<string, CompiledXPath>;
  readonly patterns: readonly Pattern[];
};

type SchematronIssue = {
  readonly rule: string;
  readonly path: string;
  readonly message: string;
};

type SchematronOptions = {
  /** Overrides for schema-level lets, as XSLT parameters: each becomes that string. */
  readonly parameters?: ReadonlyMap<string, string>;
  /** The value of current-date(), YYYY-MM-DD; today in Türkiye when absent. */
  readonly today?: string;
};

type Located = { readonly element: XmlElement; readonly base: URL };

const isSchematron = (element: XmlElement, localName: string): boolean =>
  element.namespaceUri === SCHEMATRON_NAMESPACE &&
  element.localName === localName;

const required = (element: XmlElement, name: string): string => {
  const value = attributeValue(element, name);
  if (value === undefined)
    throw new Error(`sch:${element.localName} needs a '${name}' attribute`);
  return value;
};

const unsupported = (element: XmlElement, what: string): Error =>
  new Error(
    `unsupported schematron construct: ${what} (sch:${element.localName}, line ${element.line})`
  );

/** Reads a schematron schema and compiles every expression in it. */
const loadSchematron = (url: URL): CompiledSchematron => {
  const documents = new Map<string, XmlDocument>();
  const load = (target: URL): XmlDocument => {
    let document = documents.get(target.href);
    if (document === undefined) {
      document = parseXml(readFileSync(target, "utf8"));
      documents.set(target.href, document);
    }
    return document;
  };

  const findById = (node: XmlElement, id: string): XmlElement | undefined => {
    if (attributeValue(node, "id") === id) return node;
    for (const child of childElements(node)) {
      const found = findById(child, id);
      if (found !== undefined) return found;
    }
    return undefined;
  };

  /** An element's child elements, each sch:include replaced by what it points at. */
  const children = (located: Located): Located[] =>
    childElements(located.element).flatMap((child): Located[] => {
      if (!isSchematron(child, "include"))
        return [{ element: child, base: located.base }];
      const target = new URL(required(child, "href"), located.base);
      const fragment = decodeURIComponent(target.hash.slice(1));
      target.hash = "";
      const root = documentElement(load(target));
      const element = fragment === "" ? root : findById(root, fragment);
      if (element === undefined)
        throw new Error(
          `sch:include target '${target.href}#${fragment}' not found`
        );
      return [{ element, base: target }];
    });

  const schema: Located = { element: documentElement(load(url)), base: url };
  if (!isSchematron(schema.element, "schema"))
    throw new Error(`${url.href} is not an ISO schematron schema`);
  // GİB declares no query binding; its expressions are XPath 2.0 all the same.
  const binding = attributeValue(schema.element, "queryBinding");
  if (binding !== undefined && binding !== "xslt2" && binding !== "xpath2")
    throw unsupported(schema.element, `the query binding '${binding}'`);
  const all = children(schema);
  const top = all.filter(
    ({ element }) => element.namespaceUri === SCHEMATRON_NAMESPACE
  );

  // Namespaces apply to every expression, wherever sch:ns appears.
  const namespaces = new Map<string, string>();
  for (const { element } of top)
    if (isSchematron(element, "ns"))
      namespaces.set(required(element, "prefix"), required(element, "uri"));
  const scope: XmlNamespaces = namespaces;

  // Abstract rules, by id, wherever they are.
  const abstractRules = new Map<string, Located>();
  const patternChildren = new Map<XmlElement, Located[]>();
  for (const located of top) {
    const inner = isSchematron(located.element, "pattern")
      ? children(located)
      : [located];
    if (isSchematron(located.element, "pattern"))
      patternChildren.set(located.element, inner);
    for (const candidate of inner)
      if (
        isSchematron(candidate.element, "rule") &&
        attributeValue(candidate.element, "abstract") === "true"
      )
        abstractRules.set(required(candidate.element, "id"), candidate);
  }

  // Lets of the schema and of its patterns are global variables, as the skeleton makes them.
  const globals = new Map<string, CompiledXPath>();
  const addGlobal = (element: XmlElement): void => {
    const name = required(element, "name");
    if (globals.has(name))
      throw new Error(`the let '${name}' is declared twice`);
    globals.set(name, compileXPath(required(element, "value"), scope));
  };

  const checkVariables = (
    compiled: CompiledXPath,
    locals: ReadonlySet<string>
  ): CompiledXPath => {
    for (const name of compiled.variables)
      if (!globals.has(name) && !locals.has(name))
        throw new Error(
          `the variable $${name} is not declared (in: ${compiled.source})`
        );
    return compiled;
  };

  const compileMessage = (element: XmlElement): MessagePart[] =>
    element.children.flatMap((child): MessagePart[] => {
      if (child.kind === "text") return [{ kind: "text", text: child.value }];
      if (child.kind !== "element") return [];
      if (isSchematron(child, "value-of"))
        return [
          {
            kind: "value-of",
            select: compileXPath(required(child, "select"), scope),
          },
        ];
      if (isSchematron(child, "name")) {
        const path = attributeValue(child, "path");
        return [
          {
            kind: "value-of",
            select: compileXPath(
              path === undefined ? "name()" : `name(${path})`,
              scope
            ),
          },
        ];
      }
      throw unsupported(child, "markup inside a message");
    });

  const compileRule = (located: Located): Rule => {
    const context = compileMatchPattern(
      required(located.element, "context"),
      scope
    );
    const lets: Let[] = [];
    const assertions: Assertion[] = [];
    const ownName =
      attributeValue(located.element, "id") ??
      required(located.element, "context");
    const expand = (
      current: Located,
      rule: string,
      chain: readonly string[]
    ): void => {
      for (const child of children(current)) {
        const element = child.element;
        if (element.namespaceUri !== SCHEMATRON_NAMESPACE) continue;
        if (isSchematron(element, "let"))
          lets.push({
            name: required(element, "name"),
            value: compileXPath(required(element, "value"), scope),
          });
        else if (
          isSchematron(element, "assert") ||
          isSchematron(element, "report")
        ) {
          if (attributeValue(element, "diagnostics") !== undefined)
            throw unsupported(element, "diagnostics");
          assertions.push({
            kind: isSchematron(element, "assert") ? "assert" : "report",
            test: compileXPath(required(element, "test"), scope),
            message: compileMessage(element),
            rule,
          });
        } else if (isSchematron(element, "extends")) {
          if (attributeValue(element, "href") !== undefined)
            throw unsupported(element, "extends with href");
          const target = required(element, "rule");
          const abstract = abstractRules.get(target);
          if (abstract === undefined)
            throw new Error(`sch:extends names the unknown rule '${target}'`);
          if (chain.includes(target))
            throw new Error(`sch:extends cycle through '${target}'`);
          expand(abstract, target, [...chain, target]);
        } else if (
          !isSchematron(element, "p") &&
          !isSchematron(element, "title")
        )
          throw unsupported(element, "this element inside a rule");
      }
    };
    expand(located, ownName, []);
    const locals = new Set(lets.map((item) => item.name));
    checkVariables(context, new Set());
    for (const item of lets) checkVariables(item.value, locals);
    for (const assertion of assertions) {
      checkVariables(assertion.test, locals);
      for (const part of assertion.message)
        if (part.kind === "value-of") checkVariables(part.select, locals);
    }
    return { context, lets, assertions };
  };

  const isConcreteRule = (element: XmlElement): boolean =>
    isSchematron(element, "rule") &&
    attributeValue(element, "abstract") !== "true";

  for (const located of top) {
    if (isSchematron(located.element, "let")) addGlobal(located.element);
    for (const child of patternChildren.get(located.element) ?? [])
      if (isSchematron(child.element, "let")) addGlobal(child.element);
  }

  const patterns: { id: string; rules: Rule[] }[] = [];
  const looseRules: Rule[] = [];
  for (const located of top) {
    const element = located.element;
    if (isSchematron(element, "pattern")) {
      if (
        attributeValue(element, "abstract") === "true" ||
        attributeValue(element, "is-a") !== undefined ||
        attributeValue(element, "documents") !== undefined
      )
        throw unsupported(element, "abstract patterns and pattern documents");
      const rules: Rule[] = [];
      for (const child of patternChildren.get(element) ?? []) {
        if (isConcreteRule(child.element)) rules.push(compileRule(child));
        else if (
          child.element.namespaceUri === SCHEMATRON_NAMESPACE &&
          !["rule", "let", "p", "title"].includes(child.element.localName)
        )
          throw unsupported(child.element, "this element inside a pattern");
      }
      patterns.push({
        id: attributeValue(element, "id") ?? `#${patterns.length + 1}`,
        rules,
      });
    } else if (isConcreteRule(element)) looseRules.push(compileRule(located));
    else if (!["ns", "let", "rule", "p", "title"].includes(element.localName))
      throw unsupported(element, "this element in the schema");
  }
  if (looseRules.length > 0) {
    const first = all[0];
    const firstPattern = patterns[0];
    if (
      first === undefined ||
      !isSchematron(first.element, "pattern") ||
      firstPattern === undefined
    )
      throw unsupported(
        schema.element,
        "rules outside a pattern when the schema does not start with a pattern"
      );
    firstPattern.rules.push(...looseRules);
  }
  return { globals, patterns };
};

/** Validates a parsed document; issues come pattern by pattern, in document order. */
const validateSchematron = (
  schema: CompiledSchematron,
  document: XmlDocument,
  options: SchematronOptions = {}
): SchematronIssue[] => {
  let currentDate: XsdDate = today();
  if (options.today !== undefined) {
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(options.today)
      ? parseXsdDate(options.today)
      : null;
    if (parsed === null)
      throw new Error(
        `today must be a YYYY-MM-DD date, not '${options.today}'`
      );
    // current-date() carries the implicit timezone.
    currentDate = { ...parsed, timezone: IMPLICIT_TIMEZONE_MINUTES };
  }
  const parameters = options.parameters ?? new Map<string, string>();
  for (const name of parameters.keys())
    if (!schema.globals.has(name))
      throw new Error(`the schema has no let '${name}' to set as a parameter`);

  // Globals are evaluated on first use, as XSLT evaluates global variables.
  const globalValues = new Map<string, XPathValue>();
  const evaluating = new Set<string>();
  const cache: XPathEnvironment["cache"] = new Map();
  const globalValue = (name: string): XPathValue => {
    const known = globalValues.get(name);
    if (known !== undefined) return known;
    const parameter = parameters.get(name);
    const compiled = schema.globals.get(name);
    let value: XPathValue;
    if (parameter !== undefined) value = [{ type: "string", value: parameter }];
    else if (compiled === undefined)
      throw new Error(`the variable $${name} is not declared`);
    else {
      if (evaluating.has(name))
        throw new Error(`the let '${name}' depends on itself`);
      evaluating.add(name);
      value = evaluateXPath(compiled, document, globalEnvironment);
      evaluating.delete(name);
    }
    globalValues.set(name, value);
    return value;
  };
  const globalEnvironment = createXPathEnvironment({
    variable: globalValue,
    currentDate,
    cache,
  });
  let locals = new Map<string, XPathValue>();
  const ruleEnvironment = createXPathEnvironment({
    variable: (name) => locals.get(name) ?? globalValue(name),
    currentDate,
    cache,
  });

  const issues: SchematronIssue[] = [];
  const message = (parts: readonly MessagePart[], node: XPathNode): string =>
    collapseWhitespace(
      parts
        .map((part) =>
          part.kind === "text"
            ? part.text
            : valueToString(evaluateXPath(part.select, node, ruleEnvironment))
        )
        .join("")
    );

  for (const pattern of schema.patterns) {
    const handler = new Map<XPathNode, Rule>();
    for (const rule of pattern.rules)
      for (const node of selectMatches(
        rule.context,
        document,
        globalEnvironment
      ))
        if (!handler.has(node)) handler.set(node, rule);
    const fired = [...handler].sort(([a], [b]) => a.order - b.order);
    for (const [node, rule] of fired) {
      if (node.kind === "namespace") continue;
      const path = nodePath(node);
      // A dynamic error would stop Saxon's transformation: the document cannot pass, so it
      // becomes an issue of the rule that raised it.
      const failure = (rule: string, error: unknown, source: string): void => {
        if (!(error instanceof XPathDynamicError)) throw error;
        issues.push({
          rule,
          path,
          message: `${error.message} (evaluating ${source})`,
        });
      };
      locals = new Map();
      try {
        for (const item of rule.lets)
          locals.set(
            item.name,
            evaluateXPath(item.value, node, ruleEnvironment)
          );
      } catch (error) {
        failure(rule.assertions[0]?.rule ?? "let", error, "a rule let");
        continue;
      }
      for (const assertion of rule.assertions)
        try {
          const holds = effectiveBooleanValue(
            evaluateXPath(assertion.test, node, ruleEnvironment)
          );
          if (assertion.kind === "assert" ? !holds : holds)
            issues.push({
              rule: assertion.rule,
              path,
              message: message(assertion.message, node),
            });
        } catch (error) {
          failure(assertion.rule, error, assertion.test.source);
        }
    }
  }
  return issues;
};

export { loadSchematron, validateSchematron };
export type { CompiledSchematron, SchematronIssue, SchematronOptions };
