import { HELP_TOPICS, HELP_TOPICS_TL, type HelpLang } from "./help-content.js";

/**
 * How the quick-answer chat understands everyday wording (D350). No outside service: a small synonym map written by hand, and typo repair
 * against the words the manual itself uses. Both only ADD words to a question; the person's own words are always kept.
 *
 * Every value must be a word the manual really uses (checked by the test), so a synonym can lead to a topic.
 */
export const SYNONYMS: Record<string, string[]> = {
  // leave and time off
  vacation: ["leave"], pto: ["leave"], sil: ["leave"], vl: ["leave"], sl: ["leave"], absent: ["leave"], absence: ["leave"], timeoff: ["leave"], bakasyon: ["leave"],
  credits: ["balance"], credit: ["balance"], remaining: ["balance"], entitlement: ["balance"], allowance: ["balance"], balanse: ["balance"], natitira: ["balance"],
  // overtime and time
  ot: ["overtime"], extra: ["overtime"], sobra: ["overtime"], renders: ["overtime"], rendered: ["overtime"],
  clock: ["punch"], clocking: ["punch"], timein: ["punch"], timeout: ["punch"], dtr: ["punch", "attendance"], timesheet: ["attendance", "punch"], timelog: ["punch"], timekeeping: ["attendance"], pasok: ["attendance"],
  tardy: ["late"], tardiness: ["late"], huli: ["late"], undertime: ["late"],
  // filing: asking for something, and taking it back
  filing: ["file", "request"], filed: ["file", "request"], apply: ["file", "request"], applying: ["file", "request"], application: ["request"], submit: ["file", "request"], submitting: ["file", "request"], submitted: ["file", "request"],
  magfile: ["file"], ifile: ["file"], nafile: ["file"], hiling: ["request"], humingi: ["request"], magrequest: ["request"],
  fix: ["correction"], amend: ["correction"], adjust: ["correction"], missed: ["correction", "punch"], forgot: ["correction", "reset"], nakalimutan: ["forgot", "reset"], nalimutan: ["forgot", "reset"],
  withdraw: ["cancel"], revoke: ["cancel"], undo: ["cancel"], retract: ["cancel"], kanselahin: ["cancel"], kansela: ["cancel"], kinansela: ["cancel"],
  // approval
  endorse: ["approve"], approver: ["approve"], aprubado: ["approve"], apruba: ["approve"], naaprubahan: ["approve"],
  decline: ["reject"], denied: ["reject"], deny: ["reject"], disapprove: ["reject"], disapproved: ["reject"], tanggihan: ["reject"],
  manager: ["manager"], supervisor: ["manager"], boss: ["manager"], superior: ["manager"], pinuno: ["manager"],
  // pay and papers
  paycheck: ["payslip"], salary: ["payslip", "salary"], wage: ["payslip"], wages: ["payslip"], payroll: ["payslip"], slip: ["payslip"], sahod: ["payslip"], suweldo: ["payslip"], sweldo: ["payslip"],
  coe: ["certificate"], certification: ["certificate"], sertipiko: ["certificate"],
  // account
  passcode: ["password"], pwd: ["password"], pw: ["password"], credentials: ["password"], signin: ["sign"], logon: ["sign"], login: ["sign"],
  notif: ["notification"], notifs: ["notification"], alert: ["notification"], alerts: ["notification"], mail: ["email"],
};

/** Words that are right as they are even when the manual never uses them, so typo repair leaves them alone. */
const KEEP = new Set(["weather", "today", "tomorrow", "yesterday", "cebu", "manila"]);

interface Vocab { freq: Map<string, number> }
const cache = new Map<HelpLang, Vocab>();

const vocab = (lang: HelpLang): Vocab => {
  const hit = cache.get(lang);
  if (hit) return hit;
  const freq = new Map<string, number>();
  const add = (s: string): void => { for (const w of s.toLowerCase().match(/[a-z]{3,}/g) ?? []) freq.set(w, (freq.get(w) ?? 0) + 1); };
  for (const t of lang === "tl" ? HELP_TOPICS_TL : HELP_TOPICS) { add(t.title); add(t.text); }
  for (const [k, v] of Object.entries(SYNONYMS)) { if (!freq.has(k)) freq.set(k, 1); for (const w of v) if (!freq.has(w)) freq.set(w, 1); }
  const out = { freq };
  cache.set(lang, out);
  return out;
};

/** Edit distance counting a swap of two neighbouring letters as one slip ("leva" → "leav"); gives up above `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = [];
  for (let i = 0; i <= a.length; i++) { d[i] = [i]; }
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length]![b.length]!;
}

/** The manual word a misspelt word most likely meant, or null when the word is fine or nothing is close enough. */
export function repair(word: string, lang: HelpLang): string | null {
  const { freq } = vocab(lang);
  if (word.length < 4 || /\d/.test(word) || freq.has(word) || KEEP.has(word)) return null;
  const max = word.length <= 7 ? 1 : 2;
  let best: string | null = null;
  let bestD = max + 1;
  let bestF = 0;
  for (const [w, f] of freq) {
    if (w[0] !== word[0]) continue; // a first-letter slip is rare; this also keeps real words from being "repaired" into odd ones
    const dist = editDistance(word, w, max);
    if (dist < bestD || (dist === bestD && f > bestF)) { best = w; bestD = dist; bestF = f; }
  }
  return bestD <= max ? best : null;
}

/** Each word of the question as a group of words that mean the same here: the person's own word, its repair, and its synonyms. */
export function expandTerms(base: string[], lang: HelpLang): string[][] {
  return base.map((w) => {
    const g = new Set<string>([w]);
    const fixed = repair(w, lang);
    if (fixed) g.add(fixed);
    for (const x of [w, fixed]) if (x) for (const s of SYNONYMS[x] ?? []) g.add(s);
    return [...g];
  });
}

/** The question with misspelt words put right, for the checks that read the sentence (is it about my own filings?). Words in `skip` are left alone. */
export function repairText(q: string, lang: HelpLang, skip: (w: string) => boolean): string {
  return q.replace(/[A-Za-z]+/g, (w) => { const l = w.toLowerCase(); return skip(l) ? w : (repair(l, lang) ?? w); });
}
