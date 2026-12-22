import { hhmm } from "./ops";
import { mapUrl, noPlaceText } from "./geo";
import { manilaDate } from "./mytime-data";

// Where a person's punches were made (D355), as map links: used by the manager's team views. A punch without a location says why, or is left out.
export interface PlacedPunch {
  id: string;
  direction: string;
  punchedAt: string;
  location?: { latitude: number; longitude: number; accuracyM: number | null } | null;
  locationStatus?: string | null;
}

export const placesByDay = (punches: PlacedPunch[]): Map<string, PlacedPunch[]> => {
  const out = new Map<string, PlacedPunch[]>();
  for (const p of punches) {
    if (!p.location && !p.locationStatus) continue;
    const k = manilaDate(p.punchedAt);
    out.set(k, [...(out.get(k) ?? []), p].sort((a, b) => a.punchedAt.localeCompare(b.punchedAt)));
  }
  return out;
};

export function PunchPlaces({ punches, who, empty = "—" }: { punches: PlacedPunch[]; who: string; empty?: string }) {
  if (punches.length === 0) return <span className="hint">{empty}</span>;
  return (
    <>
      {punches.map((p) => (
        <div key={p.id}>
          {p.location ? (
            <a href={mapUrl(p.location)} target="_blank" rel="noopener noreferrer" aria-label={`Open where ${who} was for the ${p.direction === "in" ? "time in" : "time out"} at ${hhmm(p.punchedAt)}, on a map (opens in a new tab)`}>
              {p.direction === "in" ? "In" : "Out"} {hhmm(p.punchedAt)} · map
            </a>
          ) : (
            <span className="hint">
              {p.direction === "in" ? "In" : "Out"} {hhmm(p.punchedAt)}: {noPlaceText(p.locationStatus ?? null)?.toLowerCase()}
            </span>
          )}
        </div>
      ))}
    </>
  );
}
