/**
 * Validates a UBL-TR invoice as GİB does, for the invoice tests: against GİB's UBL-TR 1.2.1 XSD
 * set and GİB's schematron, both vendored under __tests__/fixtures/ubl-tr. The schemas are read
 * and compiled once per process, on first use.
 */
import { loadSchematron, validateSchematron } from "./schematron";
import type { CompiledSchematron } from "./schematron";
import { documentElement, nodePath, parseXml, XmlSyntaxError } from "./xml";
import type { XmlDocument } from "./xml";
import { loadXsd, validateXsd } from "./xsd";
import type { SchemaSet } from "./xsd";

type UblIssue = {
  readonly source: "xsd" | "schematron";
  /** The XSD validation rule ("cvc-complex-type.2.4.a") or the schematron's abstract rule id. */
  readonly rule: string;
  readonly path: string;
  readonly message: string;
};

type SchematronType = "efatura" | "earchive";

const FIXTURES = new URL("../../fixtures/ubl-tr/", import.meta.url);
const INVOICE_NAMESPACE =
  "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2";

let invoiceSchema: SchemaSet | undefined;
let invoiceSchematron: CompiledSchematron | undefined;

const schema = (): SchemaSet =>
  (invoiceSchema ??= loadXsd(
    new URL("xsdrt/maindoc/UBL-Invoice-2.1.xsd", FIXTURES)
  ));

const schematron = (): CompiledSchematron =>
  (invoiceSchematron ??= loadSchematron(
    new URL("schematron/UBL-TR_Main_Schematron.xml", FIXTURES)
  ));

/** A document that is not well-formed is one issue: what the parser objected to. */
const parse = (
  xml: string,
  source: UblIssue["source"]
): { readonly document: XmlDocument } | { readonly issue: UblIssue } => {
  try {
    return { document: parseXml(xml) };
  } catch (error) {
    if (!(error instanceof XmlSyntaxError)) throw error;
    return {
      issue: {
        source,
        rule: "xml-well-formed",
        path: "/",
        message: error.message,
      },
    };
  }
};

/** The XSD issues of an invoice: an empty list when GİB's schema accepts it. */
const validateInvoiceXsd = (xml: string): readonly UblIssue[] => {
  const parsed = parse(xml, "xsd");
  if ("issue" in parsed) return [parsed.issue];
  const root = documentElement(parsed.document);
  // The schema set declares many global elements; only an Invoice is an invoice.
  if (root.namespaceUri !== INVOICE_NAMESPACE || root.localName !== "Invoice")
    return [
      {
        source: "xsd",
        rule: "cvc-elt.1",
        path: nodePath(root),
        message: `the root element is {${root.namespaceUri}}${root.localName}, not an Invoice`,
      },
    ];
  return validateXsd(schema(), parsed.document).map((issue) => ({
    source: "xsd",
    ...issue,
  }));
};

/**
 * The schematron issues of an invoice. GİB's schema declares `<let name="type"
 * value="efatura"/>`, an XPath that selects nothing, which its rules read as e-Fatura; e-Arşiv
 * producers run it with the parameter type='earchive', as `type: "earchive"` does here.
 * `today` (YYYY-MM-DD) is current-date(), against which issue dates are checked.
 */
const validateInvoiceSchematron = (
  xml: string,
  options: { readonly type: SchematronType; readonly today?: string }
): readonly UblIssue[] => {
  const parsed = parse(xml, "schematron");
  if ("issue" in parsed) return [parsed.issue];
  return validateSchematron(schematron(), parsed.document, {
    parameters:
      options.type === "earchive"
        ? new Map([["type", "earchive"]])
        : new Map<string, string>(),
    ...(options.today === undefined ? {} : { today: options.today }),
  }).map((issue) => ({ source: "schematron", ...issue }));
};

export { validateInvoiceSchematron, validateInvoiceXsd };
export type { SchematronType, UblIssue };
