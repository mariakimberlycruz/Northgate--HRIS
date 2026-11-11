import net from "node:net";

export type ScanProvider = "clamav" | "none";

export interface ScanResult {
  clean: boolean;
  /** Name of the detected signature when not clean. */
  signature?: string;
  /** True when no scanner is configured and nothing was checked. */
  skipped?: boolean;
}

export interface ScanAdapter {
  /**
   * Scans the bytes. Resolves with the verdict, and REJECTS if the scan could not be completed: a file that could not be
   * scanned is never reported clean.
   */
  scan(body: Uint8Array): Promise<ScanResult>;
}

export interface ScanOptions {
  host?: string;
  port?: number;
  timeoutMs?: number;
}

const CHUNK = 64 * 1024;

/** ClamAV over its INSTREAM protocol (clamd, TCP): command, length-prefixed chunks, zero-length terminator, one-line reply. */
function clamavScan(host: string, port: number, timeoutMs: number, body: Uint8Array): Promise<ScanResult> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    const chunks: Buffer[] = [];
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      fn();
    };
    sock.setTimeout(timeoutMs, () => done(() => reject(new Error(`Scanner timed out after ${timeoutMs} ms`))));
    sock.on("error", (err) => done(() => reject(new Error(`Scanner connection failed: ${err.message}`))));
    sock.on("data", (d) => chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(d)));
    sock.on("end", () => {
      const reply = Buffer.concat(chunks).toString("utf8").replace(/\0/g, "").trim();
      done(() => {
        if (/\bOK$/.test(reply)) return resolve({ clean: true });
        const found = reply.match(/^stream:\s*(.+?)\s+FOUND$/);
        if (found) return resolve({ clean: false, signature: found[1]! });
        reject(new Error(`Scanner returned an error: ${reply || "empty reply"}`));
      });
    });
    sock.on("connect", () => {
      sock.write("zINSTREAM\0");
      const buf = Buffer.from(body);
      for (let i = 0; i < buf.length; i += CHUNK) {
        const part = buf.subarray(i, i + CHUNK);
        const len = Buffer.alloc(4);
        len.writeUInt32BE(part.length, 0);
        sock.write(len);
        sock.write(part);
      }
      sock.write(Buffer.alloc(4)); // zero length: end of stream
    });
  });
}

export function createScanner(provider: ScanProvider, options: ScanOptions = {}): ScanAdapter {
  if (provider === "none") return { scan: async () => ({ clean: true, skipped: true }) };
  if (!options.host || !options.port) throw new Error("CLAMAV_HOST and CLAMAV_PORT are required for the clamav scanner");
  const { host, port } = options;
  const timeoutMs = options.timeoutMs ?? 30_000;
  return { scan: (body) => clamavScan(host, port, timeoutMs, body) };
}
