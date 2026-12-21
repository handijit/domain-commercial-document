import { ProgramRefusalError } from "@handijitcom/app-kit";
import { isCommercialDocumentError } from "@handijitcom/domain-commercial-document";
import { useEffect, useRef, useState } from "react";

/** What a screen reads through its port. */
type Load<T> = {
  /** The last answer; it stays on screen while it is read again. */
  readonly data: T | null;
  readonly error: unknown;
  readonly reload: () => void;
};

/** Reads when `key` changes and on `reload`; an answer that comes after a newer one is dropped. */
const useLoad = <T>(load: () => T | Promise<T>, key: string): Load<T> => {
  const [state, setState] = useState<Pick<Load<T>, "data" | "error">>({
    data: null,
    error: null,
  });
  const [round, setRound] = useState(0);
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  useEffect(() => {
    let isCurrent = true;
    const settle = (next: Pick<Load<T>, "data" | "error">): void => {
      if (isCurrent) setState(next);
    };
    void (async () => {
      try {
        settle({ data: await latest.current(), error: null });
      } catch (error) {
        settle({ data: null, error });
      }
    })();
    return () => {
      isCurrent = false;
    };
  }, [key, round]);
  return {
    ...state,
    reload: () => {
      setState((shown) => ({ ...shown, error: null }));
      setRound((value) => value + 1);
    },
  };
};

/** A refusal's own sentence; for anything else the screen's, never a technical text. */
const sentenceOf = (error: unknown, fallback: string): string =>
  error instanceof ProgramRefusalError || isCommercialDocumentError(error)
    ? error.message
    : fallback;

export { sentenceOf, useLoad };
