import type { Clock, Db, Tx } from "@northgate/platform-db";
import { newId } from "@northgate/platform-db";
import { businessDate, CURRENT_EMPLOYMENT } from "@northgate/platform-hr";
import type { Principal } from "@northgate/platform-identity";
import { notFound } from "@northgate/validation";
import { expandTerms, repairText } from "./help-language.js";
import { HELP_CONTENT_VERSION, HELP_CONTENT_VERSION_TL, HELP_TOPICS, HELP_TOPICS_TL, type HelpBlock, type HelpLang, type HelpTopicSeed } from "./help-content.js";

export type { HelpLang };
/** The language of a request: anything but "tl" is English. */
export const helpLang = (v: unknown): HelpLang => (v === "tl" ? "tl" : "en");
const SEED = (l: HelpLang): { version: string; topics: HelpTopicSeed[]; cfg: string } => (l === "tl" ? { version: HELP_CONTENT_VERSION_TL, topics: HELP_TOPICS_TL, cfg: "simple" } : { version: HELP_CONTENT_VERSION, topics: HELP_TOPICS, cfg: "english" });

type Row = Record<string, any>;

export interface HelpTopicSummary { key: string; part: number; partTitle: string; articleKey: string; articleTitle: string; title: string; roles: string[] }
export interface HelpHit extends HelpTopicSummary { snippet: string }
export interface HelpAnswer { found: boolean; /** Where the answer came from: the manual, the company's own settings, or an earlier answer kept for next time. */ from?: "manual" | "company" | "saved" | "mine"; answer: Array<{ kind: "p" | "note" | "warn" | "list"; text: string }>; sources: Array<{ key: string; title: string; articleTitle: string }>; related: Array<{ key: string; title: string }> }

/** Words that carry no meaning in a question. They are dropped so "how do I ask for leave" searches for "ask" and "leave". */
const STOP = new Set(("a an and are as at be by can could did do does for from get got has have how i if in is it its me my of on or our should so that the their them then there these they this to us was we what when where which who why will with would you your please tell show explain today find want need use using make new one any about just also " +
  // Tagalog: question words and small joining words
  "ang ng sa na ay mga ako ko mo ka ikaw ito iyon yung yun ba po paano pano bakit ano alin saan kailan sino para kung kapag may mayroon mag nang lang naman din rin pa si ni kay nila namin natin kayo siya sila akin iyo atin huwag gusto puwede pwede dapat ba ang aking niya nito noon dito doon pag").split(" "));
const terms = (q: string): string[] =>
  [...new Set(q.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/[\s-]+/).filter((w) => w.length >= 2 && !STOP.has(w)))].slice(0, 10);

/** How many of the question's words a topic must contain: one for a short question, two when there are three or more words (so one loose word like "weather" cannot carry a match alone). */
const need = (ts: string[]): number => (ts.length >= 3 ? 2 : 1);
/** How many of the question's words the topic contains. Each word is a group ("vacation | leave", in $5) so a synonym or a repaired spelling counts as the same word. */
const MATCHED = (cfg: string): string => `(SELECT count(*) FROM unnest($5::text[]) w WHERE t.search @@ to_tsquery('${cfg}', w))`;
/** The question as a search: the words to look for ($1), and the groups they came in ($5). */
const plan = (q: string, lang: HelpLang): { base: string[]; groups: string[][]; flat: string[]; query: string; groupQ: string[] } => {
  const base = terms(q);
  const groups = expandTerms(base, lang);
  const flat = [...new Set(groups.flat())];
  return { base, groups, flat, query: flat.join(" | "), groupQ: groups.map((g) => g.join(" | ")) };
};

/** Which kinds of reader a person is, from their roles: their own topics come first. */
export function helpAudience(roles: string[]): string[] {
  const out = new Set<string>(["all", "employee"]);
  for (const r of roles) {
    if (r === "manager") out.add("manager");
    if (["owner", "hr_admin"].includes(r)) { out.add("hr"); out.add("admin"); }
    if (["payroll_officer", "payroll_approver", "payroll_specialist"].includes(r)) out.add("payroll");
    if (["auditor", "platform_super_admin", "platform_support"].includes(r)) out.add("admin");
    if (r === "data_protection_officer") out.add("dpo");
  }
  return [...out];
}

const textOf = (b: HelpBlock): string => (b.t === "ul" || b.t === "steps" ? (b.items ?? []).join(" ") : b.t === "table" ? [(b.head ?? []).join(" "), ...(b.rows ?? []).map((r) => r.join(" "))].join(" ") : b.text ?? "");

const hhmm = (m: number): string => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_TYPE: Record<string, string> = { regular_holiday: "regular holiday", special_nonworking: "special non-working day", special_working: "special working day" };
/** An answer kept for next time stays good this long, because the settings behind it can change. */
const SAVED_HOURS = 24;
/** Words that show a question wants a list from the company's settings, not a how-to from the manual. */
const DATA_CUE = /\b(which|what (are|is)|list|available|upcoming|next|do we have|kinds? of|types? of|ano|alin|listahan|susunod|mga uri)\b/i;
const INTENT = /^(holiday|shift|schedul|roster|hour|work|leave|type|kind|categor|avail|offer|which|half|file|document|certificate|rest|day|off|piyesta|pista|bakasyon|uri|klase|pahinga|araw)/;

/** The fixed words of an answer taken from the company's settings, in each language. */
const WORDS = {
  en: {
    days: DAYS, dayType: DAY_TYPE, holidays: "These are the next holidays set up for your company:", noHolidays: "No upcoming holidays are set up yet. HR adds them in Leave setup.",
    shifts: "These are the shifts set up for your company:", flexible: (h: number) => `flexible, ${h} hours a day`, range: (a: string, b: string) => `${a} to ${b}`, brk: "break", grace: "grace", min: "min",
    leaves: "These kinds of leave are set up for your company:", counted: (d: unknown) => `counted in ${String(d)} days`, half: ", half days allowed", doc: ", needs a file (such as a medical certificate)",
    rest: (d: string) => `Your company's usual rest days are ${d}. A shift can set its own rest days.`, and: " and ",
    note: "This comes from your company's settings, not the manual. HR can change it, so it may differ later.",
  },
  tl: {
    days: ["Linggo", "Lunes", "Martes", "Miyerkules", "Huwebes", "Biyernes", "Sabado"],
    dayType: { regular_holiday: "regular holiday", special_nonworking: "special non-working day", special_working: "special working day" } as Record<string, string>,
    holidays: "Ito ang mga susunod na holiday na naka-set up para sa kumpanya mo:", noHolidays: "Wala pang naka-set up na darating na holiday. Idinadagdag ito ng HR sa Leave setup.",
    shifts: "Ito ang mga shift na naka-set up para sa kumpanya mo:", flexible: (h: number) => `flexible, ${h} oras bawat araw`, range: (a: string, b: string) => `${a} hanggang ${b}`, brk: "break", grace: "grace", min: "min",
    leaves: "Ito ang mga uri ng leave na naka-set up para sa kumpanya mo:", counted: (d: unknown) => `binibilang sa ${String(d)} araw`, half: ", puwede ang kalahating araw", doc: ", kailangan ng file (tulad ng medical certificate)",
    rest: (d: string) => `Ang karaniwang rest day ng kumpanya mo ay ${d}. Puwedeng magtakda ng sariling rest day ang isang shift.`, and: " at ",
    note: "Galing ito sa settings ng kumpanya mo, hindi sa manual. Puwedeng baguhin ito ng HR, kaya maaaring magbago ito sa susunod.",
  },
} as const;

/** A question about the asker's own filings needs a status word and a first-person word; "how do I file leave" stays a manual question. */
const FILING_STATE = /\b(status|ready|issued|done|pending|approved|rejected|cancelled|balance|balances|remaining|left|filed|submitted|credits?|natitira|ilan|kumusta|nasaan|naaprubahan)\b/i;
const FILING_SELF = /\b(my|mine|i|ko|ako|akin|aking)\b/i;
const HOW_TO = /\b(how|paano|pano)\b(?! (many|much))/i;
const MINE = {
  en: {
    status: { pending: "waiting for approval", approved: "approved", rejected: "rejected", cancelled: "cancelled", expired: "expired", issued: "issued, ready to download" } as Record<string, string>,
    offsetBalance: "This is your offset time off (earned from overtime):", noOffsetType: "Your company has not set up offset time off.", offsetHead: "Your latest offset requests:", noOffset: "You have not asked for offset yet.", otOffsetHead: "Your latest overtime filed as offset:", asOffset: "as offset",
    certHead: "Your latest certificate requests:", noCert: "You have not asked for a certificate yet.", coe: "Certificate of employment", asked: "asked",
    days: "days", hours: "hours", in: "time in", out: "time out", balance: "This is your leave balance:",
    leaveHead: "Your latest leave requests:", noLeave: "You have not filed any leave yet.", otHead: "Your latest overtime requests:", noOt: "You have not filed any overtime yet.",
    fixHead: "Your latest time corrections:", noFix: "You have not filed any time correction yet.",
    note: "This comes from your own filings, so only you see it. The reasons you wrote are not shown here.",
  },
  tl: {
    status: { pending: "naghihintay ng approval", approved: "approved na", rejected: "rejected", cancelled: "kinansela", expired: "nag-expire", issued: "na-issue na, puwede nang i-download" } as Record<string, string>,
    offsetBalance: "Ito ang offset time off mo (galing sa overtime):", noOffsetType: "Wala pang offset time off na naka-set up ang kumpanya mo.", offsetHead: "Ang mga huling offset request mo:", noOffset: "Wala ka pang hiniling na offset.", otOffsetHead: "Ang mga huling overtime mo na na-file bilang offset:", asOffset: "bilang offset",
    certHead: "Ang mga huling certificate request mo:", noCert: "Wala ka pang hiniling na certificate.", coe: "Certificate of employment", asked: "hiniling noong",
    days: "araw", hours: "oras", in: "time in", out: "time out", balance: "Ito ang leave balance mo:",
    leaveHead: "Ang mga huling leave request mo:", noLeave: "Wala ka pang na-file na leave.", otHead: "Ang mga huling overtime request mo:", noOt: "Wala ka pang na-file na overtime.",
    fixHead: "Ang mga huling time correction mo:", noFix: "Wala ka pang na-file na time correction.",
    note: "Galing ito sa sarili mong mga filing, kaya ikaw lang ang makakakita. Hindi ipinapakita rito ang mga dahilang isinulat mo.",
  },
} as const;

/** Questions about other people: "Maria's leave", "his payslip", "everyone's balance", "ni Juan". The chat never answers these, except birthdays people chose to share. */
const OTHERS_CUE = /\b(his|her|hers|their|theirs|everyone|everybody|employees|colleagues?|co-?workers?|team ?mates?|niya|nila|kanila)\b|\b(?!(?:what|who|it|that|here|there|how|where|when|let)\b)[a-z]+'s\b|\b(ni|kay)\s+[a-z]{2,}/i;
const PRIVATE_DATA = /\b(certificates?|coe|offset|payslips?|salary|salaries|wages?|pay|sahod|suweldo|sweldo|leave|balance|requests?|overtime|address|phone|mobile|contact|attendance|kpi|score|rating|tin|sss|philhealth|pag-?ibig|loan|records?|details|info|information|email|status|late)\b/i;
/** "List my approvals / who is waiting for my approval, with reason": the approver's inbox holds other people's filings, so the chat points to Approvals. */
const APPROVAL_INBOX = /\b(approvals?|aprubahan|pa-?approve)\b/i;
const INBOX_LIST = /\b(list|names?|who|whose|show|give|provide|inbox|team|reasons?|pangalan|sino)\b/i;
const PAYSLIP =/\b(payslips?|salary|salaries|wages?|sahod|suweldo|sweldo|take-?home|net pay)\b/i;
const BIRTHDAY = /\b(birthdays?|bday|kaarawan)\b/i;
const PROFILE = /\b(department|position|job|title|manager|supervisor|employee (no|number|id)|date hired|hired|my details|my profile)\b/i;
const ATTEND = /\b(attendance|clocked|punched|punch|late|present|absent|worked|time in|time out|timein|timeout)\b/i;
const WHEN = /\b(today|now|yesterday|week|did i|am i|ngayon|kanina)\b/i;
const NAME_SKIP = new Set(["birthday", "birthdays", "bday", "kaarawan", "today", "tomorrow", "month", "next", "upcoming", "soon", "whose", "when", "who", "celebrate", "celebrating", "visible", "shown", "share", "shared", "sharing", "enabled", "enable", "turned", "turn", "see", "show", "list", "everyone", "anyone", "company", "week", "year", "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december", "susunod", "ngayon", "buwan"]);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const md = (iso: string): string => `${MON[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
const plusDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The fixed words of the answers about the asker's own details, in each language. */
const SELF = {
  en: {
    refuseOther: "I can only look up your own filings and details. Other people's records are not shown here. Managers see their team's requests in Approvals, and HR sees people records under People.",
    refusePay: "No. Nobody's payslip or pay can be shown here except your own, and this chat does not show pay amounts at all. Your own payslips are on the Payslips screen, and only you can open them.",
    ownPay: "Your payslips are on the Payslips screen. This chat does not show pay amounts. Only you can open your own payslips.",
    profile: "This is what the system holds for you:", none: "Not set", empNo: "Employee number", dept: "Department", pos: "Position", mgr: "Reports to", hired: "Date hired",
    attToday: (st: string, w: string, l: number) => `Today: ${st}. Worked ${w}${l > 0 ? `, late ${l} min` : ""}.`, attNone: "No attendance is recorded for you yet today.", attWeek: (a: number, i: number) => `Last 7 days: ${a} absent, ${i} with a missing punch.`,
    attSt: { present: "present", absent: "absent", leave: "on leave", holiday: "holiday", restday: "rest day", incomplete: "a punch is missing" } as Record<string, string>,
    bdayMine: (on: boolean) => on ? "Yes. Your birthday is shared: the company sees the day and month, never the year. You can turn it off in My details." : "No. Your birthday is not shared. Only you see it. You can turn it on in My details if you want the company to greet you.",
    bdayToday: "Birthdays today:", bdayNoToday: "Nobody who shares their birthday has one today.", bdayMonth: "Birthdays this month:", bdayNoMonth: "Nobody who shares their birthday has one this month.", bdayNext: "Birthdays in the next 30 days:", bdayNoNext: "No shared birthdays in the next 30 days.",
    bdayPerson: "Shared birthdays I found:", bdayNoPerson: "I could not find a shared birthday for that. A birthday is shown only when the person chose to share it.", you: "you",
    bdayNote: "Only people who chose to share their birthday are shown, and only the day and month.",
    openApprovals: "I can't list the requests waiting for your approval here, because they belong to other people. Please open Approvals: it shows who asked, the dates or hours, the reason and any file, and you can Approve or Reject there.",
    waiting: (n: number) => (n === 0 ? "Nothing of yours is waiting for approval." : `Waiting for approval: ${n}.`), schedHead: "Your latest schedule change requests:", noSched: "You have not filed any schedule change yet.", schedFrom: "from", schedTo: "to",
  },
  tl: {
    refuseOther: "Ang sarili mo lang na filing at detalye ang mahahanap ko. Hindi ipinapakita rito ang records ng ibang tao. Nakikita ng manager ang request ng team niya sa Approvals, at nakikita ng HR ang records ng mga tao sa People.",
    refusePay: "Hindi. Walang payslip o sahod ng iba na maipapakita rito maliban sa sarili mo, at hindi nagpapakita ng halaga ng sahod ang chat na ito. Nasa Payslips screen ang mga payslip mo, at ikaw lang ang makakabukas nito.",
    ownPay: "Nasa Payslips screen ang mga payslip mo. Hindi nagpapakita ng halaga ng sahod ang chat na ito. Ikaw lang ang makakabukas ng sarili mong payslip.",
    profile: "Ito ang hawak ng system tungkol sa iyo:", none: "Wala pa", empNo: "Employee number", dept: "Department", pos: "Position", mgr: "Nag-uulat kay", hired: "Petsa ng pagkakahire",
    attToday: (st: string, w: string, l: number) => `Ngayon: ${st}. Nagtrabaho ng ${w}${l > 0 ? `, huli ng ${l} min` : ""}.`, attNone: "Wala pang naitalang attendance para sa iyo ngayong araw.", attWeek: (a: number, i: number) => `Huling 7 araw: ${a} absent, ${i} na kulang ang punch.`,
    attSt: { present: "present", absent: "absent", leave: "naka-leave", holiday: "holiday", restday: "rest day", incomplete: "kulang ang punch" } as Record<string, string>,
    bdayMine: (on: boolean) => on ? "Oo. Naka-share ang birthday mo: araw at buwan lang ang nakikita ng kumpanya, hindi ang taon. Puwede mo itong i-off sa My details." : "Hindi. Hindi naka-share ang birthday mo. Ikaw lang ang nakakakita. Puwede mo itong i-on sa My details kung gusto mong batiin ka ng kumpanya.",
    bdayToday: "Mga birthday ngayon:", bdayNoToday: "Walang nagse-share ng birthday na may birthday ngayon.", bdayMonth: "Mga birthday ngayong buwan:", bdayNoMonth: "Walang nagse-share ng birthday na may birthday ngayong buwan.", bdayNext: "Mga birthday sa susunod na 30 araw:", bdayNoNext: "Walang naka-share na birthday sa susunod na 30 araw.",
    bdayPerson: "Mga naka-share na birthday na nakita ko:", bdayNoPerson: "Wala akong nakitang naka-share na birthday para diyan. Ipinapakita lang ang birthday kapag pinili ng tao na i-share ito.", you: "ikaw",
    bdayNote: "Ang mga taong pumili lang na i-share ang birthday nila ang ipinapakita, at araw at buwan lang.",
    openApprovals: "Hindi ko maililista rito ang mga request na naghihintay ng approval mo, dahil sa ibang tao ang mga iyon. Pakibukas ang Approvals: nandoon kung sino ang nag-file, ang petsa o oras, ang dahilan at ang file, at doon mo rin magagawa ang Approve o Reject.",
    waiting: (n: number) => (n === 0 ? "Walang request mo na naghihintay ng approval." : `Naghihintay ng approval: ${n}.`), schedHead: "Ang mga huling schedule change request mo:", noSched: "Wala ka pang na-file na schedule change.", schedFrom: "mula", schedTo: "hanggang",
  },
} as const;

/** The people whose birthdays the asker may see: the portal's own rule (opt-in by the person, day and month only, never the year). */
export type BirthdayLookup = (tenantId: string, principal: Principal, o: { from: string; to: string }) => Promise<{ items: Array<{ employeeId: string; name: string; date: string; mine: boolean }> }>;
export interface HelpDeps { db: Db; clock: Clock; birthdays?: BirthdayLookup }

/**
 * The Help hub's knowledge base (D346). It answers only from the manual text kept in the database: search and the quick-answer chat are plain
 * full-text lookups, no outside AI service is called and nothing a person asks is stored.
 */
export class HelpService {
  constructor(private readonly d: HelpDeps) {}

  /** Fills the company's copy of the manual the first time it is opened, and again when the shipped text changes. */
  private async ensure(tx: Tx, tenantId: string, lang: HelpLang): Promise<void> {
    const seed = SEED(lang);
    const [cur] = await tx.query(`SELECT count(*)::int AS n FROM help_topic WHERE lang = $1 AND content_version = $2`, [lang, seed.version]);
    if (cur && Number(cur["n"]) === seed.topics.length) return;
    for (const t of seed.topics) {
      await tx.query(
        `INSERT INTO help_topic (id, tenant_id, key, part, part_title, article_key, article_title, title, roles, sort, blocks, body_text, content_version, lang)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14)
         ON CONFLICT (tenant_id, lang, key) DO UPDATE SET part = EXCLUDED.part, part_title = EXCLUDED.part_title, article_key = EXCLUDED.article_key, article_title = EXCLUDED.article_title,
           title = EXCLUDED.title, roles = EXCLUDED.roles, sort = EXCLUDED.sort, blocks = EXCLUDED.blocks, body_text = EXCLUDED.body_text, content_version = EXCLUDED.content_version, updated_at = now()`,
        [newId(), tenantId, t.key, t.part, t.partTitle, t.articleKey, t.articleTitle, t.title, t.roles, t.sort, JSON.stringify(t.blocks), t.text, seed.version, lang],
      );
    }
    // a topic the manual no longer has is removed
    await tx.query(`DELETE FROM help_topic WHERE lang = $1 AND content_version <> $2`, [lang, seed.version]);
  }

  private summary(r: Row): HelpTopicSummary {
    return { key: r["key"], part: Number(r["part"]), partTitle: r["part_title"], articleKey: r["article_key"], articleTitle: r["article_title"], title: r["title"], roles: r["roles"] };
  }

  /** The table of contents: every topic, the reader's own first when `mine` is asked for by the screen (it sorts; nothing is hidden). */
  async contents(tenantId: string, lang: HelpLang = "en"): Promise<HelpTopicSummary[]> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.ensure(tx, tenantId, lang);
      return (await tx.query(`SELECT key, part, part_title, article_key, article_title, title, roles FROM help_topic WHERE lang = $1 ORDER BY sort`, [lang])).map((r) => this.summary(r));
    });
  }

  /** One chapter: all its topics in reading order, with pictures and tables. */
  async article(tenantId: string, articleKey: string, lang: HelpLang = "en"): Promise<{ key: string; title: string; partTitle: string; topics: Array<HelpTopicSummary & { blocks: HelpBlock[] }> }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.ensure(tx, tenantId, lang);
      const rows = await tx.query(`SELECT key, part, part_title, article_key, article_title, title, roles, blocks FROM help_topic WHERE lang = $2 AND article_key = $1 ORDER BY sort`, [articleKey, lang]);
      if (rows.length === 0) throw notFound();
      return { key: articleKey, title: rows[0]!["article_title"], partTitle: rows[0]!["part_title"], topics: rows.map((r) => ({ ...this.summary(r), blocks: r["blocks"] as HelpBlock[] })) };
    });
  }

  async search(tenantId: string, principal: Principal, q: string, lang: HelpLang = "en"): Promise<HelpHit[]> {
    const cfg = SEED(lang).cfg;
    const pl = plan(q, lang);
    if (pl.base.length === 0) return [];
    const audience = helpAudience(principal.roles);
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.ensure(tx, tenantId, lang);
      const rows = await tx.query(
        `WITH qq AS (SELECT to_tsquery('${cfg}', $1) AS q)
         SELECT t.key, t.part, t.part_title, t.article_key, t.article_title, t.title, t.roles,
                ts_headline('${cfg}', t.body_text, qq.q, 'StartSel=[[, StopSel=]], MaxWords=28, MinWords=14, MaxFragments=1') AS snippet,
                ts_rank_cd(t.search, qq.q, 32) * (CASE WHEN t.roles && $2::text[] THEN 1.3 ELSE 1 END) AS score
           FROM help_topic t, qq WHERE t.lang = $4 AND t.search @@ qq.q AND ${MATCHED(cfg)} >= $3 ORDER BY score DESC, t.sort LIMIT 12`,
        [pl.query, audience, need(pl.base), lang, pl.groupQ],
      );
      return rows.map((r) => ({ ...this.summary(r), snippet: String(r["snippet"]) }));
    });
  }

  /** The quick-answer chat: the best matching passages of the manual, quoted, with where to read more. It does not make anything up. */
  async ask(tenantId: string, principal: Principal, question: string, lang: HelpLang = "en"): Promise<HelpAnswer> {
    const cfg = SEED(lang).cfg;
    const pl = plan(question, lang);
    const ts = pl.flat;
    // the sentence with misspelt words put right and synonyms added, for the checks that read it
    const said = `${repairText(question, lang, (w) => STOP.has(w))} ${pl.flat.join(" ")}`;
    const none: HelpAnswer = { found: false, answer: [], sources: [], related: [] };
    if (pl.base.length === 0) return none;
    // "What is the status of my leave?", "how many leave days do I have left?": answered from the asker's own filings, never kept for others
    const norm = said.replace(/\u2019/g, "'");
    const mineSaid = FILING_SELF.test(norm) && !OTHERS_CUE.test(norm);
    if (!HOW_TO.test(norm) && !BIRTHDAY.test(norm)) {
      // someone else's data is never shown; their payslip least of all
      if (OTHERS_CUE.test(norm) && PRIVATE_DATA.test(norm)) return { found: true, from: "mine", answer: [{ kind: "warn", text: PAYSLIP.test(norm) ? SELF[lang].refusePay : SELF[lang].refuseOther }], sources: [], related: [] };
      if (mineSaid && PAYSLIP.test(norm)) return { found: true, from: "mine", answer: [{ kind: "p", text: SELF[lang].ownPay }], sources: [{ key: "payslips", title: lang === "tl" ? "Payslips" : "Payslips", articleTitle: "" }], related: [] };
    }
    if (APPROVAL_INBOX.test(norm) && INBOX_LIST.test(norm) && !HOW_TO.test(norm) && !BIRTHDAY.test(norm)) {
      return { found: true, from: "mine", answer: [{ kind: "p", text: SELF[lang].openApprovals }], sources: [], related: [] };
    }
    if (BIRTHDAY.test(norm) && !HOW_TO.test(norm)) {
      const b = await this.fromBirthdays(tenantId, principal, question, lang);
      if (b) return b;
    }
    if (FILING_STATE.test(said) && FILING_SELF.test(said) && !HOW_TO.test(said)) {
      const own = await this.d.db.withTenant(tenantId, (tx) => this.fromMyFilings(tx, principal, said, lang));
      if (own) return own;
    }
    if (mineSaid && !HOW_TO.test(norm) && (PROFILE.test(norm) || (ATTEND.test(norm) && WHEN.test(norm)))) {
      const me = await this.d.db.withTenant(tenantId, (tx) => this.fromMyself(tx, principal, norm, lang));
      if (me) return me;
    }
    // "Which shifts do we have?", "what are the next holidays?": a question about the company's own settings is answered from them first
    if (DATA_CUE.test(said) && !/\b(how|paano|pano)\b/i.test(said)) {
      const mine = await this.beyondManual(tenantId, ts, none, lang);
      if (mine.found) return mine;
    }
    const audience = helpAudience(principal.roles);
    const rows = await this.d.db.withTenant(tenantId, async (tx) => {
      await this.ensure(tx, tenantId, lang);
      return tx.query(
        `WITH qq AS (SELECT to_tsquery('${cfg}', $1) AS q)
         SELECT t.key, t.article_title, t.title, t.blocks, ts_rank_cd(t.search, qq.q, 32) * (CASE WHEN t.roles && $2::text[] THEN 1.3 ELSE 1 END) AS score
           FROM help_topic t, qq WHERE t.lang = $4 AND t.search @@ qq.q AND ${MATCHED(cfg)} >= $3 ORDER BY score DESC, t.sort LIMIT 4`,
        [pl.query, audience, need(pl.base), lang, pl.groupQ],
      );
    });
    if (rows.length === 0) return this.beyondManual(tenantId, ts, none, lang);
    const best = rows[0]!;
    const hit = (b: HelpBlock): number => { const t = textOf(b).toLowerCase(); return ts.reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0); };
    const usable = (best["blocks"] as HelpBlock[]).filter((b) => ["p", "note", "warn", "ul", "steps", "table"].includes(b.t));
    const ranked = usable.map((b, i) => ({ b, i, s: hit(b) })).sort((x, y) => y.s - x.s || x.i - y.i).slice(0, 3).sort((x, y) => x.i - y.i);
    const answer = ranked.map(({ b }) => ({
      kind: (b.t === "ul" || b.t === "steps" || b.t === "table" ? "list" : b.t) as "p" | "note" | "warn" | "list",
      text: b.t === "table" ? (b.rows ?? []).map((r) => `• ${r[0]}: ${r.slice(1).join(" ")}`).join("\n") : b.t === "ul" ? (b.items ?? []).map((x) => `• ${x}`).join("\n") : b.t === "steps" ? (b.items ?? []).map((x, n) => `${n + 1}. ${x}`).join("\n") : (b.text ?? ""),
    }));
    return {
      found: true,
      from: "manual",
      answer,
      sources: [{ key: String(best["key"]), title: String(best["title"]), articleTitle: String(best["article_title"]) }],
      related: rows.slice(1).map((r) => ({ key: String(r["key"]), title: String(r["title"]) })),
    };
  }

  /**
   * When the manual has nothing, the chat looks in the company's own settings (leave kinds, shifts, holidays, rest days): things every employee
   * may already see. It never reads a person's own records. The answer is kept by its key words so the next person gets it at once.
   */
  /** No passage of the manual fits: an earlier saved answer, or a look in the company's own settings (then kept for next time). */
  private async beyondManual(tenantId: string, ts: string[], none: HelpAnswer, lang: HelpLang): Promise<HelpAnswer> {
    // the saved key is made of the settings words only (holiday, shift, leave kinds...), so a name or number in the question is never kept
    const key = (lang === "tl" ? "tl " : "") + ts.filter((w) => INTENT.test(w)).sort().join(" ");
    if (key.replace(/^tl /, "").length < 2) return none;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const old = await this.saved(tx, key);
      if (old) return old;
      const a = await this.fromCompany(tx, tenantId, ts, lang);
      if (!a) return none;
      await this.keep(tx, tenantId, key, a);
      return a;
    });
  }

  /** The asker's own details and own attendance. Only their own employee record is read; nothing is kept. */
  private async fromMyself(tx: Tx, principal: Principal, q: string, lang: HelpLang): Promise<HelpAnswer | null> {
    const W = SELF[lang];
    const today = businessDate(this.d.clock.now());
    const [e] = await tx.query(
      `SELECT e.id, e.employee_no, to_char(e.date_hired,'Mon FMDD, YYYY') AS hired, d.name AS department, p.title AS position, mg.first_name || ' ' || mg.last_name AS manager
         FROM employee e
         LEFT JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$2")}
         LEFT JOIN department d ON d.id = m.department_id LEFT JOIN position p ON p.id = m.position_id
         LEFT JOIN employee mg ON mg.id = m.manager_employee_id AND mg.deleted_at IS NULL
        WHERE e.user_id = $1 AND e.deleted_at IS NULL`, [principal.userId, today]);
    if (!e) return null;
    const out: Array<{ kind: "p" | "note" | "warn" | "list"; text: string }> = [];
    if (PROFILE.test(q)) {
      out.push({ kind: "p", text: W.profile });
      out.push({ kind: "list", text: [`• ${W.empNo}: ${e["employee_no"] ?? W.none}`, `• ${W.dept}: ${e["department"] ?? W.none}`, `• ${W.pos}: ${e["position"] ?? W.none}`, `• ${W.mgr}: ${e["manager"] ?? W.none}`, `• ${W.hired}: ${e["hired"] ?? W.none}`].join("\n") });
    } else {
      const [d] = await tx.query(`SELECT status, worked_minutes, late_minutes FROM attendance_day WHERE employee_id = $1 AND work_date = $2::date AND deleted_at IS NULL`, [e["id"], today]);
      const [w] = await tx.query(`SELECT count(*) FILTER (WHERE status = 'absent')::int AS a, count(*) FILTER (WHERE status = 'incomplete')::int AS i FROM attendance_day WHERE employee_id = $1 AND work_date > $2::date - 7 AND work_date < $2::date AND deleted_at IS NULL`, [e["id"], today]);
      const mins = Number(d?.["worked_minutes"] ?? 0);
      out.push({ kind: "p", text: d ? W.attToday(W.attSt[String(d["status"])] ?? String(d["status"]), `${Math.floor(mins / 60)}h ${mins % 60}m`, Number(d["late_minutes"])) : W.attNone });
      out.push({ kind: "p", text: W.attWeek(Number(w?.["a"] ?? 0), Number(w?.["i"] ?? 0)) });
    }
    out.push({ kind: "note", text: MINE[lang].note });
    return { found: true, from: "mine", answer: out, sources: [], related: [] };
  }

  /**
   * Birthdays, by the portal's own rule (D209, D228): the asker's own, and only those colleagues who chose to share theirs, the day and month
   * only. Anyone else's birthday is never shown, however the question is worded.
   */
  private async fromBirthdays(tenantId: string, principal: Principal, question: string, lang: HelpLang): Promise<HelpAnswer | null> {
    if (!this.d.birthdays) return null;
    const W = SELF[lang];
    const q = question.toLowerCase();
    const reply = (head: string, rows: string[], note = true): HelpAnswer => ({ found: true, from: "mine", answer: [{ kind: "p", text: head }, ...(rows.length ? [{ kind: "list" as const, text: rows.join("\n") }] : []), ...(note ? [{ kind: "note" as const, text: W.bdayNote }] : [])], sources: [], related: [] });
    // "is my birthday visible / shared / enabled?": the asker's own choice
    if (/\b(my|mine|ko)\b/.test(q) && /\b(visible|shown|share|shared|sharing|enabled?|turned|turn|celebrate|greet|greeting|seen|see)\b/.test(q)) {
      const [e] = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT celebrate_birthday FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]));
      if (e) return { found: true, from: "mine", answer: [{ kind: "p", text: W.bdayMine(e["celebrate_birthday"] === true) }], sources: [], related: [] };
    }
    const today = businessDate(this.d.clock.now());
    const look = async (from: string, to: string) => { try { return (await this.d.birthdays!(tenantId, principal, { from, to })).items; } catch { return null; } };
    const row = (i: { name: string; date: string; mine: boolean }) => `• ${md(i.date)}: ${i.name}${i.mine ? ` (${W.you})` : ""}`;
    const words = [...new Set(q.replace(/[^a-z\s-]/g, " ").split(/[\s-]+/).filter((w) => w.length >= 3 && !NAME_SKIP.has(w) && !STOP.has(w)))];
    const named = words.length > 0 && !/\b(today|month|next|upcoming|soon|susunod|buwan)\b/.test(q);
    if (named) {
      // a person by name: only a shared birthday can be found; the next one within a year
      const found = new Map<string, { name: string; date: string; mine: boolean }>();
      for (let k = 0; k < 4; k++) {
        const from = plusDays(today, k * 92);
        const items = await look(from, plusDays(from, 91));
        if (!items) return null;
        for (const i of items) if (!found.has(i.employeeId) && words.some((w) => i.name.toLowerCase().split(/\s+/).includes(w))) found.set(i.employeeId, i);
      }
      return found.size ? reply(W.bdayPerson, [...found.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 10).map(row)) : reply(W.bdayNoPerson, [], false);
    }
    if (/\b(today|ngayon)\b/.test(q)) { const it = await look(today, today); return it ? reply(it.length ? W.bdayToday : W.bdayNoToday, it.slice(0, 15).map(row)) : null; }
    if (/\b(month|buwan)\b/.test(q)) {
      const first = `${today.slice(0, 8)}01`, last = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
      const it = await look(first, last); return it ? reply(it.length ? W.bdayMonth : W.bdayNoMonth, it.slice(0, 20).map(row)) : null;
    }
    const it = await look(today, plusDays(today, 29));
    return it ? reply(it.length ? W.bdayNext : W.bdayNoNext, it.slice(0, 15).map(row)) : null;
  }

  /**
   * The asker's own filings: leave, overtime and time corrections (status only, never the reason text) and their leave balance.
   * Only the signed-in person's own employee record is read. The answer is never kept for anyone else.
   */
  private async fromMyFilings(tx: Tx, principal: Principal, q: string, lang: HelpLang): Promise<HelpAnswer | null> {
    const [emp] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
    if (!emp) return null;
    const M = MINE[lang];
    const offset = /\b(offset|offsets|compensatory)\b/i.test(q);
    const leave = /\b(leave|bakasyon|vacation|sick|sl|vl)\b/i.test(q) || offset;
    const ot = /\b(overtime|ot)\b/i.test(q);
    const fix = /\b(correction|corrections|punch|missed|forgot|timelog)\b/i.test(q);
    const cert = /\b(certificate|certificates|coe|certification|sertipiko)\b/i.test(q);
    const balance = /\b(balance|balances|remaining|left|credits?|natitira|ilan)\b/i.test(q);
    const sched = /\b(schedule|shift|roster|day off)\b/i.test(q);
    const all = !leave && !ot && !fix && !sched && !cert; // "my filings", "my requests": everything
    const st = (s: unknown): string => M.status[String(s)] ?? String(s);
    const out: Array<{ kind: "p" | "note" | "warn" | "list"; text: string }> = [];
    // a leave type is counted in days or in hours; the offset type (earned from overtime) is the one asked about by "offset"
    const only = offset ? " AND t.earned_from_overtime" : "";
    const amount = (n: unknown, unit: unknown): string => `${Number(n)} ${unit === "hours" ? M.hours : M.days}`;
    if (leave && balance) {
      const rows = await tx.query(
        `SELECT t.name, t.unit, COALESCE(SUM(l.days), 0) AS d FROM leave_ledger l JOIN leave_type t ON t.id = l.leave_type_id AND t.tenant_id = l.tenant_id
          WHERE l.employee_id = $1 AND t.deleted_at IS NULL AND t.active${only} GROUP BY t.name, t.unit ORDER BY t.name LIMIT 20`, [emp["id"]]);
      if (rows.length) {
        out.push({ kind: "p", text: offset ? M.offsetBalance : M.balance });
        out.push({ kind: "list", text: rows.map((r) => `• ${r["name"]}: ${amount(r["d"], r["unit"])}`).join("\n") });
      } else if (offset) out.push({ kind: "p", text: M.noOffsetType });
    }
    if ((leave && !balance) || all) {
      const rows = await tx.query(
        `SELECT to_char(r.start_date,'Mon FMDD, YYYY') AS s, to_char(r.end_date,'Mon FMDD, YYYY') AS e, r.days, r.status, t.name, t.unit
           FROM leave_request r JOIN leave_type t ON t.id = r.leave_type_id AND t.tenant_id = r.tenant_id
          WHERE r.employee_id = $1 AND r.deleted_at IS NULL${only} ORDER BY r.created_at DESC LIMIT 5`, [emp["id"]]);
      out.push({ kind: "p", text: rows.length ? (offset ? M.offsetHead : M.leaveHead) : offset ? M.noOffset : M.noLeave });
      if (rows.length) out.push({ kind: "list", text: rows.map((r) => `• ${r["name"]}, ${r["s"] === r["e"] ? r["s"] : `${r["s"]} – ${r["e"]}`} (${amount(r["days"], r["unit"])}): ${st(r["status"])}`).join("\n") });
    }
    if (ot || all || (offset && !balance)) {
      // "offset" also covers overtime that was filed to be taken as offset time off instead of pay
      const rows = await tx.query(`SELECT to_char(work_date,'Mon FMDD, YYYY') AS d, minutes, status, credit_as FROM overtime_request WHERE employee_id = $1 AND deleted_at IS NULL${offset && !ot ? " AND credit_as = 'offset'" : ""} ORDER BY created_at DESC LIMIT 5`, [emp["id"]]);
      if (!offset || ot || rows.length) out.push({ kind: "p", text: rows.length ? (offset && !ot ? M.otOffsetHead : M.otHead) : M.noOt });
      if (rows.length) out.push({ kind: "list", text: rows.map((r) => `• ${r["d"]} (${Math.round(Number(r["minutes"]) / 6) / 10} ${M.hours}${r["credit_as"] === "offset" ? `, ${M.asOffset}` : ""}): ${st(r["status"])}`).join("\n") });
    }
    if (fix || all) {
      const rows = await tx.query(`SELECT to_char(work_date,'Mon FMDD, YYYY') AS d, direction, status FROM attendance_correction WHERE employee_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 5`, [emp["id"]]);
      out.push({ kind: "p", text: rows.length ? M.fixHead : M.noFix });
      if (rows.length) out.push({ kind: "list", text: rows.map((r) => `• ${r["d"]} (${r["direction"] === "in" ? M.in : M.out}): ${st(r["status"])}`).join("\n") });
    }
    if (sched || all) {
      const rows = await tx.query(`SELECT to_char(effective_from,'Mon FMDD, YYYY') AS f, to_char(effective_to,'Mon FMDD, YYYY') AS t, status FROM schedule_change_request WHERE employee_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 5`, [emp["id"]]);
      out.push({ kind: "p", text: rows.length ? SELF[lang].schedHead : SELF[lang].noSched });
      if (rows.length) out.push({ kind: "list", text: rows.map((r) => `• ${SELF[lang].schedFrom} ${r["f"]}${r["t"] ? ` ${SELF[lang].schedTo} ${r["t"]}` : ""}: ${st(r["status"])}`).join("\n") });
    }
    if (cert || all) {
      // the name of the certificate and its status only: the purpose and any note HR wrote are not shown. No certificate name means the certificate of employment.
      const rows = await tx.query(`SELECT to_char(created_at AT TIME ZONE 'Asia/Manila','Mon FMDD, YYYY') AS d, certificate_name, status FROM coe_request WHERE employee_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 5`, [emp["id"]]);
      out.push({ kind: "p", text: rows.length ? M.certHead : M.noCert });
      if (rows.length) out.push({ kind: "list", text: rows.map((r) => `• ${r["certificate_name"] ?? M.coe}, ${M.asked} ${r["d"]}: ${st(r["status"])}`).join("\n") });
    }
    if (all) {
      const [w] = await tx.query(
        `SELECT (SELECT count(*) FROM leave_request WHERE employee_id = $1 AND status = 'pending' AND deleted_at IS NULL)
              + (SELECT count(*) FROM overtime_request WHERE employee_id = $1 AND status = 'pending' AND deleted_at IS NULL)
              + (SELECT count(*) FROM attendance_correction WHERE employee_id = $1 AND status = 'pending' AND deleted_at IS NULL)
              + (SELECT count(*) FROM schedule_change_request WHERE employee_id = $1 AND status = 'pending' AND deleted_at IS NULL)
              + (SELECT count(*) FROM coe_request WHERE employee_id = $1 AND status = 'pending' AND deleted_at IS NULL) AS n`, [emp["id"]]);
      out.unshift({ kind: "p", text: SELF[lang].waiting(Number(w?.["n"] ?? 0)) });
    }
    if (out.length === 0) return null;
    out.push({ kind: "note", text: M.note });
    return { found: true, from: "mine", answer: out, sources: [], related: [] };
  }

  private async fromCompany(tx: Tx, tenantId: string, ts: string[], lang: HelpLang): Promise<HelpAnswer | null> {
    const W = WORDS[lang];
    const has = (re: RegExp): boolean => ts.some((w) => re.test(w));
    const out: Array<{ kind: "p" | "note" | "warn" | "list"; text: string }> = [];
    if (has(/^(holiday|piyesta|pista)/)) {
      const rows = await tx.query(`SELECT to_char(holiday_date,'Mon FMDD, YYYY') AS d, name, day_type FROM holiday WHERE deleted_at IS NULL AND holiday_date >= $1::date ORDER BY holiday_date LIMIT 8`, [this.d.clock.now().toISOString().slice(0, 10)]);
      out.push({ kind: "p", text: rows.length ? W.holidays : W.noHolidays });
      if (rows.length) out.push({ kind: "list", text: rows.map((r) => `• ${r["d"]}: ${r["name"]} (${(W.dayType as Record<string, string>)[String(r["day_type"])] ?? r["day_type"]})`).join("\n") });
    }
    if (has(/^(shift|schedul|roster)/) || (has(/^hour/) && has(/^work/))) {
      const rows = await tx.query(`SELECT code, name, kind, start_min, end_min, break_min, grace_min, required_min FROM shift WHERE deleted_at IS NULL AND active ORDER BY code LIMIT 12`);
      if (rows.length) {
        out.push({ kind: "p", text: W.shifts });
        out.push({ kind: "list", text: rows.map((r) => `• ${r["name"]} (${r["code"]}): ${r["kind"] === "flexible" ? W.flexible(Math.round(Number(r["required_min"]) / 6) / 10) : W.range(hhmm(Number(r["start_min"])), hhmm(Number(r["end_min"])))}, ${W.brk} ${r["break_min"]} ${W.min}, ${W.grace} ${r["grace_min"]} ${W.min}`).join("\n") });
      }
    }
    if (has(/^(leave|bakasyon)/) && has(/^(type|kind|categor|avail|offer|which|half|file|document|certificate|uri|klase)/)) {
      const rows = await tx.query(`SELECT name, code, day_count, allow_half_day, requires_document FROM leave_type WHERE deleted_at IS NULL AND active ORDER BY name LIMIT 20`);
      if (rows.length) {
        out.push({ kind: "p", text: W.leaves });
        out.push({ kind: "list", text: rows.map((r) => `• ${r["name"]}: ${W.counted(r["day_count"])}${r["allow_half_day"] ? W.half : ""}${r["requires_document"] ? W.doc : ""}`).join("\n") });
      }
    }
    if (has(/^(rest|pahinga)/) || (has(/^(day|araw)/) && has(/^off/))) {
      const [r] = await tx.query(`SELECT rest_days FROM leave_setting WHERE deleted_at IS NULL LIMIT 1`);
      const days: number[] = (r?.["rest_days"] as number[] | undefined) ?? [0, 6];
      out.push({ kind: "p", text: W.rest(days.map((d) => W.days[d]).join(W.and)) });
    }
    if (out.length === 0) return null;
    out.push({ kind: "note", text: W.note });
    return { found: true, from: "company", answer: out, sources: [], related: [] };
  }

  private async saved(tx: Tx, key: string): Promise<HelpAnswer | null> {
    const [r] = await tx.query(`UPDATE help_learned SET hits = hits + 1 WHERE term_key = $1 AND updated_at > $2::timestamptz RETURNING answer`, [key, new Date(this.d.clock.now().getTime() - SAVED_HOURS * 3600_000).toISOString()]);
    return r ? { ...(r["answer"] as HelpAnswer), from: "saved" } : null;
  }

  private async keep(tx: Tx, tenantId: string, key: string, a: HelpAnswer): Promise<void> {
    await tx.query(
      `INSERT INTO help_learned (id, tenant_id, term_key, answer, source) VALUES ($1,$2,$3,$4::jsonb,'company')
       ON CONFLICT (tenant_id, term_key) DO UPDATE SET answer = EXCLUDED.answer, updated_at = now(), hits = help_learned.hits + 1`,
      [newId(), tenantId, key, JSON.stringify(a)],
    );
  }
}
