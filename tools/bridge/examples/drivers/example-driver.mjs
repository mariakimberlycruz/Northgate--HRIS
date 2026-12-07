// A custom driver: copy this file into the folder named by "driversDir" in the config, rename it, and use its name as a device's "driver".
// Use one when a device needs real code (a binary protocol, a database, a vendor library). The bridge does the rest: the schedule, the queue,
// the retries, the token and the sending. This example "reads" a fixed list; replace the body of poll() with the real read.
import { mapRecord } from "../../lib/mapping.mjs";

export default {
  name: "example",
  describe: "Template for a custom driver (returns the IDs listed in options.ids)",

  /** Return a list of problems with the device's "options" from the config; an empty list means they are fine. */
  validate(options) {
    return Array.isArray(options.ids) ? [] : ["options.ids must be a list of device IDs"];
  },

  /**
   * @param options the device's "options" from the config
   * @param cursor  whatever this function returned as `cursor` last time (null the first time): use it to read only what is new
   * @param now     a Date
   * @param offset  the device's offset from UTC, "+08:00"
   * @param log     log.info / log.warn / log.error (never log tokens or passwords)
   * @returns {{punches: Array<{pin: string, time: string, direction?: "in"|"out"}>, rejected: number, cursor: unknown}}
   */
  async poll({ options, cursor, now, offset }) {
    const punches = [];
    let rejected = 0;
    for (const id of options.ids) {
      // mapRecord turns a raw object into a checked punch, using the same mapping options as the built-in drivers
      const r = mapRecord({ id, at: now.toISOString() }, { pin: "id", time: "at" }, offset);
      if (r.punch) punches.push(r.punch);
      else rejected++;
    }
    return { punches, rejected, cursor: { reads: (cursor?.reads ?? 0) + 1 } };
  },
};
