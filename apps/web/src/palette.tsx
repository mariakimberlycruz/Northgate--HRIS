import { useEffect, useState } from "react";
import { request, type DirectoryItem, type Me } from "./api";
import { Dialog } from "./kit";
import { can, SECTION_LABEL, staffCan, type RouteDef } from "./routes";
import { Field } from "./ui";

// Search or run a command (Ctrl K): jump to any screen the person may use, or find a person in the directory. Opening a result changes
// the address, which closes the dialog.

export function CommandPalette({ me, routes, labelOf, onClose }: { me: Me; routes: RouteDef[]; labelOf: (r: RouteDef) => string; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [people, setPeople] = useState<DirectoryItem[]>([]);
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    if (term.length < 2 || !can("directory.read")(me)) {
      setPeople([]);
      return;
    }
    let live = true;
    request<{ items: DirectoryItem[] }>("GET", `/v1/directory?limit=8&q=${encodeURIComponent(term)}`).then((r) => live && setPeople(r.items), () => live && setPeople([]));
    return () => {
      live = false;
    };
  }, [term, me]);
  const t = term.toLowerCase();
  const screens = routes.filter((r) => !t || `${labelOf(r)} ${SECTION_LABEL[r.section]}`.toLowerCase().includes(t)).slice(0, 30);
  const personHref = (p: DirectoryItem) => (staffCan("employee.read")(me) ? `#/people/${p.id}` : `#/directory?q=${encodeURIComponent(p.name)}`);
  return (
    <Dialog title="Search or run a command" onClose={onClose}>
      <Field label="Search screens and people">{(p) => <input {...p} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />}</Field>
      {people.length > 0 ? (
        <>
          <h3 className="label">People</h3>
          <ul className="palette-list">
            {people.map((p) => (
              <li key={p.id}>
                <a href={personHref(p)}>
                  <span>{p.name}</span>
                  <span className="mono">{[p.position, p.department].filter(Boolean).join(" · ")}</span>
                </a>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <h3 className="label">Screens</h3>
      {screens.length === 0 ? <p className="muted">Nothing matches.</p> : null}
      <ul className="palette-list">
        {screens.map((r) => (
          <li key={r.pattern}>
            <a href={`#${r.pattern}`}>
              <span>{labelOf(r)}</span>
              <span className="mono">{SECTION_LABEL[r.section]}</span>
            </a>
          </li>
        ))}
      </ul>
      <button type="button" onClick={onClose}>
        Close
      </button>
    </Dialog>
  );
}
