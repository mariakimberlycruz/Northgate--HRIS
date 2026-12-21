import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Me } from "./api";
import { request } from "./api";
import { Icon } from "./icons";
import type { Flow, FlowStep } from "./help-flows";
import { FlowDiagram } from "./help-diagram";
import { LANGS, loadLang, saveLang, STRINGS, type Lang, type Strings } from "./help-i18n";
import { ErrorNote, messageOf, PageHeading, useLoad } from "./ui";

function Loading({ what, t }: { what: string; t: Strings }) {
  return <p role="status" className="muted">{t.loading(what)}</p>;
}

// The Help hub (D346): one place for the manual, the tutorial video, the process diagrams and a quick-answer chat. Opened from the "?" in the
// top bar (#/help). The manual and the chat read the knowledge base the API keeps in the database; the chat only quotes the manual.

type Tab = "ask" | "guide" | "video" | "process";
const TABS: Array<{ id: Tab; icon: string }> = [
  { id: "ask", icon: "chat" },
  { id: "guide", icon: "directory" },
  { id: "video", icon: "play" },
  { id: "process", icon: "flow" },
];
const VIDEO_URL = "/help/Northgate-HRIS-Tutorial.mp4";

interface Topic { key: string; part: number; partTitle: string; articleKey: string; articleTitle: string; title: string; roles: string[] }
interface Block { t: string; text?: string; items?: string[]; head?: string[]; rows?: string[][]; file?: string; caption?: string; legend?: string[] }
interface Article { key: string; title: string; partTitle: string; topics: Array<Topic & { blocks: Block[] }> }
interface Hit extends Topic { snippet: string }
interface Answer { found: boolean; from?: "manual" | "company" | "saved" | "mine"; answer: Array<{ kind: string; text: string }>; sources: Array<{ key: string; title: string; articleTitle: string }>; related: Array<{ key: string; title: string }> }

const go = (p: { tab?: Tab; topic?: string; role?: string }): void => {
  const q = new URLSearchParams();
  if (p.tab) q.set("tab", p.tab);
  if (p.topic) q.set("topic", p.topic);
  if (p.role) q.set("role", p.role);
  window.location.hash = `#/help?${q.toString()}`;
};
/** Which parts of the manual are the reader's own. */
export const myRoles = (me: Me): string[] => {
  const out = ["all", "employee"];
  if (me.isManager) out.push("manager");
  if (me.roles.some((r) => ["owner", "hr_admin"].includes(r))) out.push("hr", "admin");
  if (me.roles.some((r) => ["payroll_officer", "payroll_approver", "payroll_specialist"].includes(r))) out.push("payroll");
  if (me.roles.includes("data_protection_officer")) out.push("dpo");
  return out;
};
export function HelpPage({ me, query }: { me: Me; query: URLSearchParams }) {
  const tab = (TABS.some((t) => t.id === query.get("tab")) ? query.get("tab") : "ask") as Tab;
  const mine = useMemo(() => myRoles(me), [me]);
  const [q, setQ] = useState("");
  const [lang, setLangState] = useState<Lang>(loadLang);
  const t = STRINGS[lang];
  const setLang = (l: Lang) => { saveLang(l); setLangState(l); };
  return (
    <div className="hp">
      <div className="ph hp-head">
        <div className="hp-title">
          <span className="hp-tile" aria-hidden="true">
            <Icon name="help" />
          </span>
          <div>
            <PageHeading>{t.title}</PageHeading>
            <p className="muted">{t.sub}</p>
          </div>
        </div>
        <div className="hp-seg hp-lang" role="group" aria-label={t.langLabel} lang="en">
          {LANGS.map((l) => (
            <button key={l.id} type="button" aria-pressed={lang === l.id} onClick={() => setLang(l.id)}>{l.label}</button>
          ))}
        </div>
        <HelpSearch q={q} setQ={setQ} t={t} />
      </div>
      {q.trim().length >= 2 ? (
        <SearchResults q={q.trim()} lang={lang} t={t} onPick={(k) => { setQ(""); go({ tab: "guide", topic: k }); }} onAsk={() => { setQ(""); go({ tab: "ask" }); }} />
      ) : (
        <>
          <div className="hp-tabs" role="tablist" aria-label={t.tabsAria}>
            {TABS.map((tab_) => (
              <button key={tab_.id} type="button" role="tab" aria-selected={tab === tab_.id} className={`hp-tab${tab === tab_.id ? " on" : ""}`} onClick={() => go({ tab: tab_.id })}>
                <Icon name={tab_.icon} />
                <span>{t.tabs[tab_.id]}</span>
              </button>
            ))}
          </div>
          {tab === "ask" ? <AskPanel mine={mine} lang={lang} t={t} /> : null}
          {tab === "guide" ? <GuidePanel mine={mine} topic={query.get("topic")} lang={lang} t={t} /> : null}
          {tab === "video" ? <VideoPanel t={t} /> : null}
          {tab === "process" ? <ProcessPanel mine={mine} role={query.get("role")} t={t} /> : null}
        </>
      )}
    </div>
  );
}

// ---- search ----
function HelpSearch({ q, setQ, t }: { q: string; setQ: (v: string) => void; t: Strings }) {
  return (
    <label className="hp-search">
      <Icon name="search" />
      <span className="sr-only">{t.searchSr}</span>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.searchPh} autoComplete="off" />
      {q ? (
        <button type="button" className="ib hp-clear" aria-label={t.clear} title={t.clear} onClick={() => setQ("")}>
          <Icon name="x" />
        </button>
      ) : null}
    </label>
  );
}

/** The matched words come back between [[ and ]]; they are shown in bold. */
function Marked({ text }: { text: string }) {
  const parts = text.split(/(\[\[.*?\]\])/g);
  return <>{parts.map((p, i) => (p.startsWith("[[") ? <mark key={i}>{p.slice(2, -2)}</mark> : <span key={i}>{p}</span>))}</>;
}

function SearchResults({ q, lang, t, onPick, onAsk }: { q: string; lang: Lang; t: Strings; onPick: (key: string) => void; onAsk: () => void }) {
  const [state, setState] = useState<{ hits: Hit[] | null; error: string | null }>({ hits: null, error: null });
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      request<{ hits: Hit[] }>("GET", `/v1/help/search?q=${encodeURIComponent(q)}&lang=${lang}`).then(
        (r) => live && setState({ hits: r.hits, error: null }),
        (e: unknown) => live && setState({ hits: null, error: messageOf(e) }),
      );
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [q, lang]);
  return (
    <section className="card hp-results" aria-live="polite" aria-label={t.resultsAria}>
      <ErrorNote error={state.error} />
      {state.hits === null && !state.error ? <Loading what={t.loadingResults} t={t} /> : null}
      {state.hits?.length === 0 ? (
        <div className="hp-empty">
          <p>
            <strong>{t.nothing(q)}</strong>
          </p>
          <p className="muted">{t.tryWords}</p>
          <button type="button" className="primary" onClick={onAsk}>
            {t.askChat}
          </button>
        </div>
      ) : null}
      <ul className="hp-hitlist">
        {state.hits?.map((h) => (
          <li key={h.key}>
            <button type="button" className="hp-hit" onClick={() => onPick(h.key)}>
              <span className="hp-hit-t">{h.title}</span>
              <span className="hp-hit-p">{h.articleTitle} · {h.partTitle.split(":")[0]}</span>
              <span className="hp-hit-s">
                <Marked text={h.snippet} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- chat ----
interface Msg { from: "me" | "bot"; text?: string; answer?: Answer }
function MineToggle({ on, set, what, t }: { on: boolean; set: (v: boolean) => void; what: string; t: Strings }) {
  return (
    <div className="hp-seg hp-mine" role="group" aria-label={t.show(what)}>
      <button type="button" aria-pressed={!on} onClick={() => set(false)}>{t.all}</button>
      <button type="button" aria-pressed={on} onClick={() => set(true)}>{t.onlyMine}</button>
    </div>
  );
}

export function AskPanel({ mine, lang, t }: { mine: string[]; lang: Lang; t: Strings }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const chips = useMemo(() => [...new Set(mine.flatMap((r) => t.suggest[r] ?? []))].slice(0, 5), [mine, t]);
  useEffect(() => { end.current?.scrollIntoView?.({ block: "nearest" }); }, [msgs, busy]);
  const send = async (qn: string) => {
    const question = qn.trim();
    if (!question || busy) return;
    setMsgs((m) => [...m, { from: "me", text: question }]);
    setText("");
    setBusy(true);
    try {
      const a = await request<Answer>("POST", "/v1/help/ask", { question, lang });
      setMsgs((m) => [...m, { from: "bot", answer: a }]);
    } catch (e) {
      setMsgs((m) => [...m, { from: "bot", text: messageOf(e) }]);
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); void send(text); };
  return (
    <section className="card hp-chat" aria-label={t.chatAria}>
      <div className="hp-log" role="log" aria-live="polite" aria-relevant="additions">
        <div className="hp-msg bot">
          <p>{t.hello}</p>
          {chips.length > 0 ? (
            <div className="chips" aria-label="Suggested questions">
              {chips.map((c) => (
                <button key={c} type="button" className="chip" onClick={() => void send(c)}>
                  {c}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        {msgs.map((m, i) =>
          m.from === "me" ? (
            <div key={i} className="hp-msg me"><p>{m.text}</p></div>
          ) : (
            <div key={i} className="hp-msg bot">
              {m.text ? <p>{m.text}</p> : null}
              {m.answer ? <AnswerView a={m.answer} t={t} /> : null}
            </div>
          ),
        )}
        {busy ? <div className="hp-msg bot"><p className="muted">{t.looking}</p></div> : null}
        <div ref={end} />
      </div>
      <form className="hp-ask" onSubmit={submit}>
        <label className="sr-only" htmlFor="hp-q">{t.yourQuestion}</label>
        <input id="hp-q" value={text} onChange={(e) => setText(e.target.value)} placeholder={t.typeQ} maxLength={300} autoComplete="off" />
        <button type="submit" className="primary" disabled={busy || text.trim().length === 0}>
          {t.ask}
        </button>
      </form>
      <p className="hp-foot muted">{t.foot}</p>
    </section>
  );
}

function AnswerView({ a, t }: { a: Answer; t: Strings }) {
  if (!a.found)
    return (
      <>
        <p>{t.notFound}</p>
        <p><button type="button" className="chip" onClick={() => go({ tab: "guide" })}>{t.openGuide}</button></p>
      </>
    );
  return (
    <>
      {a.answer.map((x, i) => (
        <p key={i} className={`hp-a ${x.kind === "note" ? "hp-note" : x.kind === "warn" ? "hp-warn" : ""}`}>{x.text}</p>
      ))}
      {a.sources[0] ? (
        <>
      {flowsFor(a.sources[0]!.key, t).slice(0, 1).map((f) => <FlowCard key={f.id} f={f} bare t={t} />)}
      <p className="hp-src">
        <button type="button" className="chip chip-brand" onClick={() => go({ tab: "guide", topic: a.sources[0]!.key })}>
          {t.readMore(a.sources[0]!.title)}
        </button>
        {a.related.map((r) => (
          <button key={r.key} type="button" className="chip" onClick={() => go({ tab: "guide", topic: r.key })}>
            {r.title}
          </button>
        ))}
      </p>
        </>
      ) : (
        <p className="hp-src muted">
          <Icon name="sliders" /> {a.from === "mine" ? t.foundMine : a.from === "saved" ? t.savedEarlier : t.foundCompany}
        </p>
      )}
    </>
  );
}

// ---- guide ----
function GuidePanel({ mine, topic, lang, t }: { mine: string[]; topic: string | null; lang: Lang; t: Strings }) {
  const contents = useLoad(() => request<{ topics: Topic[] }>("GET", `/v1/help/contents?lang=${lang}`), [lang]);
  const chapters = useMemo(() => {
    const seen = new Map<string, { key: string; title: string; part: number; partTitle: string; mine: boolean }>();
    for (const t of contents.data?.topics ?? []) if (!seen.has(t.articleKey)) seen.set(t.articleKey, { key: t.articleKey, title: t.articleTitle, part: t.part, partTitle: t.partTitle, mine: t.roles.some((r) => mine.includes(r)) });
    return [...seen.values()];
  }, [contents.data, mine]);
  const topicKey = topic ?? "";
  const articleKey = topicKey.split(".")[0] || chapters[0]?.key || "";
  const [open, setOpen] = useState(false);
  const [onlyMine, setOnlyMine] = useState(false);
  if (contents.loading) return <Loading what={t.loadingGuide} t={t} />;
  if (contents.error) return <ErrorNote error={contents.error} />;
  const parts = [...new Set(chapters.map((c) => c.part))];
  const idx = chapters.findIndex((c) => c.key === articleKey);
  const cur = chapters[idx];
  return (
    <div className="hp-guide">
      <aside className="hp-toc card" aria-label={t.chapters}>
        <button type="button" className="hp-toc-t" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <Icon name="menu" />
          <span>{cur?.title ?? t.chapters}</span>
        </button>
        <nav className={open ? "open" : ""}>
          <MineToggle on={onlyMine} set={setOnlyMine} what={t.chaptersWhat} t={t} />
          {parts.map((p) => {
            const list = chapters.filter((c) => c.part === p && (!onlyMine || c.mine || c.key === articleKey));
            if (list.length === 0) return null;
            return (
              <div key={p} className="hp-part">
                <p className="hp-part-h">
                  {list[0]!.partTitle}
                  {list.some((c) => c.mine) ? <span className="pill pill-accent">{t.forYou}</span> : null}
                </p>
                {list.map((c) => (
                  <a key={c.key} href={`#/help?tab=guide&topic=${encodeURIComponent(c.key)}`} aria-current={c.key === articleKey ? "page" : undefined} onClick={() => setOpen(false)}>
                    {c.title}
                  </a>
                ))}
              </div>
            );
          })}
        </nav>
        <a className="hp-pdf" href={t.pdfUrl} download>
          <Icon name="download" />
          <span>{t.pdf}</span>
        </a>
      </aside>
      <ArticleView articleKey={articleKey} focus={topicKey} prev={chapters[idx - 1]} next={chapters[idx + 1]} lang={lang} t={t} />
    </div>
  );
}

function ArticleView({ articleKey, focus, prev, next, lang, t }: { articleKey: string; focus: string; prev?: { key: string; title: string }; next?: { key: string; title: string }; lang: Lang; t: Strings }) {
  const art = useLoad(() => (articleKey ? request<Article>("GET", `/v1/help/articles/${encodeURIComponent(articleKey)}?lang=${lang}`) : Promise.resolve(null)), [articleKey, lang]);
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    if (art.loading) return;
    const el = (focus.includes(".") ? document.getElementById(`t-${focus}`) : null) ?? top.current;
    el?.scrollIntoView?.({ block: "start" });
  }, [art.loading, focus, articleKey]);
  if (art.loading) return <section className="card hp-art"><Loading what={t.loadingChapter} t={t} /></section>;
  if (art.error) return <section className="card hp-art"><ErrorNote error={art.error} /></section>;
  if (!art.data) return null;
  return (
    <section className="card hp-art" ref={top} aria-label={art.data.title}>
      <p className="hp-eyebrow">{art.data.partTitle}</p>
      <h2 className="hp-h1">{art.data.title}</h2>
      {art.data.topics.map((tp, i) => (
        <div key={tp.key} id={`t-${tp.key}`} className="hp-topic">
          {i > 0 ? <h3 className="hp-h2">{tp.title}</h3> : null}
          {tp.blocks.map((b, n) => <BlockView key={n} b={b} t={t} />)}
        </div>
      ))}
      {flowsFor(articleKey, t).map((f) => <FlowCard key={f.id} f={f} bare t={t} />)}
      <div className="hp-pn">
        {prev ? <a href={`#/help?tab=guide&topic=${prev.key}`}><Icon name="chev-left" /> {prev.title}</a> : <span />}
        {next ? <a href={`#/help?tab=guide&topic=${next.key}`}>{next.title} <Icon name="chev" /></a> : null}
      </div>
    </section>
  );
}

function BlockView({ b, t }: { b: Block; t: Strings }): ReactNode {
  switch (b.t) {
    case "p": return <p>{b.text}</p>;
    case "h": return <h3 className="hp-h2">{b.text}</h3>;
    case "note": return <p className="hp-callout hp-note"><strong>{t.goodToKnow}</strong>{b.text}</p>;
    case "warn": return <p className="hp-callout hp-warn"><strong>{t.careful}</strong>{b.text}</p>;
    case "ul": return <ul>{b.items?.map((x, i) => <li key={i}>{x}</li>)}</ul>;
    case "steps": return <ol className="hp-steps">{b.items?.map((x, i) => <li key={i}>{x}</li>)}</ol>;
    case "table":
      return (
        <div className="table-wrap">
          <table>
            <thead><tr>{b.head?.map((h, i) => <th key={i} scope="col">{h}</th>)}</tr></thead>
            <tbody>{b.rows?.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    case "shot":
      return (
        <figure className="hp-fig">
          <img src={`/help/shots/${b.file}`} alt={b.caption ?? ""} loading="lazy" />
          <figcaption>{b.caption}</figcaption>
          {b.legend && b.legend.length > 0 ? <ol className="hp-legend">{b.legend.map((l, i) => <li key={i}>{l}</li>)}</ol> : null}
        </figure>
      );
    default: return null;
  }
}

// ---- video ----
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
function VideoPanel({ t }: { t: Strings }) {
  const v = useRef<HTMLVideoElement>(null);
  const [missing, setMissing] = useState(false);
  const [at, setAt] = useState(0);
  const chaptersV = t.video;
  const active = [...chaptersV].reverse().find((c) => c.start <= at + 0.5)?.start;
  const seek = (s: number) => { if (v.current) { v.current.currentTime = s; void v.current.play(); } };
  return (
    <div className="hp-video">
      <section className="card hp-player">
        {missing ? (
          <p className="note note-error" role="alert">{t.videoMissing}</p>
        ) : (
          <video ref={v} controls preload="metadata" src={VIDEO_URL} onError={() => setMissing(true)} onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}>
            {t.videoNoPlay}
          </video>
        )}
        <div className="hp-vfoot">
          <span className="muted">{t.narrated(Math.ceil((chaptersV[chaptersV.length - 1]?.start ?? 0) / 60), chaptersV.length)}{t.videoNote ? ` ${t.videoNote}` : ""}</span>
          <a className="button" href={t.pdfUrl} download><Icon name="download" /> {t.manualPdf}</a>
        </div>
      </section>
      <nav className="card hp-chapters" aria-label={t.videoChapters}>
        <h2>{t.chapters}</h2>
        <ol>
          {chaptersV.map((c) => (
            <li key={c.start}>
              <button type="button" className={c.start === active ? "on" : ""} aria-current={c.start === active ? "true" : undefined} onClick={() => seek(c.start)}>
                <span className="hp-time">{clock(c.start)}</span>
                <span>{c.title}</span>
              </button>
            </li>
          ))}
        </ol>
      </nav>
    </div>
  );
}

// ---- process diagrams ----
function ProcessPanel({ mine, role, t }: { mine: string[]; role: string | null; t: Strings }) {
  const [onlyMine, setOnlyMine] = useState(false);
  const roles = onlyMine ? t.flows.filter((r) => mine.includes(r.id)) : t.flows;
  const first = roles.find((r) => mine.includes(r.id)) ?? roles[0]!;
  const cur = roles.find((r) => r.id === role) ?? first;
  return (
    <div className="hp-proc">
      <MineToggle on={onlyMine} set={setOnlyMine} what={t.processesWhat} t={t} />
      <div className="hp-roles" role="tablist" aria-label={t.showProcessesFor}>
        {roles.map((r) => (
          <button key={r.id} type="button" role="tab" aria-selected={cur.id === r.id} className={`chip${cur.id === r.id ? " on" : ""}`} onClick={() => go({ tab: "process", role: r.id })}>
            {r.label}
            {mine.includes(r.id) ? <span className="hp-you">{t.yours}</span> : null}
          </button>
        ))}
      </div>
      <p className="muted hp-blurb">{cur.blurb}</p>
      <div className="hp-legendbar" aria-label={t.readDiagrams}>
        <span className="hp-key"><i className="hp-dot a-you" /> {t.whoDoes}</span>
        <span className="hp-key"><i className="hp-dyn-key" /> <Icon name="sliders" /> {t.dynKey}</span>
      </div>
      {cur.flows.map((f) => <FlowCard key={f.id} f={f} t={t} />)}
    </div>
  );
}

/** The process diagrams that belong to a manual topic (the chapter the diagram is explained in). */
function flowsFor(key: string, t: Strings): Flow[] {
  const k = key.startsWith("reqrules") ? "requests" : key;
  return t.flows.flatMap((r) => r.flows).filter((f) => f.chapter === k || k.startsWith(`${f.chapter}.`) || f.chapter.startsWith(`${k}.`));
}

function FlowCard({ f, bare, t }: { f: Flow; bare?: boolean; t: Strings }) {
  const [view, setView] = useState<"diagram" | "steps">(bare ? "steps" : "diagram");
  return (
    <article className="card hp-flow" aria-label={f.title}>
      <header className="hp-flow-h">
        <div>
          <h2>{f.title}</h2>
          <p className="muted">{f.goal}</p>
        </div>
        <div className="hp-flow-tools">
          {bare ? null : (
            <div className="hp-seg" role="group" aria-label={t.showAs}>
              <button type="button" aria-pressed={view === "diagram"} onClick={() => setView("diagram")}>{t.diagram}</button>
              <button type="button" aria-pressed={view === "steps"} onClick={() => setView("steps")}>{t.steps}</button>
            </div>
          )}
          {bare ? null : <a className="chip" href={`#/help?tab=guide&topic=${f.chapter}`}>{t.readSteps}</a>}
        </div>
      </header>
      {view === "diagram" ? (
        <FlowDiagram f={f} t={t} />
      ) : (
        <ol className="hp-chain">
          {f.steps.map((s, i) => <StepView key={i} s={s} n={i + 1} t={t} />)}
        </ol>
      )}
    </article>
  );
}

function StepView({ s, n, t }: { s: FlowStep; n: number; t: Strings }) {
  return (
    <li className={`hp-step a-${s.who}${s.dynamic ? " dyn" : ""}`}>
      <span className="hp-n" aria-hidden="true">{n}</span>
      <span className="hp-who">{t.actor[s.who]}</span>
      <span className="hp-what">{s.text}</span>
      {s.dynamic ? (
        <span className="hp-dyn">
          <Icon name="sliders" />
          <span><strong>{t.setBy}</strong> {s.dynamic}</span>
        </span>
      ) : null}
      {s.or ? <span className="hp-or">{s.or}</span> : null}
    </li>
  );
}
