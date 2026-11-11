import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createScanner } from "./scan/index.js";

/** A tiny clamd: speaks the INSTREAM protocol and flags any stream containing "EICAR". */
function fakeClamd(mode: "normal" | "error" | "silent" = "normal"): Promise<{ port: number; close(): Promise<void>; received: number[] }> {
  const received: number[] = [];
  return new Promise((resolve) => {
    const server = net.createServer((sock) => {
      let buf = Buffer.alloc(0);
      let started = false;
      let total = 0;
      let payload = Buffer.alloc(0);
      sock.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        if (mode === "silent") return;
        if (!started) {
          const cmd = Buffer.from("zINSTREAM\0");
          if (buf.length < cmd.length) return;
          if (!buf.subarray(0, cmd.length).equals(cmd)) {
            sock.end("UNKNOWN COMMAND\0");
            return;
          }
          buf = buf.subarray(cmd.length);
          started = true;
        }
        for (;;) {
          if (buf.length < 4) return;
          const len = buf.readUInt32BE(0);
          if (len === 0) {
            received.push(total);
            if (mode === "error") sock.end("INSTREAM size limit exceeded. ERROR\0");
            else sock.end(payload.includes("EICAR") ? "stream: Eicar-Test-Signature FOUND\0" : "stream: OK\0");
            return;
          }
          if (buf.length < 4 + len) return;
          payload = Buffer.concat([payload, buf.subarray(4, 4 + len)]);
          total += len;
          buf = buf.subarray(4 + len);
        }
      });
      sock.on("error", () => undefined);
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: (server.address() as net.AddressInfo).port,
        received,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

let clamd: Awaited<ReturnType<typeof fakeClamd>>;
beforeAll(async () => {
  clamd = await fakeClamd();
});
afterAll(() => clamd.close());

describe("virus scanner adapter", () => {
  const scanner = () => createScanner("clamav", { host: "127.0.0.1", port: clamd.port, timeoutMs: 2000 });

  it("reports a clean file", async () => {
    expect(await scanner().scan(Buffer.from("hello, this is a harmless document"))).toEqual({ clean: true });
  });

  it("reports an infected file with the signature name", async () => {
    expect(await scanner().scan(Buffer.from("X5O!P%@AP EICAR-STANDARD-ANTIVIRUS-TEST-FILE"))).toEqual({ clean: false, signature: "Eicar-Test-Signature" });
  });

  it("streams a large file in chunks and the server sees every byte", async () => {
    const before = clamd.received.length;
    const big = Buffer.alloc(700_000, 7);
    expect((await scanner().scan(big)).clean).toBe(true);
    expect(clamd.received.at(-1)).toBe(700_000);
    expect(clamd.received.length).toBe(before + 1);
  });

  it("an empty file is scanned too", async () => {
    expect((await scanner().scan(Buffer.alloc(0))).clean).toBe(true);
  });

  it("fails closed: an unreachable scanner is an error, never a pass", async () => {
    await expect(createScanner("clamav", { host: "127.0.0.1", port: 1, timeoutMs: 500 }).scan(Buffer.from("x"))).rejects.toThrow();
  });

  it("fails closed on a scanner error reply and on a scanner that never answers", async () => {
    const bad = await fakeClamd("error");
    const mute = await fakeClamd("silent");
    try {
      await expect(createScanner("clamav", { host: "127.0.0.1", port: bad.port, timeoutMs: 1000 }).scan(Buffer.from("x"))).rejects.toThrow(/scanner/i);
      await expect(createScanner("clamav", { host: "127.0.0.1", port: mute.port, timeoutMs: 300 }).scan(Buffer.from("x"))).rejects.toThrow(/timed out/i);
    } finally {
      await bad.close();
      await mute.close();
    }
  });

  it("the none provider says plainly that nothing was scanned", async () => {
    expect(await createScanner("none").scan(Buffer.from("x"))).toEqual({ clean: true, skipped: true });
  });

  it("clamav needs a host and port", () => {
    expect(() => createScanner("clamav", {})).toThrow(/CLAMAV_HOST/);
  });
});
