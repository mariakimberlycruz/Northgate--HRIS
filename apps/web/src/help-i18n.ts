import { ACTOR_LABEL, ROLE_FLOWS, type Actor, type RoleFlows } from "./help-flows";
import { ACTOR_LABEL_TL, ROLE_FLOWS_TL } from "./help-flows-tl";
import { VIDEO_CHAPTERS, VIDEO_CHAPTERS_TL } from "./help-video";

// The Help hub in two languages (English and Tagalog). The manual text itself comes from the API (?lang=); this file holds the words of the
// screen around it, the process diagrams and the video chapter names. Names of screens and buttons stay in English in both because the app is in English.

export type Lang = "en" | "tl";
export const LANGS: Array<{ id: Lang; label: string }> = [{ id: "en", label: "English" }, { id: "tl", label: "Tagalog" }];
const KEY = "ng.help.lang";
/** The reader's choice, kept in this browser; first time, Tagalog if the browser is set to Filipino or Tagalog. */
export function loadLang(): Lang {
  try {
    const v = window.localStorage.getItem(KEY);
    if (v === "en" || v === "tl") return v;
  } catch { /* storage blocked: use the default */ }
  return /^(fil|tl)\b/i.test(window.navigator?.language ?? "") ? "tl" : "en";
}
export function saveLang(l: Lang): void {
  try { window.localStorage.setItem(KEY, l); } catch { /* ignore */ }
}

export interface Strings {
  title: string; sub: string; langLabel: string;
  tabs: { ask: string; guide: string; video: string; process: string }; tabsAria: string;
  searchSr: string; searchPh: string; clear: string; resultsAria: string; loadingResults: string;
  nothing: (q: string) => string; tryWords: string; askChat: string;
  all: string; onlyMine: string; show: (what: string) => string; chaptersWhat: string; processesWhat: string;
  hello: string; suggest: Record<string, string[]>; looking: string; yourQuestion: string; typeQ: string; ask: string; chatAria: string; foot: string;
  notFound: string; openGuide: string; readMore: (t: string) => string; savedEarlier: string; foundCompany: string; foundMine: string; floatOpen: string; floatClose: string; floatTitle: string; floatFull: string;
  chapters: string; forYou: string; pdf: string; loadingGuide: string; loadingChapter: string; goodToKnow: string; careful: string;
  videoMissing: string; videoNoPlay: string; narrated: (min: number, n: number) => string; manualPdf: string; videoNote: string; videoChapters: string;
  showAs: string; diagram: string; steps: string; readSteps: string; showProcessesFor: string; yours: string; readDiagrams: string; whoDoes: string; dynKey: string;
  setBy: string; setByShort: string; saveAsPicture: string; saveTitle: string; diagramAria: (t: string) => string; stepAria: (n: number, who: string, text: string) => string; downloadAria: (t: string) => string;
  loading: (what: string) => string;
  pdfUrl: string; actor: Record<Actor, string>; flows: RoleFlows[]; video: Array<{ start: number; title: string }>;
}

const EN: Strings = {
  title: "Help", sub: "Ask a question, read the guide, watch the tutorial or follow a process.", langLabel: "Language",
  tabs: { ask: "Ask", guide: "Guide", video: "Video", process: "Processes" }, tabsAria: "Help sections",
  searchSr: "Search the help", searchPh: "Search the help: leave, payslip, punch…", clear: "Clear search", resultsAria: "Search results", loadingResults: "results",
  nothing: (q) => `Nothing found for “${q}”.`, tryWords: "Try one or two simple words, like “leave” or “payslip”, or ask the chat in your own words.", askChat: "Ask the chat",
  all: "All", onlyMine: "Only mine", show: (w) => `Show ${w}`, chaptersWhat: "chapters", processesWhat: "processes",
  hello: "Hi! Ask me how something works, or about your own requests, leave balance, attendance and birthdays. I answer from the user manual and from your own records, so I never guess.",
  suggest: {
    employee: ["What is the status of my requests?", "How many leave days do I have left?", "Whose birthday is today?", "How do I ask for leave?", "My punch is missing, how do I fix it?"],
    manager: ["How do I approve a request?", "How do I score my team's KPIs?"],
    hr: ["How do I add an employee?", "How do I set up approval workflows?"],
    payroll: ["How does a pay run move?", "Why is the Rules unverified bar showing?"],
    admin: ["How do I choose how people sign in?", "How do I invite a user?"],
    dpo: ["How do I handle a privacy request?"],
  },
  looking: "Looking in the manual…", yourQuestion: "Your question", typeQ: "Type your question…", ask: "Ask", chatAria: "Quick answers", foot: "Answers come from the user manual and from your own records. Only you see your records. Other people's data is never shown, and what you ask is not saved.",
  notFound: "I could not find that in the manual. Try fewer or simpler words, or look through the guide.", openGuide: "Open the guide", readMore: (t) => `Read more: ${t}`,
  savedEarlier: "Found in your company's settings earlier and kept for quick answers.", foundCompany: "Found by looking in your company's settings, and kept for quick answers next time.", foundMine: "Found in your own records. Only you can see this and it is not kept.", floatOpen: "Ask the assistant", floatClose: "Close the assistant", floatTitle: "Ask Northgate", floatFull: "Open Help",
  chapters: "Chapters", forYou: "For you", pdf: "Download the manual (PDF)", loadingGuide: "the guide", loadingChapter: "the chapter", goodToKnow: "Good to know. ", careful: "Careful. ",
  videoMissing: "The tutorial video is not installed on this server yet. Ask your administrator, or read the guide.", videoNoPlay: "Your browser cannot play this video.",
  narrated: (m, n) => `Narrated, with subtitles. About ${m} minutes, in ${n} chapters.`, manualPdf: "Manual (PDF)", videoNote: "", videoChapters: "Video chapters",
  showAs: "Show as", diagram: "Diagram", steps: "Steps", readSteps: "Read the steps", showProcessesFor: "Show the processes for", yours: " · yours", readDiagrams: "How to read the diagrams", whoDoes: "Who does the step",
  dynKey: "Set by your company: it can differ between companies", setBy: "Set by your company.", setByShort: "Set by your company", saveAsPicture: "Save as picture", saveTitle: "Save this diagram as a picture (PNG)",
  diagramAria: (t) => `Diagram: ${t}.`, stepAria: (n, who, text) => `Step ${n}, ${who}: ${text}`, downloadAria: (t) => `Download the diagram of ${t} as a picture`,
  loading: (w) => `Loading ${w}…`,
  pdfUrl: "/help/Northgate-HRIS-User-Manual.pdf", actor: ACTOR_LABEL, flows: ROLE_FLOWS, video: VIDEO_CHAPTERS,
};

/** Tagalog changes only the content: the manual text, the chat's words, the diagrams and the video chapter names. The controls (tabs, buttons, toggles, search) stay in English like the rest of the app. */
const TL: Strings = {
  ...EN,
  hello: "Kumusta! Itanong mo sa akin kung paano gumagana ang isang bagay, o ang tungkol sa sarili mong request, leave balance, attendance at birthday. Sumasagot ako mula sa gabay sa paggamit at sa sarili mong records, kaya hindi ako nanghuhula.",
  suggest: {
    employee: ["Ano ang status ng mga request ko?", "Ilang leave ang natitira sa akin?", "Sino ang may birthday ngayon?", "Paano ako magre-request ng leave?", "Kulang ang punch ko, paano ito ayusin?"],
    manager: ["Paano ako mag-aapprove ng request?", "Paano ko bibigyan ng score ang mga KPI ng team ko?"],
    hr: ["Paano magdagdag ng empleyado?", "Paano mag-set up ng approval workflows?"],
    payroll: ["Paano dumadaan ang isang pay run?", "Bakit may Rules unverified bar?"],
    admin: ["Paano pipiliin kung paano mag-sign in ang mga tao?", "Paano mag-imbita ng user?"],
    dpo: ["Paano asikasuhin ang privacy request?"],
  },
  looking: "Naghahanap sa gabay…", foot: "Galing sa gabay sa paggamit at sa sarili mong records ang mga sagot. Ikaw lang ang nakakakita ng records mo. Hindi kailanman ipinapakita ang data ng iba, at hindi sine-save ang itinatanong mo.",
  notFound: "Hindi ko iyon nakita sa gabay. Subukan ang mas kaunti o mas simpleng salita, o tingnan ang gabay.",
  savedEarlier: "Nakita sa settings ng kumpanya mo kanina at itinabi para sa mabilisang sagot.", foundCompany: "Nakita sa settings ng kumpanya mo, at itinabi para sa mabilisang sagot sa susunod.", foundMine: "Nakita sa sarili mong records. Ikaw lang ang makakakita nito at hindi ito itinatabi.", floatOpen: "Magtanong sa assistant", floatClose: "Isara ang assistant", floatTitle: "Magtanong sa Northgate", floatFull: "Buksan ang Help",
  goodToKnow: "Mabuting malaman. ", careful: "Mag-ingat. ",
  narrated: (m, n) => `May narration at subtitle. Mga ${m} minuto, may ${n} kabanata.`, videoNote: "Ang narration at subtitle ng video ay nasa English. Ang mga pangalan ng kabanata sa kanan ay nasa Tagalog.",
  dynKey: "Itinakda ng kumpanya mo: maaaring magkaiba sa bawat kumpanya", setBy: "Itinakda ng kumpanya mo.", setByShort: "Itinakda ng kumpanya mo",
  stepAria: (n, who, text) => `Hakbang ${n}, ${who}: ${text}`,
  pdfUrl: "/help/Northgate-HRIS-User-Manual-Tagalog.pdf", actor: ACTOR_LABEL_TL, flows: ROLE_FLOWS_TL, video: VIDEO_CHAPTERS_TL,
};

export const STRINGS: Record<Lang, Strings> = { en: EN, tl: TL };
