import { createTextsContext } from "@handijitcom/app-kit/react";
import type { TextsProviderProps } from "@handijitcom/app-kit/react";
import { COMMERCIAL_DOCUMENT_TEXTS } from "@handijitcom/domain-commercial-document";
import type { CommercialDocumentTexts } from "@handijitcom/domain-commercial-document";

// The one text pattern of every package (app-kit's `createTextsContext`): a provider lays a
// program's words over the provider above it, the same words the service, the validation and
// the printed layouts use.
const { TextsProvider, useTexts } = createTextsContext(
  COMMERCIAL_DOCUMENT_TEXTS,
  { name: "CommercialDocumentTexts" }
);

/** Props of `CommercialDocumentTextsProvider`: the words to replace and the parts below it. */
type CommercialDocumentTextsProviderProps =
  TextsProviderProps<CommercialDocumentTexts>;

/** Gives every part below it the program's words, over those of a provider above. */
const CommercialDocumentTextsProvider = TextsProvider;

/** The words of the nearest `CommercialDocumentTextsProvider`, or the Turkish defaults. */
const useCommercialDocumentTexts = (): CommercialDocumentTexts => useTexts();

export type { CommercialDocumentTextsProviderProps };
export { CommercialDocumentTextsProvider, useCommercialDocumentTexts };
