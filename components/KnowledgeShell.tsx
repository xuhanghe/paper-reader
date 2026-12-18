"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MarkdownAnswer, type MarkdownComponents } from "./MarkdownAnswer";
import { SearchPalette } from "./SearchPalette";
import { parseCitation } from "@/lib/citations";
import { cardOfLink, linkCard, linkProfile } from "@/lib/knowledge-links";
import type { KnowledgeOverview } from "@/lib/knowledge-run";
import { goToResult, type Locator } from "@/lib/search-nav";
import styles from "./knowledge-shell.module.css";

// The notebook, read: the profile, and one card per paper, as the nightly
// pass wrote them (lib/knowledge). Nothing is edited here. A card's turns and
// pages are links into the Reader, and the profile's papers are links to
// their cards.

type Overview = KnowledgeOverview & { profileText: string | null };
type Card = { id: string; title: string; zoteroKey?: string; writtenAt: number; asks: number; turns: Record<string, { annotationId?: string; page?: number }>; card: string };

const PROFILE = "profile";
// Which page of the notebook was open; kept with the rest of how the reader was left
const OPEN_KEY = "paper-reader:knowledge-open:v1";
const WHILE_RUNNING_MS = 2500;
const AT_REST_MS = 45_000;

const when = (ts: number) => new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const dayOf = (ts: number) => new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(ts).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });

type Follow = { card: (id: string) => void; turn: (n: number) => void; page: (n: number) => void };

function NotebookLink({ href, children, follow }: { href?: string; children?: React.ReactNode; follow: React.RefObject<Follow> }) {
  const card = cardOfLink(href);
  if (card) {
    return <button type="button" className="pr-cite pr-cite-turn" title="Open this paper's card" onClick={() => follow.current.card(card)}>{children}</button>;
  }
  const citation = parseCitation(href);
  if (citation?.kind === "turn") {
    return <button type="button" className="pr-cite pr-cite-turn" title="Open that question in the Reader" onClick={() => follow.current.turn(citation.turn)}>{children}<span className="pr-cite-tag">↗</span></button>;
  }
  if (citation?.kind === "paper") {
    return <button type="button" className="pr-cite pr-cite-paper" title="Open that page in the Reader" onClick={() => follow.current.page(citation.page)}>{children}<span className="pr-cite-tag">↗</span></button>;
  }
  return <a href={href} target="_blank" rel="noreferrer" style={{ color: "var(--accent)", textDecoration: "underline" }}>{children}</a>;
}

function statusLine(overview: Overview): string {
  const running = overview.running;
  if (running) {
    const p = running.progress;
    if (p.phase === "gathering") return "Reading what you left on your papers…";
    if (p.phase === "profile") return "Writing the profile…";
    return p.total ? `Writing cards — ${Math.min(p.done + 1, p.total)} of ${p.total}` : "Every card is up to date; checking the profile…";
  }
  const last = overview.lastRun;
  if (!last?.finishedAt) return last ? "The last update did not finish." : "Nothing written yet.";
  const wrote = last.written ? `${last.written} card${last.written === 1 ? "" : "s"} rewritten` : "nothing had changed";
  return `Updated ${when(last.finishedAt)} — ${last.stopped ? "stopped part way" : wrote}`;
}

export function KnowledgeShell() {
  const router = useRouter();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [open, setOpen] = useState<string>(PROFILE);
  const [card, setCard] = useState<Card | null>(null);
  const [cardMissing, setCardMissing] = useState(false);
  const [asking, setAsking] = useState(false);
  // Where an assistant connects to read the library: this reader's own
  // address, known only in the browser
  const [connector, setConnector] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    // After mount, so the server's page and the browser's first agree
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setConnector(`${window.location.origin}/api/mcp`);
    try {
      const kept = localStorage.getItem(OPEN_KEY);
      if (kept) setOpen(kept);
    } catch {
      // no storage: the profile opens
    }
  }, []);
  const connectCommand = `claude mcp add --transport http --scope user paper-reader ${connector}`;
  const copyCommand = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(connectCommand);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // no clipboard here: the command is on the page to be selected
    }
  }, [connectCommand]);
  const select = useCallback((id: string) => {
    setOpen(id);
    try { localStorage.setItem(OPEN_KEY, id); } catch { /* not kept */ }
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/knowledge", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setOverview((await res.json()) as Overview);
      setUnreachable(false);
    } catch {
      setUnreachable(true);
    }
  }, []);

  const running = !!overview?.running;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, running ? WHILE_RUNNING_MS : AT_REST_MS);
    const back = () => { if (!document.hidden) void load(); };
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", back); };
  }, [load, running]);

  // The card open, fetched again whenever the pass has written it anew
  const writtenAt = overview?.papers.find((p) => p.id === open)?.writtenAt;
  useEffect(() => {
    if (open === PROFILE) return;
    let gone = false;
    fetch(`/api/knowledge?paper=${encodeURIComponent(open)}`, { cache: "no-store" })
      .then(async (res) => {
        if (gone) return;
        if (!res.ok) { setCard(null); setCardMissing(true); return; }
        setCard((await res.json()) as Card);
        setCardMissing(false);
      })
      .catch(() => { if (!gone) { setCard(null); setCardMissing(true); } });
    return () => { gone = true; };
  }, [open, writtenAt]);
  const shown = open !== PROFILE && card?.id === open ? card : null;

  const act = useCallback(async (body: Record<string, unknown>) => {
    setAsking(true);
    try {
      await fetch("/api/knowledge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      await load();
    } finally {
      setAsking(false);
    }
  }, [load]);

  // What a link in the page does, read when it is clicked: the components
  // handed to the Markdown keep their identity whatever is open
  const follow = useRef<Follow>({ card: () => {}, turn: () => {}, page: () => {} });
  useEffect(() => {
    const go = (loc: Locator) => goToResult(loc, "knowledge", (href) => router.push(href));
    follow.current = {
      card: select,
      turn: (n) => {
        if (!shown) return;
        const place = shown.turns[String(n)] ?? {};
        go({ kind: "conversation", paperId: shown.id, title: shown.title, zoteroKey: shown.zoteroKey, annotationId: place.annotationId, turn: n, page: place.page });
      },
      page: (n) => {
        if (shown) go({ kind: "paper", paperId: shown.id, title: shown.title, zoteroKey: shown.zoteroKey, page: n });
      },
    };
  }, [router, select, shown]);
  const components = useMemo<MarkdownComponents>(() => ({ a: ({ href, children }) => <NotebookLink href={href} follow={follow}>{children}</NotebookLink> }), []);

  const papers = useMemo(() => overview?.papers ?? [], [overview]);
  const profileSource = overview?.profileText ?? null;
  const profileText = useMemo(() => (profileSource ? linkProfile(profileSource, papers.map((p) => p.id)) : null), [profileSource, papers]);
  const cardText = useMemo(() => (shown ? linkCard(shown.card, Object.keys(shown.turns).map(Number)) : null), [shown]);

  const empty = !!overview && !papers.length && !overview.profileText;
  const progress = overview?.running?.progress;
  const writingNow = progress?.phase === "cards" ? progress.current : [];

  return (
    <div className="pr-reader-shell h-screen flex flex-col overflow-hidden" style={{ background: "var(--paper)" }}>
      <header className="pr-app-bar">
        <div className="pr-brand select-none"><span>P</span><strong>Paper Reader</strong></div>
        <nav className="pr-surface-switch" aria-label="Application surface">
          <Link href="/">Reader</Link>
          <Link href="/workspace">Workspace</Link>
          <Link href="/knowledge" className="active" aria-current="page">Knowledge</Link>
        </nav>
        <div className="pr-reader-actions"><SearchPalette surface="knowledge" /></div>
      </header>

      <main className={styles.shell}>
        <aside className={styles.rail} aria-label="Pages of the knowledge base">
          <div className={styles.status}>
            <p className={styles.statusLine} aria-live="polite">{overview ? statusLine(overview) : unreachable ? "The knowledge base could not be reached." : "Opening…"}</p>
            {writingNow.length > 0 && <p className={styles.statusNow}>{writingNow.join(" · ")}</p>}
            {overview && !running && overview.nextAt !== undefined && <p className={styles.statusNext}>Next by itself: {when(overview.nextAt)}</p>}
            {overview && !running && overview.failed.length > 0 && (
              <p className={styles.statusWarn} title={overview.failed.map((f) => `${f.title}: ${f.error}`).join("\n")}>
                {overview.failed.length} card{overview.failed.length === 1 ? "" : "s"} could not be written; tried again next time
              </p>
            )}
            {overview && !running && overview.profileError && <p className={styles.statusWarn} title={overview.profileError}>The profile could not be written; tried again next time</p>}
            {overview && (running
              ? <button type="button" className={styles.action} disabled={asking} onClick={() => void act({ action: "stop" })}>Stop</button>
              : <button type="button" className={styles.action} disabled={asking} onClick={() => void act({ action: "run" })}>Update now</button>)}
          </div>

          <nav className={styles.pages}>
            <button type="button" className={open === PROFILE ? styles.pageOn : styles.page} aria-current={open === PROFILE ? "page" : undefined} onClick={() => select(PROFILE)}>
              <strong>Research profile</strong>
              <small>{overview?.profile ? `written ${dayOf(overview.profile.writtenAt)}` : "not written yet"}</small>
            </button>
            {papers.length > 0 && <h2 className={styles.heading}>Papers · {papers.length}</h2>}
            {papers.map((p) => (
              <button key={p.id} type="button" className={open === p.id ? styles.pageOn : styles.page} aria-current={open === p.id ? "page" : undefined} onClick={() => select(p.id)}>
                <strong>{p.title}</strong>
                <small>{p.asks ? `${p.asks} question${p.asks === 1 ? "" : "s"}` : "notes only"}{p.lastAskedAt ? ` · ${dayOf(p.lastAskedAt)}` : ""}</small>
              </button>
            ))}
          </nav>

          {connector && (
            <details className={styles.connect}>
              <summary>Connect an assistant</summary>
              <p>An assistant on a device that can open this page can read all of this — the profile, the cards, the papers and the conversations — and add a paper to the library when you ask it to, or file one under a collection once you have agreed to that move. It can change nothing else, and remove nothing. In Claude Code, once:</p>
              <code>{connectCommand}</code>
              <button type="button" className={styles.quiet} onClick={() => void copyCommand()}>{copied ? "Copied" : "Copy the command"}</button>
            </details>
          )}
        </aside>

        <section className={styles.reading}>
          {empty ? (
            <div className={styles.empty}>
              <h1>Your knowledge base</h1>
              <p>One card for every paper you have left something on — your questions, your notes, your highlights — saying what the paper is and what you did with it: what you dug into, what you came to understand, where you were stuck, what is still open. And one profile of your reading across all of them.</p>
              <p>It is written by a model from the record of your reading, and written again whenever that record has moved on. Nothing in it is the record itself.</p>
              {running ? <p className={styles.emptyNote}>{statusLine(overview!)}</p> : <button type="button" className={styles.action} disabled={asking} onClick={() => void act({ action: "run" })}>Write it now</button>}
            </div>
          ) : open === PROFILE ? (
            <article className={styles.article}>
              {profileText ? (
                <>
                  <p className={styles.meta}>Written {overview?.profile ? when(overview.profile.writtenAt) : ""} from {papers.length} card{papers.length === 1 ? "" : "s"}</p>
                  <MarkdownAnswer content={profileText} components={components} />
                </>
              ) : (
                <p className={styles.emptyNote}>{overview ? "The profile is written once there is a card to write it from." : ""}</p>
              )}
            </article>
          ) : (
            <article className={styles.article}>
              {shown && cardText ? (
                <>
                  <div className={styles.metaRow}>
                    <p className={styles.meta}>Written {when(shown.writtenAt)}{shown.asks ? ` from ${shown.asks} question${shown.asks === 1 ? "" : "s"}` : ""}</p>
                    <span className={styles.metaActions}>
                      <button type="button" className={styles.quiet} onClick={() => follow.current.page(1)}>Open the paper</button>
                      <button type="button" className={styles.quiet} disabled={asking || running} title="Have this card written again from the record" onClick={() => void act({ action: "run", only: [shown.id], force: true })}>Rewrite this card</button>
                    </span>
                  </div>
                  <MarkdownAnswer content={cardText} components={components} />
                </>
              ) : (
                <p className={styles.emptyNote}>{cardMissing ? "This paper has no card." : ""}</p>
              )}
            </article>
          )}
        </section>
      </main>
    </div>
  );
}
