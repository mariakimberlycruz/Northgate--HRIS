// What the bridge remembers between runs, in one JSON file: for each device where it stopped reading (the cursor) and the punches it read but
// Northgate has not accepted yet (the queue). The queue is what makes the bridge safe when the internet is down: nothing is lost, it is sent later.
// The file is written to a temporary name and then renamed, so a power cut never leaves half a file.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export async function loadState(path) {
  try {
    const s = JSON.parse(await readFile(path, "utf8"));
    if (s && s.version === 1 && s.devices && typeof s.devices === "object") return s;
  } catch (e) {
    if (e.code !== "ENOENT") throw new Error(`state file ${path} cannot be read (${e.message}). Move it away to start fresh; punches already queued in it would be lost`);
  }
  return { version: 1, devices: {} };
}

export async function saveState(path, state) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(state), "utf8");
  await rename(tmp, path);
}

export const deviceState = (state, name) => (state.devices[name] ??= { cursor: null, pending: [], lastRun: 0, retryAt: 0, failures: 0 });
