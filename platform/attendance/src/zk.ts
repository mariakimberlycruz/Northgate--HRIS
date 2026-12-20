import { connect, type Socket } from "node:net";

// Reads the attendance log from a network time clock over TCP, in the protocol most clocks of the ZKTeco family speak (port 4370 by default)
// (D326). Read only: it asks for the log and nothing else, never writes to the device, and no template or photo is ever requested. Written from
// the published description of the protocol (as in the open-source pyzk library) and tested against a simulated device; it has NOT been tried
// against a real unit, and whether a given brand (for example the Nideka X639U's network version) speaks it is unconfirmed.

const MAGIC_1 = 0x5050;
const MAGIC_2 = 0x7d82;
const CMD_CONNECT = 1000;
const CMD_EXIT = 1001;
const CMD_ACK_OK = 2000;
const CMD_ACK_UNAUTH = 2005;
const CMD_PREPARE_DATA = 1500;
const CMD_DATA = 1501;
const CMD_FREE_DATA = 1502;
const CMD_PREPARE_BUFFER = 1503;
const CMD_READ_BUFFER = 1504;
const CMD_ATTLOG_RRQ = 13;
const CMD_GET_FREE_SIZES = 50;
const MAX_CHUNK = 0xffc0;
const MAX_TOTAL = 16 * 1024 * 1024;

export interface ZkScan {
  pin: string;
  /** "YYYY-MM-DD HH:MM:SS" on the device's own clock */
  time: string;
  /** the device's punch state: 0 check in, 1 check out, 2 break out, 3 break in, 4 overtime in, 5 overtime out */
  punch: number;
}
export interface ZkOptions {
  host: string;
  port: number;
  /** each wait for the device, in milliseconds */
  timeoutMs?: number;
}

class Wire {
  private buf: Buffer = Buffer.alloc(0);
  private wake: (() => void) | null = null;
  private err: Error | null = null;
  private closed = false;
  constructor(private readonly socket: Socket, private readonly timeoutMs: number) {
    socket.on("data", (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      this.poke();
    });
    socket.on("error", (e) => {
      this.err = e;
      this.poke();
    });
    socket.on("close", () => {
      this.closed = true;
      this.poke();
    });
  }
  private poke(): void {
    const w = this.wake;
    this.wake = null;
    w?.();
  }
  async read(n: number, timeoutMs = this.timeoutMs): Promise<Buffer> {
    const end = Date.now() + timeoutMs;
    while (this.buf.length < n) {
      if (this.err) throw this.err;
      if (this.closed) throw new Error("The device closed the connection.");
      const left = end - Date.now();
      if (left <= 0) throw new Error("The device did not answer in time.");
      await new Promise<void>((res) => {
        const t = setTimeout(() => {
          this.wake = null;
          res();
        }, left);
        this.wake = () => {
          clearTimeout(t);
          res();
        };
      });
    }
    const out = Buffer.from(this.buf.subarray(0, n));
    this.buf = this.buf.subarray(n);
    return out;
  }
  write(b: Buffer): void {
    this.socket.write(b);
  }
  destroy(): void {
    this.socket.destroy();
  }
}

interface Packet {
  cmd: number;
  session: number;
  data: Buffer;
}

/** The device's 16-bit one's-complement checksum over a command packet whose checksum field is zero. */
export function zkChecksum(p: Buffer): number {
  let sum = 0;
  let i = 0;
  for (; i + 1 < p.length; i += 2) {
    sum += p.readUInt16LE(i);
    if (sum > 0xffff) sum -= 0xffff;
  }
  if (i < p.length) sum += p[i]!;
  while (sum > 0xffff) sum -= 0xffff;
  sum = ~sum;
  while (sum < 0) sum += 0xffff;
  return sum & 0xffff;
}

export function zkPacket(cmd: number, session: number, reply: number, data: Buffer = Buffer.alloc(0)): Buffer {
  const body = Buffer.alloc(8 + data.length);
  body.writeUInt16LE(cmd, 0);
  body.writeUInt16LE(0, 2);
  body.writeUInt16LE(session, 4);
  body.writeUInt16LE(reply, 6);
  data.copy(body, 8);
  body.writeUInt16LE(zkChecksum(body), 2);
  const top = Buffer.alloc(8);
  top.writeUInt16LE(MAGIC_1, 0);
  top.writeUInt16LE(MAGIC_2, 2);
  top.writeUInt32LE(body.length, 4);
  return Buffer.concat([top, body]);
}

/** The device's packed time (seconds-resolution, 31-day months) as local date and time text. */
export function zkTime(t: number): string {
  const second = t % 60;
  t = Math.floor(t / 60);
  const minute = t % 60;
  t = Math.floor(t / 60);
  const hour = t % 24;
  t = Math.floor(t / 24);
  const day = (t % 31) + 1;
  t = Math.floor(t / 31);
  const month = (t % 12) + 1;
  t = Math.floor(t / 12);
  const year = t + 2000;
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(year, 4)}-${p(month)}-${p(day)} ${p(hour)}:${p(minute)}:${p(second)}`;
}

/** Records of the attendance log: 40 bytes (with the user's ID as text) or 8 bytes (user number only). Anything else is refused, not guessed. */
export function parseZkAttendance(data: Buffer, records: number | null): ZkScan[] {
  if (data.length < 4) return [];
  const total = data.readUInt32LE(0);
  const body = data.subarray(4, 4 + total);
  if (total === 0) return [];
  const size = records && records > 0 && total % records === 0 ? total / records : total % 40 === 0 ? 40 : total % 8 === 0 ? 8 : 0;
  if (size !== 40 && size !== 8) throw new Error(`Unrecognised attendance record size (${size || "unknown"}).`);
  const out: ZkScan[] = [];
  for (let o = 0; o + size <= body.length; o += size) {
    if (size === 40) {
      const pin = body.subarray(o + 2, o + 26).toString("latin1").replace(/\0.*$/s, "").trim();
      out.push({ pin, time: zkTime(body.readUInt32LE(o + 27)), punch: body[o + 31]! });
    } else {
      out.push({ pin: String(body.readUInt16LE(o)), time: zkTime(body.readUInt32LE(o + 3)), punch: body[o + 7]! });
    }
  }
  return out;
}

interface ZkLink {
  send(cmd: number, data?: Buffer): void;
  recv(t?: number): Promise<Packet>;
  ask(cmd: number, data?: Buffer): Promise<Packet>;
  setSession(n: number): void;
  close(): void;
}

/** Opens the TCP connection and returns the ways to talk on it. The caller must call close(). */
async function openZk(o: ZkOptions): Promise<ZkLink> {
  const timeoutMs = o.timeoutMs ?? 8000;
  const socket = await new Promise<Socket>((ok, no) => {
    const s = connect({ host: o.host, port: o.port });
    const t = setTimeout(() => {
      s.destroy();
      no(new Error(`Could not connect to ${o.host}:${o.port} (no answer).`));
    }, timeoutMs);
    s.once("connect", () => {
      clearTimeout(t);
      ok(s);
    });
    s.once("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(t);
      no(new Error(`Could not connect to ${o.host}:${o.port} (${e.code ?? e.message}).`));
    });
  });
  const wire = new Wire(socket, timeoutMs);
  let session = 0;
  // the first command (connect) carries 0xFFFE; each next one counts up, wrapping before 0xFFFF
  let reply = 0xffff - 1;
  const send = (cmd: number, data?: Buffer) => {
    wire.write(zkPacket(cmd, session, reply, data));
    reply = reply + 1 >= 0xffff ? 0 : reply + 1;
  };
  const recv = async (t?: number): Promise<Packet> => {
    const top = await wire.read(8, t);
    if (top.readUInt16LE(0) !== MAGIC_1 || top.readUInt16LE(2) !== MAGIC_2) throw new Error("The device did not answer in the expected protocol.");
    const size = top.readUInt32LE(4);
    if (size < 8 || size > MAX_TOTAL + 64) throw new Error("The device sent an impossible packet size.");
    const body = await wire.read(size, t);
    return { cmd: body.readUInt16LE(0), session: body.readUInt16LE(4), data: body.subarray(8) };
  };
  const ask = async (cmd: number, data?: Buffer): Promise<Packet> => {
    send(cmd, data);
    return recv();
  };
  return {
    send,
    recv,
    ask,
    setSession: (n) => {
      session = n;
    },
    close: () => {
      try {
        send(CMD_EXIT);
      } catch {
        /* already closed */
      }
      wire.destroy();
    },
  };
}

/** The first exchange: connect, and refuse in plain words when the device wants a key. */
async function greet(z: ZkLink): Promise<void> {
  const hello = await z.ask(CMD_CONNECT);
  if (hello.cmd === CMD_ACK_UNAUTH) throw new Error("The device wants a communication key, which is not supported yet. Clear the key on the device or use the USB file import.");
  if (hello.cmd !== CMD_ACK_OK) throw new Error("The device refused the connection.");
  z.setSession(hello.session);
}

/** How many attendance records the device says it holds, or null when it does not say. */
async function recordCount(z: ZkLink): Promise<number | null> {
  const sizes = await z.ask(CMD_GET_FREE_SIZES);
  return sizes.cmd === CMD_ACK_OK && sizes.data.length >= 40 ? sizes.data.readInt32LE(32) : null;
}

export interface ZkProbe {
  /** records in the device's attendance log, null when the model does not say */
  records: number | null;
}

/** Connects, says hello, asks how many records the device holds, disconnects. Reads no scans and changes nothing. */
export async function probeZk(o: ZkOptions): Promise<ZkProbe> {
  const z = await openZk(o);
  try {
    await greet(z);
    return { records: await recordCount(z) };
  } finally {
    z.close();
  }
}

/** Connects, reads the whole attendance log, disconnects. Throws a plain-language error for anything that goes wrong. */
export async function readZkAttendance(o: ZkOptions): Promise<ZkScan[]> {
  const z = await openZk(o);
  const { ask, send, recv } = z;
  try {
    await greet(z);
    const records = await recordCount(z);
    // ask for the attendance buffer: the reply says how big it is, then it is read in chunks
    const prep = await ask(CMD_PREPARE_BUFFER, (() => {
      const b = Buffer.alloc(11);
      b.writeInt8(1, 0);
      b.writeInt16LE(CMD_ATTLOG_RRQ, 1);
      b.writeInt32LE(0, 3);
      b.writeInt32LE(0, 7);
      return b;
    })());
    let data: Buffer;
    if (prep.cmd === CMD_DATA) data = prep.data;
    else if (prep.cmd === CMD_ACK_OK && prep.data.length >= 5) {
      const size = prep.data.readUInt32LE(1);
      if (size > MAX_TOTAL) throw new Error("The attendance log is larger than the limit; export it by USB instead.");
      const parts: Buffer[] = [];
      for (let start = 0; start < size; start += MAX_CHUNK) {
        const want = Math.min(MAX_CHUNK, size - start);
        const b = Buffer.alloc(8);
        b.writeInt32LE(start, 0);
        b.writeInt32LE(want, 4);
        send(CMD_READ_BUFFER, b);
        let got = 0;
        while (got < want) {
          const p = await recv();
          if (p.cmd === CMD_DATA) {
            parts.push(p.data);
            got += p.data.length;
          } else if (p.cmd !== CMD_PREPARE_DATA) throw new Error("The device sent something unexpected while reading the log.");
        }
        // the device closes each chunk with an acknowledgement; not every model does, so a missing one is fine
        await recv(250).catch(() => undefined);
      }
      data = Buffer.concat(parts);
      send(CMD_FREE_DATA);
      await recv(1000).catch(() => undefined);
    } else throw new Error("The device would not give its attendance log.");
    return parseZkAttendance(data, records);
  } finally {
    z.close();
  }
}
