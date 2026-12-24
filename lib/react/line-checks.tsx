import { Checkbox } from "@handijitcom/ui";
import { useId } from "react";
import type { ReactElement } from "react";

/** A line to choose, by its place in the document. */
type LineCheck = {
  readonly index: number;
  readonly name: string;
  readonly isChosen: boolean;
};

/** Which of the lines a choice is for. */
const LineChecks = ({
  checks,
  label,
  onChange,
}: {
  readonly label: string;
  readonly checks: readonly LineCheck[];
  readonly onChange: (index: number, isChosen: boolean) => void;
}): ReactElement => {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id}>
      <span id={id} className="hd-commercialdocument-vat__label">
        {label}
      </span>
      <div className="hd-commercialdocument-vat__lines">
        {checks.map(({ index, isChosen, name }) => (
          <Checkbox
            key={index}
            label={name}
            checked={isChosen}
            onChange={(event) => {
              onChange(index, event.target.checked);
            }}
          />
        ))}
      </div>
    </div>
  );
};

export { LineChecks };
export type { LineCheck };
