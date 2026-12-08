import { useState } from "react";
import { download, type LeaveFile } from "./api";
import { Icon } from "./icons";
import { ErrorNote, Field, messageOf } from "./ui";
import { readBase64 } from "./staff/shared";

// Files on a leave request (D322): the picker on the filing form, and the chips an approver or the person clicks to open one.

export const LEAVE_FILE_TYPES = "application/pdf,image/png,image/jpeg,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const LEAVE_MAX_FILES = 3;
export const LEAVE_MAX_BYTES = 3 * 1024 * 1024;

/** The files as the API takes them. */
export async function leaveFilesBody(files: File[]): Promise<Array<{ filename: string; contentType: string; contentBase64: string }>> {
  return Promise.all(files.map(async (f) => ({ filename: f.name, contentType: f.type, contentBase64: await readBase64(f) })));
}

/** The attachment box of the filing form. `mode` is the company's choice for the leave type; "off" shows nothing. */
export function LeaveAttachPicker({ mode, after, unit, files, onChange }: { mode: "optional" | "required"; after?: string | null | undefined; unit?: string | undefined; files: File[]; onChange: (f: File[]) => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  function add(list: FileList | null) {
    if (!list || list.length === 0) return;
    const next = [...files];
    setProblem(null);
    for (const f of Array.from(list)) {
      if (f.size > LEAVE_MAX_BYTES) setProblem(`${f.name} is over 3 MB.`);
      else if (next.length >= LEAVE_MAX_FILES) setProblem(`At most ${LEAVE_MAX_FILES} files.`);
      else next.push(f);
    }
    onChange(next);
  }
  return (
    <Field
      label={mode !== "required" ? "Supporting file (optional)" : after ? `Supporting file (needed if more than ${Number(after)} ${unit === "hours" ? "hours" : "days"})` : "Supporting file (needed for this leave)"}
      hint={`PDF, PNG, JPEG or Word, up to 3 MB each, at most ${LEAVE_MAX_FILES} files. Your manager and HR can open them.`}
      error={problem}
    >
      {(p) => (
        <>
          <input {...p} type="file" multiple accept={LEAVE_FILE_TYPES} onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
          {files.length > 0 ? (
            <ul className="kpi-chips" aria-label="Files to send">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`}>
                  <span>{f.name}</span>
                  <button type="button" className="ghost" onClick={() => onChange(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </Field>
  );
}

/** The files already on a request, each opening on click. */
export function LeaveFileChips({ files }: { files: LeaveFile[] | undefined }) {
  const [error, setError] = useState<string | null>(null);
  if (!files || files.length === 0) return null;
  return (
    <>
      <span className="kpi-files">
        {files.map((f) => (
          <button key={f.id} type="button" className="kpi-chip" onClick={() => { setError(null); download(`/v1/leave/files/${f.id}`, f.fileName).catch((e) => setError(messageOf(e))); }} aria-label={`Open ${f.fileName}`} title={f.fileName}>
            <Icon name="download" />
            <span>{f.fileName}</span>
          </button>
        ))}
      </span>
      <ErrorNote error={error} />
    </>
  );
}
