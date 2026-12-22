// The person's current position for a punch (D355). The browser asks them for permission; if they say no, or there is no GPS or it
// takes too long, the punch still goes through and records why there is no location. Never throws.
export type PunchPlace =
  | { location: { latitude: number; longitude: number; accuracyM: number } }
  | { locationStatus: "denied" | "unavailable" };

export function currentPlace(timeoutMs = 8000): Promise<PunchPlace> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve({ locationStatus: "unavailable" });
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ location: { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy) } }),
      (e) => resolve({ locationStatus: e.code === 1 ? "denied" : "unavailable" }),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 30_000 },
    );
  });
}

/** A map link for a stored position (opens the maps app on a phone). Coordinates are numbers from our own API, never free text. */
export const mapUrl = (l: { latitude: number; longitude: number }) => `https://www.google.com/maps?q=${l.latitude.toFixed(6)},${l.longitude.toFixed(6)}`;

export const noPlaceText = (status: string | null) => (status === "denied" ? "Location not allowed" : status === "unavailable" ? "Location not available" : null);

/** Why a punch cannot be recorded when there is no position: the clock needs the person's location (D355). */
export const placeProblem = (place: PunchPlace): string | null =>
  "location" in place
    ? null
    : place.locationStatus === "denied"
      ? "Location is blocked, so this clock in or out was not recorded. Allow location for this site in your browser (the lock or location icon next to the address), then try again."
      : "Your location could not be found, so this clock in or out was not recorded. Turn on location or GPS, move near a window or outside if you are indoors, then try again.";
