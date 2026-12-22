// Which IP addresses the server may connect to when it pulls from a time clock (D326). A customer's HR can type any address into a device, so
// without a rule the server could be pointed at its own internal network. Pulling is OFF unless DEVICE_PULL_ENABLED=true, a host must be an IPv4
// address (never a name, so there is no DNS trick), and it must lie inside DEVICE_PULL_ALLOWED_CIDRS (default: the private LAN ranges). The
// loopback, link-local (cloud metadata) and public ranges are therefore refused unless the operator lists them.

export interface PullConfig {
  enabled: boolean;
  cidrs: string[];
}
export const DEFAULT_PULL_CIDRS = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"];

export function pullConfigFromEnv(env: Record<string, string | undefined>): PullConfig {
  const list = (env["DEVICE_PULL_ALLOWED_CIDRS"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return { enabled: env["DEVICE_PULL_ENABLED"] === "true", cidrs: list.length > 0 ? list : DEFAULT_PULL_CIDRS };
}

const OCTETS = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
export function ipv4ToInt(ip: string): number | null {
  const m = OCTETS.exec(ip.trim());
  if (!m) return null;
  const o = m.slice(1).map(Number);
  if (o.some((n) => n > 255)) return null;
  // no leading zeros ("010.0.0.1" is read differently by different tools)
  if (m.slice(1).some((p) => p.length > 1 && p.startsWith("0"))) return null;
  return ((o[0]! << 24) | (o[1]! << 16) | (o[2]! << 8) | o[3]!) >>> 0;
}
export function inCidr(ip: string, cidr: string): boolean {
  const [base, bitsText] = cidr.split("/");
  const a = ipv4ToInt(ip);
  const b = ipv4ToInt(base ?? "");
  const bits = bitsText === undefined ? 32 : Number(bitsText);
  if (a === null || b === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}
/** Null when the address may be pulled from, otherwise the reason in plain words. */
export function pullHostProblem(host: string, cfg: PullConfig): string | null {
  if (ipv4ToInt(host) === null) return "Enter the device's IPv4 address, like 192.168.1.50 (a name is not accepted).";
  if (!cfg.cidrs.some((c) => inCidr(host, c))) return `${host} is outside the address ranges this server is allowed to connect to (${cfg.cidrs.join(", ")}). Ask the administrator to allow the range.`;
  return null;
}

/** An allow-list entry for a device that pushes to us: one IPv4 address or an IPv4 range like 192.168.1.0/24 (no /0 to /7: that is "everyone"). */
export function allowedIpProblem(entry: string): string | null {
  const [base, bits, extra] = entry.trim().split("/");
  if (extra !== undefined || ipv4ToInt(base ?? "") === null) return `"${entry}" is not an IPv4 address or range like 192.168.1.0/24.`;
  if (bits !== undefined && !(/^\d{1,2}$/.test(bits) && Number(bits) >= 8 && Number(bits) <= 32)) return `"${entry}": the range size must be from /8 to /32.`;
  return null;
}
/** Is the caller's address on the list? An empty list allows everyone. An IPv4-mapped IPv6 address is read as IPv4; any other IPv6 address is refused when a list is set. */
export function ipOnList(list: readonly string[], callerIp: string): boolean {
  if (list.length === 0) return true;
  const ip = callerIp.trim().replace(/^::ffff:/i, "");
  return list.some((e) => inCidr(ip, e.trim()));
}
