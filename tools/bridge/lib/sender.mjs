// Sends a batch of punches to Northgate's vendor-neutral endpoint (POST /v1/devices/ingest) with a device token.
// The answer decides what the bridge does next:
//   ok       Northgate took the batch (counts come back); remove it from the queue
//   auth     401: the token is wrong, replaced, or the device is switched off in Northgate; wait a long time, do not hammer
//   rejected 400 or 413: the batch itself is refused (the bridge checks every punch first, so this means a mismatch); set it aside
//   retry    a network error, 429 or 5xx: keep the batch and try again later
export async function send({ server, token, punches, timeoutMs = 30_000 }) {
  let res;
  try {
    res = await fetch(new URL("/v1/devices/ingest", server), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ punches }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    return { kind: "retry", reason: e.name === "TimeoutError" ? "timed out" : `network error: ${e.cause?.code ?? e.message}` };
  }
  const text = await res.text().catch(() => "");
  if (res.status === 200) {
    try {
      return { kind: "ok", counts: JSON.parse(text) };
    } catch {
      return { kind: "retry", reason: "Northgate answered 200 but not with counts (is the address a proxy page?)" };
    }
  }
  if (res.status === 401) return { kind: "auth", reason: "Northgate does not accept this device token (replaced, or the device is switched off)" };
  if (res.status === 400 || res.status === 413) return { kind: "rejected", reason: `Northgate refused the batch (HTTP ${res.status}): ${text.slice(0, 300)}` };
  return { kind: "retry", reason: `HTTP ${res.status}` };
}
