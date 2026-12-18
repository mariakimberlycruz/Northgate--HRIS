// A pretend LAN time clock for developer testing (D326, D330). It speaks the same ZK-family TCP protocol HRIS reads (default port 4370), so
// "Pull now" and the scheduled pull can be tried end to end without hardware. It is NOT a real Nideka X639U and proves nothing about one.
// Made-up IDs and times only. No dependencies: `node scripts/dummy-clock.mjs`, or the dev-clock compose file (docker-compose.dev-clock.yml).
//
// What it holds: three days of scans for clock IDs 101 to 106 on three shifts (night shifts cross midnight), two scans for an ID nobody has
// (999), and one new scan every LIVE_SECONDS (default 45) so each pull has something new. Its clock is Manila time (UTC+8).
//   PORT=4370  LIVE_SECONDS=45  COMM_KEY=1 (answer "unauthorised", to see how HRIS reports a clock that has a connection password)
import { createServer } from "node:net";

const PORT = Number(process.env.PORT ?? 4370);
const LIVE = Number(process.env.LIVE_SECONDS ?? 45) * 1000;
const SESSION = 0x1234;

const checksum = (p) => {
  let sum = 0, i = 0;
  for (; i + 1 < p.length; i += 2) { sum += p.readUInt16LE(i); if (sum > 0xffff) sum -= 0xffff; }
  if (i < p.length) sum += p[i];
  while (sum > 0xffff) sum -= 0xffff;
  sum = ~sum;
  while (sum < 0) sum += 0xffff;
  return sum & 0xffff;
};
const packet = (cmd, reply, data = Buffer.alloc(0)) => {
  const body = Buffer.alloc(8 + data.length);
  body.writeUInt16LE(cmd, 0); body.writeUInt16LE(SESSION, 4); body.writeUInt16LE(reply, 6); data.copy(body, 8);
  body.writeUInt16LE(checksum(body), 2);
  const top = Buffer.alloc(8);
  top.writeUInt16LE(0x5050, 0); top.writeUInt16LE(0x7d82, 2); top.writeUInt32LE(body.length, 4);
  return Buffer.concat([top, body]);
};

// ---- the clock's log -------------------------------------------------------------------------------------------------------------------
const manila = (d = new Date()) => new Date(d.getTime() + 8 * 3600_000); // read with the getUTC* methods
const stamp = (m) => ({ y: m.getUTCFullYear(), mo: m.getUTCMonth() + 1, d: m.getUTCDate(), h: m.getUTCHours(), mi: m.getUTCMinutes(), s: m.getUTCSeconds() });
const enc = ({ y, mo, d, h, mi, s }) => ((y - 2000) * 12 * 31 + (mo - 1) * 31 + (d - 1)) * 86400 + h * 3600 + mi * 60 + s;
const log = []; // { pin, t (packed), punch }
const add = (pin, when, punch) => log.push({ pin, t: enc(stamp(when)), punch });
const jitter = (m) => (Math.floor(Math.random() * 11) - 5) * 60_000 + Math.floor(Math.random() * 60) * 1000 + m;

const todayStart = (() => { const m = manila(); return Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), m.getUTCDate()); })();
const at = (dayOffset, h, mi) => new Date(todayStart + dayOffset * 86400_000 + (h * 60 + mi) * 60_000);
const people = [["101", "day"], ["102", "day"], ["103", "mid"], ["104", "mid"], ["105", "night"], ["106", "night"]];
const nowM = manila().getTime();
for (let off = -3; off <= 0; off++) {
  for (const [pin, kind] of people) {
    const shifts = { day: [[6, 55], [15, 2]], mid: [[13, 57], [22, 3]], night: [[21, 57], [30, 3]] }[kind]; // 30:03 = 06:03 next day
    const [a, b] = shifts;
    const tin = new Date(jitter(at(off, a[0], a[1]).getTime()));
    const tout = new Date(jitter(at(off, b[0], b[1]).getTime()));
    if (tin.getTime() < nowM) add(pin, tin, 0);
    if (tout.getTime() < nowM) add(pin, tout, 1);
  }
}
add("999", new Date(at(-1, 7, 1)), 0);
add("999", new Date(at(-1, 15, 5)), 1);
log.sort((x, y) => x.t - y.t);

// one new scan now and then: someone on the day shift in the morning, out in the afternoon, or whoever is on duty
const live = () => {
  const [pin] = people[Math.floor(Math.random() * people.length)];
  log.push({ pin, t: enc(stamp(manila())), punch: log.filter((r) => r.pin === pin).length % 2 });
  console.log(`[dummy clock] new scan: ID ${pin}, ${log.length} scans held`);
};
if (LIVE > 0) setInterval(live, LIVE).unref?.();

const records = () => {
  const rows = log.map((r, i) => {
    const b = Buffer.alloc(40);
    b.writeUInt16LE(i + 1, 0); b.write(r.pin, 2, 24, "latin1"); b.writeUInt8(1, 26); b.writeUInt32LE(r.t, 27); b.writeUInt8(r.punch, 31);
    return b;
  });
  const body = Buffer.concat(rows);
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
};

// ---- the protocol ----------------------------------------------------------------------------------------------------------------------
createServer((s) => {
  const from = s.remoteAddress;
  s.on("error", () => undefined);
  let buf = Buffer.alloc(0), snapshot = Buffer.alloc(0);
  s.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 8) {
      const size = buf.readUInt32LE(4);
      if (buf.length < 8 + size) return;
      const body = buf.subarray(8, 8 + size);
      buf = buf.subarray(8 + size);
      const cmd = body.readUInt16LE(0), reply = body.readUInt16LE(6), data = body.subarray(8);
      const say = (c, p) => s.write(packet(c, reply, p));
      if (cmd === 1000) { console.log(`[dummy clock] connect from ${from}`); say(process.env.COMM_KEY ? 2005 : 2000); }
      else if (cmd === 50) { const f = Buffer.alloc(80); f.writeInt32LE(log.length, 32); say(2000, f); }
      else if (cmd === 1503) { snapshot = records(); const r = Buffer.alloc(5); r.writeUInt32LE(snapshot.length, 1); say(2000, r); }
      else if (cmd === 1504) {
        const start = data.readInt32LE(0), want = data.readInt32LE(4);
        const pre = Buffer.alloc(4); pre.writeUInt32LE(want, 0); say(1500, pre);
        const part = snapshot.subarray(start, start + want), half = Math.floor(part.length / 2);
        say(1501, part.subarray(0, half)); say(1501, part.subarray(half)); say(2000);
      }
      else if (cmd === 1502) say(2000);
      else if (cmd === 1001) { say(2000); s.end(); console.log(`[dummy clock] read done by ${from}`); }
      else say(2001);
    }
  });
}).listen(PORT, "0.0.0.0", () => console.log(`[dummy clock] pretend time clock on port ${PORT}, ${log.length} scans held, IDs 101-106 and an unknown 999`));
