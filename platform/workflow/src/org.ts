import type { Tx } from "@northgate/platform-db";
import type { LevelGroup } from "./definition.js";

/**
 * Port to the organisation structure. The employee, department and reporting-line data arrive in Block 6, so until
 * then there is no real implementation. Results are USER ids (the people who log in), not employee ids.
 *
 * `null` means "nobody": the engine then routes to HR Admin instead of guessing (fail safe, never fail open).
 */
export interface OrgResolver {
  /** The requester's manager `level` levels up (1 = direct manager). */
  managerOf(tx: Tx, userId: string, level: number): Promise<string | null>;
  departmentHeadOf(tx: Tx, userId: string): Promise<string | null>;
  /**
   * The first person up the requester's reporting line whose position meets the level (D260), passing over anyone in `skip` (the
   * requester, people who already approved this request) and anyone who cannot sign in. Null when nobody up the line qualifies.
   */
  managerAtLevel(tx: Tx, userId: string, min: { category: LevelGroup; rank?: number | undefined }, skip: ReadonlySet<string>): Promise<string | null>;
}

/** No org data yet: nobody has a manager, so manager steps go to HR Admin. Replaced in Block 6. */
export const noOrgResolver: OrgResolver = {
  managerOf: async () => null,
  departmentHeadOf: async () => null,
  managerAtLevel: async () => null,
};
