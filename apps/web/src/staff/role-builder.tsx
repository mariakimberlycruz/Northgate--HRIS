import { useState } from "react";
import { request } from "../api";
import { AddButton, Confirm, Dialog, Form, IconAction, TextField, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Loading, useLoad } from "../ui";

// Roles the company makes itself (D327): the owner names a role and ticks the access areas, each showing the tabs it opens. Built-in roles are
// listed but cannot be changed. The API builds the role only from its own list of areas and decides who may; this screen only sends the choices.

interface Area {
  id: string;
  label: string;
  description: string;
  tabs: string[];
  sensitive: boolean;
  requires: string | null;
}
export interface RoleItem {
  id: string;
  key: string;
  name: string;
  custom?: boolean;
  areas?: string[];
  people?: number;
}

export function RoleBuilderCard({ roles, onChanged }: { roles: RoleItem[]; onChanged: () => void }) {
  const areas = useLoad(() => request<{ areas: Area[] }>("GET", "/v1/roles/areas"), []);
  const [editing, setEditing] = useState<RoleItem | "new" | null>(null);
  const [removing, setRemoving] = useState<RoleItem | null>(null);
  const act = useAction();
  const custom = roles.filter((r) => r.custom);
  const labelOf = (id: string) => areas.data?.areas.find((a) => a.id === id)?.label ?? id;
  return (
    <Card
      title="Roles you made"
      info={<p>Make a role for one person or a group by choosing what they can open. Each choice lists the tabs it shows. Everyone keeps their own time, leave and payslips. Salary and bank details are never shown through a role made here. Roles with sensitive areas need two-step sign-in, and only an owner can give them.</p>}
      action={<AddButton label="Make a role" onClick={() => setEditing("new")} />}
    >
      {areas.loading ? <Loading what="access areas" /> : <ErrorNote error={areas.error} />}
      <ErrorNote error={act.error} />
      <DataTable caption="Roles made by this company" filter={false}>
        <thead>
          <tr>
            <th scope="col">Role</th>
            <th scope="col">They can open</th>
            <th scope="col">People</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {custom.length === 0 ? (
            <tr>
              <td colSpan={4}>No roles of your own yet.</td>
            </tr>
          ) : (
            custom.map((r) => (
              <tr key={r.id}>
                <th scope="row">{r.name}</th>
                <td>{(r.areas ?? []).length === 0 ? "Only their own work" : (r.areas ?? []).map(labelOf).join(", ")}</td>
                <td>{r.people ?? 0}</td>
                <td>
                  <div className="row">
                    <IconAction icon="edit" label={`Edit ${r.name}`} tip="Edit" onClick={() => setEditing(r)} />
                    <button type="button" onClick={() => setRemoving(r)} aria-label={`Delete ${r.name}`}>
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </DataTable>
      {editing && areas.data ? (
        <RoleForm
          role={editing === "new" ? null : editing}
          areas={areas.data.areas}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            onChanged();
          }}
        />
      ) : null}
      {removing ? (
        <Confirm
          title={`Delete ${removing.name}?`}
          confirmLabel="Delete role"
          busy={act.busy}
          error={act.error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            const r = await act.run(() => request("DELETE", `/v1/roles/${removing.id}`));
            if (r !== undefined) {
              setRemoving(null);
              onChanged();
            }
          }}
        >
          <p>The role is removed. It can only be deleted while no one holds it.</p>
        </Confirm>
      ) : null}
    </Card>
  );
}

function RoleForm({ role, areas, onClose, onDone }: { role: RoleItem | null; areas: Area[]; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(role?.name ?? "");
  const [picked, setPicked] = useState<string[]>(role?.areas ?? []);
  const act = useAction();
  const title = role ? `Edit ${role.name}` : "Make a role";
  const toggle = (a: Area, on: boolean) =>
    setPicked((s) => {
      if (on) return s.includes(a.id) ? s : [...s, a.id, ...(a.requires && !s.includes(a.requires) ? [a.requires] : [])];
      // unticking an area also unticks the ones that need it
      return s.filter((x) => x !== a.id && areas.find((y) => y.id === x)?.requires !== a.id);
    });
  const sensitive = picked.some((id) => areas.find((a) => a.id === id)?.sensitive);
  return (
    <Dialog title={title} onClose={onClose}>
      <Form
        label={title}
        onSubmit={async () => {
          const body = { name: name.trim(), areas: picked };
          const r = await act.run(() => (role ? request("PATCH", `/v1/roles/${role.id}`, body) : request("POST", "/v1/roles", body)));
          if (r !== undefined) onDone();
        }}
      >
        <TextField label="Role name" value={name} onChange={setName} hint="For example IT support or Records clerk" required maxLength={60} autoComplete="off" />
        <fieldset>
          <legend>What they can open</legend>
          {areas.map((a) => (
            <label key={a.id} className="check">
              <input type="checkbox" checked={picked.includes(a.id)} onChange={(e) => toggle(a, e.target.checked)} />
              <span>
                <strong>{a.label}</strong>
                <br />
                <small className="muted">
                  {a.description} Tabs: {a.tabs.join(", ")}.
                </small>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="hint">{sensitive ? "This role needs two-step sign-in, and only an owner can give it to someone." : "With nothing chosen, the person only has their own time, leave and payslips."}</p>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || name.trim().length < 2}>
            {role ? "Save" : "Make role"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}
