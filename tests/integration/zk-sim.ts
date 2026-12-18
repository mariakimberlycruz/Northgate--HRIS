import { createServer, type Server, type Socket } from "node:net";
import { zkPacket } from "../../platform/attendance/src/zk";

// A pretend time clock that speaks the ZK-family TCP protocol, for tests only (D326). It is written from the same description of the protocol as
// the client, so it shows the client is consistent with that description, not that a real device agrees with it. Made-up IDs and times.
export interface SimRecord {
  pin: string;
  time: string; // "YYYY-MM-DD HH:MM:SS"
  punch: number;
}
export interface SimOptions {
  records: SimRecord[];
  format?: 40 | 8;
  /** answer the connect with "unauthorised" (a communication key is set) */
  unauth?: boolean;
  /** how many times the device was asked for the log */
  onRead?: () => void;
}
const enc = (t: string): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(t)!;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  return ((y - 2000) * 12 * 31 + (mo - 1) * 31 + (d - 1)) * 86400 + h * 3600 + mi * 60 + s;
};
export function simLog(records: SimRecord[], format: 40 | 8): Buffer {
  const rows = records.map((r, i) => {
    const b = Buffer.alloc(format);
    if (format === 40) {
      b.writeUInt16LE(i + 1, 0);
      b.write(r.pin, 2, 24, "latin1");
      b.writeUInt8(1, 26);
      b.writeUInt32LE(enc(r.time), 27);
      b.writeUInt8(r.punch, 31);
    } else {
      b.writeUInt16LE(Number(r.pin), 0);
      b.writeUInt8(1, 2);
      b.writeUInt32LE(enc(r.time), 3);
      b.writeUInt8(r.punch, 7);
    }
    return b;
  });
  const body = Buffer.concat(rows);
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

export async function startZkSim(o: SimOptions): Promise<{ port: number; close(): Promise<void> }> {
  const log = simLog(o.records, o.format ?? 40);
  const sockets = new Set<Socket>();
  const server: Server = createServer((s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
    s.on("error", () => undefined);
    let buf = Buffer.alloc(0);
    s.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 8) {
        const size = buf.readUInt32LE(4);
        if (buf.length < 8 + size) return;
        const body = buf.subarray(8, 8 + size);
        buf = buf.subarray(8 + size);
        const cmd = body.readUInt16LE(0);
        const reply = body.readUInt16LE(6);
        const data = body.subarray(8);
        const SESSION = 0x1234;
        const say = (c: number, payload: Buffer = Buffer.alloc(0)) => s.write(zkPacket(c, SESSION, reply, payload));
        if (cmd === 1000) say(o.unauth ? 2005 : 2000);
        else if (cmd === 50) {
          const f = Buffer.alloc(80);
          f.writeInt32LE(o.records.length, 32);
          say(2000, f);
        } else if (cmd === 1503) {
          o.onRead?.();
          const r = Buffer.alloc(5);
          r.writeUInt32LE(log.length, 1);
          say(2000, r);
        } else if (cmd === 1504) {
          const start = data.readInt32LE(0);
          const want = data.readInt32LE(4);
          const pre = Buffer.alloc(4);
          pre.writeUInt32LE(want, 0);
          say(1500, pre);
          // the data arrives in two packets, to prove the client puts them together
          const part = log.subarray(start, start + want);
          const half = Math.floor(part.length / 2);
          say(1501, part.subarray(0, half));
          say(1501, part.subarray(half));
          say(2000);
        } else if (cmd === 1502) say(2000);
        else if (cmd === 1001) {
          say(2000);
          s.end();
        } else say(2001);
      }
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    close: () =>
      new Promise<void>((ok) => {
        for (const s of sockets) s.destroy();
        server.close(() => ok());
      }),
  };
}
