import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { DomainError } from "./errors.js";

/** Is this resolved address private, loopback, link-local (cloud metadata), carrier-grade NAT or otherwise not a public internet address? */
export function isPrivateAddress(addr: string): boolean {
  const a = addr.toLowerCase();
  if (isIP(a) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) return isPrivateAddress(mapped[1]!);
    return a === "::" || a === "::1" || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || a.startsWith("::ffff:");
  }
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (!m) return true; // not an address we understand: refuse
  const [x, y] = [Number(m[1]), Number(m[2])];
  return x === 0 || x === 10 || x === 127 || x >= 224 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127) || (x === 192 && y === 0) || (x === 198 && (y === 18 || y === 19));
}

/** Resolve a host name now and refuse it when any answer is a private address (a public-looking name can point inside the network). */
export async function assertHostResolvesPublic(host: string, code: string, message: string): Promise<void> {
  const h = host.replace(/^\[|\]$/g, "");
  const addrs = isIP(h) ? [{ address: h }] : await lookup(h, { all: true, verbatim: true }).catch(() => []);
  if (addrs.length === 0 || addrs.some((r) => isPrivateAddress(r.address))) throw new DomainError(400, code, message);
}
