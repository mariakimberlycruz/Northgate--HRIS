import * as Location from "expo-location";

// The phone's current position for a punch (D355). Asks permission on first use; if refused, or no fix arrives, the punch still goes
// through and records why there is no location. Never throws.
export type PunchPlace =
  | { location: { latitude: number; longitude: number; accuracyM: number } }
  | { locationStatus: "denied" | "unavailable" };

export async function currentPlace(timeoutMs = 8000): Promise<PunchPlace> {
  try {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== "granted") return { locationStatus: "denied" };
    const p = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<null>((r) => setTimeout(() => r(null), timeoutMs)),
    ]);
    if (!p) {
      const last = await Location.getLastKnownPositionAsync({ maxAge: 60_000 });
      if (!last) return { locationStatus: "unavailable" };
      return { location: { latitude: last.coords.latitude, longitude: last.coords.longitude, accuracyM: Math.round(last.coords.accuracy ?? 0) } };
    }
    return { location: { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy ?? 0) } };
  } catch {
    return { locationStatus: "unavailable" };
  }
}

/** Why a punch cannot be recorded when there is no position: the clock needs the person's location (D355). */
export const placeProblem = (place: PunchPlace): string | null =>
  "location" in place
    ? null
    : place.locationStatus === "denied"
      ? "Location is turned off for this app, so this clock in or out was not recorded. Allow location for Northgate HRIS in your phone's settings, then try again."
      : "Your location could not be found, so this clock in or out was not recorded. Turn on location or GPS, and move near a window or outside if you are indoors, then try again.";
