import { useState, type ReactNode } from "react";
import { Dialog, useAction } from "../kit";
import { ErrorNote, Field } from "../ui";
import { Icon } from "../icons";
import { SpreadsheetField } from "./shared";

// A bulk import in a modal, step by step (D299, D300): 1 get the file ready, 2 choose it (or paste its text), 3 check it (nothing changes),
// then apply. Every import card opens one of these, so they all work the same way. The card keeps the column guide and the downloads.

export interface ImportOutcome {
  dryRun: boolean;
  total: number;
  rejected: number;
}

export function ImportModal<R extends ImportOutcome>({
  title,
  prepare,
  fileLabel,
  pasteLabel,
  extra,
  run,
  applyReady = (r) => r.rejected === 0,
  checkLabel = "Check the file (dry run)",
  applyLabel = () => "Apply",
  report: renderReport,
  onApplied,
  onClose,
}: {
  title: string;
  /** step 1: what to download or fill in */
  prepare: ReactNode;
  fileLabel: string;
  pasteLabel: string;
  /** more fields for this import (for example a reason), shown before the check */
  extra?: ReactNode;
  run: (csv: string, dryRun: boolean) => Promise<R>;
  /** whether a finished check lets the person apply (default: only when no row has a problem) */
  applyReady?: (r: R) => boolean;
  checkLabel?: string;
  applyLabel?: (checked: R | null) => string;
  /** the result: a sentence and, if any, the rows with problems */
  report: (r: R) => ReactNode;
  /** after applying: a short line for the card ("12 set, 0 with problems, of 12 rows") */
  onApplied: (r: R) => string;
  onClose: () => void;
}) {
  const [csv, setCsv] = useState("");
  const [fromFile, setFromFile] = useState(false);
  const [result, setResult] = useState<R | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const act = useAction();
  const reset = (text: string) => {
    setCsv(text);
    setResult(null);
    setChecked(null);
  };
  async function go(dryRun: boolean) {
    const r = await act.run(() => run(csv, dryRun));
    if (r) {
      setResult(r);
      setChecked(dryRun && applyReady(r) ? csv : null);
      if (!dryRun) onApplied(r);
    }
  }
  const ready = checked === csv && csv.trim() !== "";
  const applied = result !== null && !result.dryRun;
  return (
    <Dialog title={title} onClose={onClose}>
      <ol className="imp-steps">
        <li>
          <span className="imp-n">1</span>
          <span>{prepare}</span>
        </li>
        <li>
          <span className="imp-n">2</span>
          <span>Choose your file, or paste its text.</span>
        </li>
      </ol>
      <div className="import-drop">
        <SpreadsheetField
          label={fileLabel}
          onText={(text) => {
            setFromFile(true);
            reset(text);
          }}
        />
      </div>
      <details className="imp-paste" open={csv !== "" && !fromFile ? true : undefined}>
        <summary>Or paste the CSV text</summary>
        <Field label={pasteLabel}>
          {(p) => (
            <textarea
              {...p}
              rows={4}
              value={csv}
              onChange={(e) => {
                setFromFile(false);
                reset(e.target.value);
              }}
            />
          )}
        </Field>
      </details>
      {extra}
      <ol className="imp-steps">
        <li>
          <span className="imp-n">3</span>
          <span>Check the file. Nothing changes yet; then apply.</span>
        </li>
      </ol>
      <ErrorNote error={act.error} />
      {result ? (
        <div role="status" className={`imp-result ${result.rejected > 0 ? "imp-bad" : "imp-ok"}`}>
          {renderReport(result)}
        </div>
      ) : null}
      <div className="row imp-actions">
        {applied ? (
          <button type="button" className="primary" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button type="button" className={ready ? "" : "primary"} onClick={() => void go(true)} disabled={!csv.trim() || act.busy}>
              {checkLabel}
            </button>
            <button type="button" className={ready ? "primary" : ""} onClick={() => void go(false)} disabled={!ready || act.busy}>
              {applyLabel(result && result.dryRun ? result : null)}
            </button>
            <button type="button" onClick={onClose}>
              Cancel
            </button>
          </>
        )}
      </div>
    </Dialog>
  );
}

/** The card's button that opens the import, and the last import's result under it. */
export function ImportButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="primary" onClick={onClick}>
      <Icon name="upload" />
      Import file…
    </button>
  );
}
