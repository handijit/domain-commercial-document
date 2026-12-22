import { fillText } from "@handijitcom/app-kit";
import type { DocumentIssue } from "@handijitcom/domain-commercial-document";
import { Alert, Button, UISize, UIVariant } from "@handijitcom/ui";
import type { ReactElement } from "react";

import { useCommercialDocumentTexts } from "./texts-context";

/** Props of `IssueList`. */
type IssueListProps = {
  readonly issues: readonly DocumentIssue[];
  /** Takes the user to the issue's field. */
  readonly onSelect: (issue: DocumentIssue) => void;
};

/**
 * What stops the draft from being final, each a button that takes the user to its field; a
 * polite live region, so a screen reader hears it change.
 */
const IssueList = ({ issues, onSelect }: IssueListProps): ReactElement => {
  const t = useCommercialDocumentTexts().editor;
  return (
    <section aria-label={t.issues} aria-live="polite">
      {issues.length === 0 ? (
        <Alert tone="success">{t.noIssues}</Alert>
      ) : (
        <Alert tone="danger" title={t.issues}>
          <ul className="hd-commercialdocument-issues">
            {issues.map((issue, index) => (
              <li key={`${issue.code}-${String(issue.line)}-${String(index)}`}>
                <Button
                  type="button"
                  variant={UIVariant.GHOST}
                  size={UISize.SMALL}
                  onClick={() => {
                    onSelect(issue);
                  }}
                >
                  {issue.line === null
                    ? issue.message
                    : fillText(t.lineIssue, {
                        line: issue.line + 1,
                        message: issue.message,
                      })}
                </Button>
              </li>
            ))}
          </ul>
        </Alert>
      )}
    </section>
  );
};

export { IssueList };
export type { IssueListProps };
