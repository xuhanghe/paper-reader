"use client";
import type { AskKind, SelectionIntent } from "@/lib/prompts";
import { useRef, useState, useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { extractZoteroItemText } from "@/lib/extract-text";
import { PAPER_TEXT_CHARS } from "@/lib/pdf-text";
import { isStale, mergeTakeaways } from "@/lib/takeaways";
import type { Highlight, PdfRects } from "@/types/session";
import dynamic from "next/dynamic";
import { useSession, sessionIdFor } from "@/hooks/useSession";
import { MindmapSidebar } from "@/components/MindmapSidebar";
import { ExplainPanel } from "@/components/AskPanel";
import { ZoteroLibrary } from "@/components/ZoteroLibrary";
import { SaveToZoteroModal } from "@/components/SaveToZoteroModal";
import { OpenUrlModal } from "@/components/OpenUrlModal";
import type { DocType } from "@/types/session";
import { AgentPicker } from "@/components/AgentPicker";
import { loadModelCatalog } from "@/hooks/useModelCatalog";
import { migrateLegacyCustomApi } from "@/lib/legacy-custom-api";
import { MaterialTabs, MaterialTab } from "@/components/MaterialTabs";
import { DEFAULT_HIGHLIGHT_COLOR } from "@/lib/highlight-colors";
import { createZoteroHighlight } from "@/lib/zotero-highlight-api";
import { providerIdFor } from "@/lib/provider-id";
import { readLines } from "@/lib/ndjson";
import { parseAgentEvent } from "@/lib/agent-events";
import { RegionResult } from "@/hooks/useRegionDrag";
import type { PdfViewerHandle, AskedPassage, SelectionSegment } from "@/components/PdfViewer";
import type { PanelScroll } from "@/components/AskPanel";
import { SkillsDrawer } from "@/components/SkillsDrawer";
import { SetupDialog } from "@/components/SetupDialog";
import { loadOpenTabs, saveOpenTabs, subscribeOpenTabs, upsertOpenTab } from "@/lib/open-tabs";
import { holdReload } from "@/lib/ui-sync";
import { cacheDocument, forgetDocument, getCachedDocument } from "@/lib/document-cache";
import { fetchZoteroDocument } from "@/lib/paper-data";
import { SearchPalette } from "@/components/SearchPalette";
import { onJump, takePendingJump, type Locator } from "@/lib/search-nav";
import { imageFields, messageImages } from "@/lib/message-images";
import { useAgentSkills } from "@/hooks/useAgentSkills";
import { ResizeHandle, usePanelWidth } from "@/components/ResizablePanel";
import { sameItems, useStableValue } from "@/hooks/useStableValue";
import Link from "next/link";

const PdfViewer = dynamic(() => import("@/components/PdfViewer").then((m) => m.PdfViewer), {
  ssr: false,
  loading: () => (
    <div className="flex-1 flex items-center justify-center text-gray-400 text-sm">
      Loading viewer…
    </div>
  ),
});

const HtmlViewer = dynamic(() => import("@/components/HtmlViewer").then((m) => m.HtmlViewer), {
  ssr: false,
});

const LAYOUT_KEY = "paper-reader:layout";
const SETUP_SEEN_KEY = "paper-reader:setup-seen";

// Panel sizes and open/closed state survive a refresh. First run opens the
// library only — the map pops open when a material is opened, and the explain
// panel opens itself on the first question.
type Layout = {
  zoteroOpen: boolean; explainOpen: boolean; mapOpen: boolean;
  zoteroWidth: number; explainWidth: number; mapWidth: number;
};
const DEFAULT_LAYOUT: Layout = {
  zoteroOpen: true, explainOpen: false, mapOpen: false,
  zoteroWidth: 272, explainWidth: 460, mapWidth: 336,
};

function loadLayout(): Layout {
  if (typeof window === "undefined") return DEFAULT_LAYOUT;
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    return raw ? { ...DEFAULT_LAYOUT, ...JSON.parse(raw) } : DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}


// The reader's initial state comes from localStorage (layout, tabs), which the
// server can't know — so the first paint is a plain backdrop and the real UI
// renders once we're on the client. Avoids a hydration mismatch.
const NO_SUBSCRIBE = () => () => {};
const useIsClient = () => useSyncExternalStore(NO_SUBSCRIBE, () => true, () => false);

// Nothing, as one value: a fresh [] on every render reads as a change to every
// memoised panel it is handed to
const NO_HIGHLIGHTS: Highlight[] = [];
const NO_NOTES: { key: string; html: string }[] = [];

// A passage keeps everything it marks on the page from the moment it is
// asked; only its conversation goes on changing
const samePassage = (a: AskedPassage, b: AskedPassage) =>
  a.id === b.id && a.text === b.text && a.pageNumber === b.pageNumber && a.label === b.label &&
  a.kind === b.kind && a.occurrence === b.occurrence && a.position === b.position && a.positions === b.positions;
const samePassages = (a: AskedPassage[], b: AskedPassage[]) => sameItems(a, b, samePassage);



export default function Home() {
  const {
    session,
    restoring,
    hydrated,
    paperId,
    flushSave,
    clearPaper,
    forgetPaper,
    setProviderSession,
    setPdf,
    setModel,
    setEffort,
    setMindmap,
    addHighlight,
    removeHighlight,
    recolorHighlight,
    setHighlightNote,
    setHighlightZoteroKey,
    dropMirroredHighlights,
    addAnnotation,
    removeAnnotation,
    setAnnotationSessionId,
    appendMessage,
    updateLastAssistantMessage,
    markTurn,
    setTakeaways,
    editTakeaways,
    readPaper,
    replaceMessageFrom,
    removeMessages,
    saveSession,
    loadSession,
  } = useSession();

  const isClient = useIsClient();
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  // Counts every ask, so the panel can tell one from a conversation that
  // merely changed — a question edited and sent again unchanged is still an ask
  const [askSeq, setAskSeq] = useState(0);
  // Saved layout, read once — useState's initializer keeps it stable
  const [layout0] = useState(loadLayout);
  const [sidebarOpen, setSidebarOpen] = useState(layout0.mapOpen);
  const [streamingIds, setStreamingIds] = useState<Set<string>>(new Set());
  // What a model reading with tools is doing before its answer starts —
  // "Reading pages 3–4" — by conversation; shown in place of "Thinking…"
  const [activities, setActivities] = useState<Record<string, string>>({});
  // In-flight answers, so each can be stopped independently. Each remembers
  // its paper: switching papers leaves it running, closing that paper's tab
  // stops it.
  const abortControllers = useRef<Map<string, { controller: AbortController; paper: string | null }>>(new Map());

  const [zoteroOpen, setZoteroOpen] = useState(layout0.zoteroOpen);
  const [explainOpen, setExplainOpen] = useState(layout0.explainOpen);
  const [zoteroWidth, dragZotero, startZotero, endZotero] = usePanelWidth(layout0.zoteroWidth, 170, 520, 1, zoteroOpen, setZoteroOpen);
  const [explainWidth, dragExplain, startExplain, endExplain] = usePanelWidth(layout0.explainWidth, 300, 900, -1, explainOpen, setExplainOpen);
  const [mindmapWidth, dragMindmap, startMindmap, endMindmap] = usePanelWidth(layout0.mapWidth, 240, 620, -1, sidebarOpen, setSidebarOpen);

  // Remember the layout so a refresh comes back exactly as it was
  useEffect(() => {
    try {
      localStorage.setItem(
        LAYOUT_KEY,
        JSON.stringify({ zoteroOpen, explainOpen, mapOpen: sidebarOpen, zoteroWidth, explainWidth, mapWidth: mindmapWidth })
      );
    } catch {}
  }, [zoteroOpen, explainOpen, sidebarOpen, zoteroWidth, explainWidth, mindmapWidth]);
  const [mindmapLoading, setMindmapLoading] = useState(false);
  const [mindmapError, setMindmapError] = useState<string | null>(null);
  // While an answer or the paper map is arriving, the page is not reloaded
  // to show what another device changed (lib/ui-sync): that waits for it
  const arriving = streamingIds.size > 0 || mindmapLoading;
  useEffect(() => (arriving ? holdReload() : undefined), [arriving]);
  const [pendingZoteroSave, setPendingZoteroSave] = useState<{
    name: string;
    dataUrl: string;
    docType?: "pdf" | "html";
    sourceUrl?: string;
  } | null>(null);
  const [urlModalOpen, setUrlModalOpen] = useState(false);
  const [libraryRefresh, setLibraryRefresh] = useState(0);
  const bumpLibraryRefresh = useCallback(() => setLibraryRefresh((v) => v + 1), []);
  // A custom API saved by an older version, in this browser, moves to the
  // server's endpoint list once
  useEffect(() => migrateLegacyCustomApi(() => void loadModelCatalog()), []);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  // Opened by itself once: a machine with no library and no agent has a
  // reader that answers nothing, and the badge alone would not say why
  const [setupFirstRun, setSetupFirstRun] = useState(false);
  // nonce, so clicking the same collection chip twice scrolls to it again
  const [revealCollection, setRevealCollection] = useState<{ key: string; nonce: number } | null>(null);
  // A quiet badge, not a blocking dialog: the reader still opens local PDFs
  // with nothing configured, so setup problems are worth showing but never
  // worth interrupting for.
  const [setupNeedsAttention, setSetupNeedsAttention] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/setup", { cache: "no-store" });
        if (!res.ok) return;
        const report = await res.json();
        // Worth a badge only for things that silently degrade the reader:
        // no library, no provider, or a key that can't actually write.
        const wrong =
          !report.zoteroLocal?.reachable ||
          !report.anyProvider ||
          (report.zoteroKey?.configured && !report.zoteroKey?.canWrite);
        if (cancelled) return;
        setSetupNeedsAttention(Boolean(wrong));
        // The assistant steps in on its own only while nothing is connected,
        // and only until it has been seen once — after that it is the badge
        const essentialMissing = !report.zoteroLocal?.reachable || !report.anyProvider;
        let seen = false;
        try { seen = localStorage.getItem(SETUP_SEEN_KEY) === "1"; } catch {}
        if (essentialMissing && !seen) { setSetupFirstRun(true); setSetupOpen(true); }
      } catch {
        // the badge is a nicety — a failed probe should never surface an error
      }
    })();
    return () => { cancelled = true; };
  }, []);
  const { skills, activeSkillIds, toggleSkill, loading: skillsLoading } = useAgentSkills();

  // ── Open materials (tabs) ─────────────────────────────────────────
  // Tab metadata persists across restarts; document bytes are cached in
  // memory for instant switching and refetched on demand when missing.
  const [tabs, setTabs] = useState<MaterialTab[]>(loadOpenTabs);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  // Document bytes live in lib/document-cache (module scope), not in a ref:
  // a surface switch unmounts the Reader and a ref would take the cache with
  // it, making every crossing refetch the whole PDF from Zotero.

  useEffect(() => {
    saveOpenTabs(tabs);
  }, [tabs]);

  // The Workspace edits the same list. Re-read it when it changes there, so
  // a paper opened on that surface is already a tab when you come back.
  useEffect(
    () =>
      subscribeOpenTabs(() => {
        const stored = loadOpenTabs();
        setTabs((prev) => (JSON.stringify(prev) === JSON.stringify(stored) ? prev : stored));
      }),
    []
  );

  // Opening a material (library click, file, URL, tab switch) registers a tab
  // and pops the map sidebar. The launch restore doesn't go through here, so
  // a refresh reopens the last paper without disturbing the saved layout.
  const openMaterial = useCallback(
    (name: string, dataUrl: string, docType: DocType = "pdf", zoteroKey?: string, attachmentKey?: string, sourceUrl?: string) => {
      setPdf(name, dataUrl, docType, zoteroKey, attachmentKey, sourceUrl);
      setSidebarOpen(true);
      const id = sessionIdFor(name, zoteroKey);
      cacheDocument(id, dataUrl);
      const entry: MaterialTab = { id, name, docType, zoteroKey, attachmentKey, sourceUrl };
      setTabs((prev) => upsertOpenTab(prev, entry));
    },
    [setPdf]
  );

  // The paper restored at launch never went through openMaterial, so nothing
  // registered a tab for it. It used to be synthesised here for display only,
  // which meant it existed just while it was the *active* paper — opening a
  // URL or another paper made it disappear instead of joining it. Register it
  // for real, so it behaves like every other tab.
  const restoredTabRef = useRef<string | null>(null);
  useEffect(() => {
    if (restoring || !paperId || !session.pdfName || restoredTabRef.current === paperId) return;
    restoredTabRef.current = paperId;
    const entry: MaterialTab = {
      id: paperId,
      name: session.pdfName,
      docType: session.docType || "pdf",
      zoteroKey: session.zoteroKey,
      attachmentKey: session.zoteroAttachmentKey,
      sourceUrl: session.sourceUrl,
    };
    // A tick later: registering during the effect itself cascades a render
    const timer = setTimeout(() => setTabs((prev) => upsertOpenTab(prev, entry)), 0);
    return () => clearTimeout(timer);
  }, [restoring, paperId, session.pdfName, session.docType, session.zoteroKey, session.zoteroAttachmentKey, session.sourceUrl]);

  const visibleTabs = tabs;

  const openTab = useCallback(
    async (id: string) => {
      const tab = visibleTabs.find((t) => t.id === id);
      if (!tab || id === paperId) return;
      setSwitchingTo(id);
      try {
        await flushSave(); // don't lose the current paper's latest turns
        let data = getCachedDocument(id);

        if (!data) {
          // Not in memory (e.g. after a restart): reload from Zotero, or from
          // the saved session for materials that don't live in Zotero
          if (tab.zoteroKey) {
            const loaded = await fetchZoteroDocument(tab.zoteroKey);
            // Refresh the attachment key so highlights can sync after a restart
            tab.attachmentKey = loaded.attachmentKey || tab.attachmentKey;
            data = loaded.data;
          } else {
            const res = await fetch(`/api/sessions?id=${encodeURIComponent(id)}`);
            if (!res.ok) throw new Error("session fetch failed");
            const { state } = await res.json();
            data = state?.pdfDataUrl;
          }
          if (!data) throw new Error("no document data");
          cacheDocument(id, data);
        }

        openMaterial(tab.name, data, tab.docType, tab.zoteroKey, tab.attachmentKey, tab.sourceUrl);
      } catch {
        // Couldn't reload it — drop the tab rather than leaving a dead one
        setTabs((prev) => prev.filter((t) => t.id !== id));
      } finally {
        setSwitchingTo(null);
      }
    },
    [visibleTabs, paperId, flushSave, openMaterial]
  );

  // Re-read the open material from Zotero, bypassing the in-memory copy, so
  // edits made in Zotero (a replaced file, new annotations) show up here. The
  // conversation and map are restored from the saved session as on any reopen.
  const [reloading, setReloading] = useState(false);
  const reloadCurrentMaterial = useCallback(async () => {
    const tab = visibleTabs.find((t) => t.id === paperId);
    if (!tab?.zoteroKey || reloading) return;
    setReloading(true);
    try {
      await flushSave();
      const loaded = await fetchZoteroDocument(tab.zoteroKey, { fresh: true });
      cacheDocument(tab.id, loaded.data);
      openMaterial(tab.name, loaded.data, tab.docType, tab.zoteroKey, loaded.attachmentKey || tab.attachmentKey, tab.sourceUrl);
    } catch {
      // couldn't reach Zotero — keep showing what's already loaded
    } finally {
      setReloading(false);
    }
  }, [visibleTabs, paperId, reloading, flushSave, openMaterial]);

  const closeTab = useCallback(
    (id: string) => {
      forgetDocument(id);
      // Answers still streaming for this paper have nowhere to go now
      for (const [, entry] of abortControllers.current) {
        if (entry.paper === id) entry.controller.abort();
      }
      forgetPaper(id);
      const remaining = visibleTabs.filter((t) => t.id !== id);
      setTabs((prev) => prev.filter((t) => t.id !== id));
      if (id === paperId) {
        const idx = visibleTabs.findIndex((t) => t.id === id);
        const neighbour = remaining[idx] || remaining[idx - 1] || remaining[0];
        if (neighbour) openTab(neighbour.id);
        else clearPaper();
      }
    },
    [visibleTabs, paperId, openTab, clearPaper, forgetPaper]
  );
  type ZoteroAnnotation = { key: string; text: string; comment: string; page?: number; position?: PdfRects; type: string; color?: string };
  const [zoteroNotesState, setZoteroNotesState] = useState<{
    forKey: string;
    notes: { key: string; html: string }[];
    annotations: ZoteroAnnotation[];
  } | null>(null);

  // Highlights as of the last render, readable from callbacks that must not
  // re-run every time one changes
  const highlightsRef = useRef(session.highlights);
  useEffect(() => {
    highlightsRef.current = session.highlights;
  }, [session.highlights]);

  // Reconcile the local mirrors against what Zotero just reported. Annotations
  // Zotero returned no longer need a mirror; ones it didn't are checked
  // individually, because "missing" means either "deleted in Zotero" (drop the
  // highlight) or "written seconds ago, not synced down yet" (keep it).
  const reconcileMirroredHighlights = useCallback(
    async (presentKeys: string[]) => {
      const present = new Set(presentKeys);
      dropMirroredHighlights(presentKeys);
      const unresolved = (highlightsRef.current || [])
        .map((h) => h.zoteroKey)
        .filter((k): k is string => !!k && !present.has(k));
      if (unresolved.length === 0) return;
      try {
        const res = await fetch(`/api/zotero/annotations?keys=${unresolved.join(",")}`);
        if (!res.ok) return;
        const { missing } = await res.json();
        if (missing?.length) dropMirroredHighlights(missing);
      } catch {
        // couldn't check — leave the highlights alone
      }
    },
    [dropMirroredHighlights]
  );

  // Load Zotero child notes + PDF annotations for the open paper; display
  // derives from the key match so stale data never shows for a different paper.
  // Only a successful read reconciles — an unreachable Zotero must never be
  // mistaken for "the user deleted these annotations".
  const loadZoteroNotes = useCallback(
    (key: string, isStale: () => boolean) => {
      fetch(`/api/zotero/notes?key=${encodeURIComponent(key)}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error("zotero unreachable"))))
        .then((d) => {
          if (isStale()) return;
          const annotations: ZoteroAnnotation[] = d.annotations || [];
          setZoteroNotesState({ forKey: key, notes: d.notes || [], annotations });
          reconcileMirroredHighlights(annotations.map((a) => a.key));
        })
        .catch(() => {
          // Keep whatever was already loaded for this paper — a transient
          // failure shouldn't blank out the notes panel
          if (!isStale()) {
            setZoteroNotesState((prev) => (prev?.forKey === key ? prev : { forKey: key, notes: [], annotations: [] }));
          }
        });
    },
    [reconcileMirroredHighlights]
  );

  useEffect(() => {
    const key = session.zoteroKey;
    if (!key) return;
    let stale = false;
    const isStale = () => stale;
    loadZoteroNotes(key, isStale);
    // Coming back from Zotero is the moment annotations are most likely to have
    // changed, so re-read them when the window regains focus
    const onFocus = () => { if (!document.hidden) loadZoteroNotes(key, isStale); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      stale = true;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [session.zoteroKey, loadZoteroNotes]);

  const zoteroLive = session.zoteroKey && zoteroNotesState?.forKey === session.zoteroKey ? zoteroNotesState : null;
  const zoteroNotes = zoteroLive?.notes ?? NO_NOTES;
  const zoteroAnnotations = useMemo(() => zoteroLive?.annotations ?? [], [zoteroLive]);

  // Annotations this session already wrote to Zotero are dropped from the
  // Zotero side: the local copy is the same highlight, and it carries the
  // colour and note even before Zotero has synced the annotation back down.
  const visibleZoteroAnnotations = useMemo(() => {
    const mirrored = new Set((session.highlights || []).map((h) => h.zoteroKey).filter(Boolean));
    return zoteroAnnotations.filter((a) => !mirrored.has(a.key));
  }, [zoteroAnnotations, session.highlights]);

  // Zotero's own PDF highlights painted alongside the user's.
  //
  // Highlights made before positions were recorded locally can still be healed
  // when they were synced: Zotero has held the exact rects all along, so a
  // record with a zoteroKey and no position adopts the annotation's geometry.
  // Older ones that never reached Zotero stay on the text-match fallback.
  const allHighlights = useMemo(
    () => [
      ...(session.highlights || []).map((h) => {
        if (h.position || !h.zoteroKey) return h;
        const remote = zoteroAnnotations.find((a) => a.key === h.zoteroKey);
        return remote?.position ? { ...h, position: remote.position } : h;
      }),
      ...visibleZoteroAnnotations
        .filter((a) => a.text.trim())
        .map((a) => ({
          id: `zotero-${a.key}`,
          text: a.text,
          pageNumber: a.page,
          // Zotero's own rects — painted directly, never re-derived from text
          position: a.position,
          note: a.comment || undefined,
          source: "zotero" as const,
          color: a.color,
          createdAt: 0,
        })),
    ],
    [session.highlights, visibleZoteroAnnotations, zoteroAnnotations]
  );
  // Passages with a conversation attached, marked in the page itself. Figure
  // captures have no text to mark, and a card whose selection has been cleared
  // has nothing to point at.
  // Passages the model cited and the reader followed. Marked in their own
  // colour, and not persisted: this is a trail through a reading session, not
  // an annotation on the paper.
  const [citedPassages, setCitedPassages] = useState<AskedPassage[]>([]);

  const askedNow = useMemo<AskedPassage[]>(
    () =>
      session.annotations
        .filter((a) => a.type === "text" && a.selectedText?.trim())
        .map((a): AskedPassage => ({
          id: a.id,
          text: a.selectedText!,
          pageNumber: a.pageNumber,
          label: a.label,
          kind: "asked",
          occurrence: a.occurrence,
          position: a.position,
          positions: a.positions,
        }))
        .concat(citedPassages),
    [session.annotations, citedPassages]
  );
  // An answer streaming in rebuilds its conversation on every word, and with
  // it this list — while the passages themselves stay as they were. Handed
  // over as the same list until one does change, or the viewer repaints every
  // mark on every rendered page for every word of the answer.
  const askedPassages = useStableValue(askedNow, samePassages);

  const annotationRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const pdfViewerRef = useRef<PdfViewerHandle>(null);
  // Where I have read up to when nothing else says: the page in view
  const readingPage = useCallback(() => pdfViewerRef.current?.getCurrentPage?.() ?? undefined, []);

  // Clicking a highlight in the paper reveals its entry in the Notes panel.
  // The counter distinguishes repeat clicks on the same highlight.
  const [focusNote, setFocusNote] = useState<{ id: string; n: number } | null>(null);
  // A concept to bring into view in the notebook, as focusNote does a note
  const [focusConcept, setFocusConcept] = useState<{ id: string; n: number } | null>(null);
  // The conversation the reader is in, as the Ask panel reports it: its
  // concept is lit in the notebook
  const [focusedAnnotationId, setFocusedAnnotationId] = useState<string | null>(null);
  const revealNote = useCallback((id: string) => {
    setSidebarOpen(true);
    setFocusNote((prev) => ({ id, n: (prev?.n ?? 0) + 1 }));
  }, []);

  // Land on the highlight itself. Text search is only the fallback: it starts
  // at the top of the page and, for CJK, often doesn't match the passage at all.
  const panelScroll = useRef<PanelScroll>(null);

  const jumpToHighlight = useCallback(async (id: string, page: number | undefined, text: string) => {
    const landed = await pdfViewerRef.current?.scrollToHighlight?.(id, page);
    if (!landed && page) pdfViewerRef.current?.highlightText(page, text);
  }, []);

  // Clicking a marked passage in the paper opens its conversation — the mirror
  // of the panel's "view in PDF"
  const openConversation = useCallback((id: string) => {
    // A cited passage is marked under the id of the answer that cited it,
    // prefixed so it cannot collide with a conversation's own passage
    const annotationId = id.startsWith("cited:") ? id.split(":")[1] : id;
    if (!annotationId || annotationId === "?") return;
    setExplainOpen(true);
    setActiveAnnotationId(annotationId);
    // Already the active conversation, or already in focus: still go to its
    // beginning — that is what clicking the passage means
    panelScroll.current?.reveal(annotationId);
  }, []);

  // What the panel deletes is deleted from the paper's thread too, so nothing
  // sent to a model later carries it. The model is told nothing. A question
  // from before turns were numbered can only leave the panel.
  // A whole card goes by its id, which also takes a question of it not yet
  // numbered.
  const deleteFromThread = useCallback((what: { turns?: (number | undefined)[]; conversation?: string }) => {
    const turns = (what.turns ?? []).filter((t): t is number => !!t);
    if (!paperId || (!turns.length && !what.conversation)) return;
    fetch("/api/ask/withdraw", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paper_id: paperId, turns, annotation_id: what.conversation }),
    }).catch(() => {});
  }, [paperId]);

  const handleDelete = useCallback((id: string) => {
    // An answer still arriving is stopped: it has nowhere to go
    abortControllers.current.get(id)?.controller.abort();
    removeAnnotation(id);
    if (activeAnnotationId === id) setActiveAnnotationId(null);
    delete annotationRefs.current[id];
    deleteFromThread({ conversation: id });
  }, [removeAnnotation, activeAnnotationId, deleteFromThread]);

  const stopAsk = useCallback((annotationId: string) => {
    abortControllers.current.get(annotationId)?.controller.abort();
  }, []);

  // Summarising a conversation into its takeaways. Each answer that
  // finishes folds itself into its thread's notes, so the Concepts tab is
  // current whenever it is opened; opening it also catches up any thread that
  // was never summarised (a session from before this, an answer that failed
  // to summarise). One summary per thread at a time — an answer arriving
  // while the last is still being summarised waits its turn, and only the
  // latest waiting request runs.
  const [summarizing, setSummarizing] = useState<Set<string>>(new Set());
  const summaryRuns = useRef<Map<string, { running: Promise<void>; next?: () => Promise<void> }>>(new Map());

  const summarizeThread = useCallback(
    (annotationId: string, forPaper: string | undefined, opts: { answer?: string; force?: boolean } = {}) => {
      const run = async () => {
        // The thread as it stands now, wherever its paper is — on screen or
        // parked. The answer just streamed is passed in, since the state may
        // be a render behind the last piece of it.
        const state = readPaper(forPaper);
        const annotation = state?.annotations.find((a) => a.id === annotationId);
        if (!state || !annotation) return;
        const messages = annotation.messages.map((m) => ({ role: m.role, content: m.content }));
        if (opts.answer !== undefined && messages.length && messages[messages.length - 1].role === "assistant") {
          messages[messages.length - 1] = { role: "assistant", content: opts.answer };
        }
        if (!messages.some((m) => m.role === "assistant" && m.content.trim())) return;
        const concept = state.concepts.find((c) => c.annotationId === annotationId);
        if (!opts.force && !isStale(concept?.summarizedTurns, messages.length)) return;
        const previous = concept?.takeaways ?? [];
        const edited = !!concept?.edited && !opts.force;
        const model = state.model;
        setSummarizing((s) => new Set(s).add(annotationId));
        try {
          const res = await fetch("/api/takeaways", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              label: annotation.label,
              messages,
              // Asked for again by hand, the list is written afresh
              previous: opts.force ? [] : previous,
              model,
              // A summary, not an answer: the same model, kept quick
              effort: "low",
            }),
          });
          const data = await res.json();
          if (res.ok && Array.isArray(data.takeaways)) {
            const merged = mergeTakeaways(previous, data.takeaways, edited);
            if (merged.length > 0) setTakeaways(annotationId, merged, messages.length, forPaper);
          }
        } catch {
          // A conversation that will not summarise keeps its label; the tab
          // stays usable rather than failing as a whole
        } finally {
          setSummarizing((s) => { const next = new Set(s); next.delete(annotationId); return next; });
        }
      };
      const slot = summaryRuns.current.get(annotationId);
      if (slot) {
        // Latest request wins the next turn
        slot.next = run;
        return slot.running;
      }
      const running = (async () => {
        await run();
        // Anything asked for meanwhile, once, with the thread as it now is
        for (;;) {
          const entry = summaryRuns.current.get(annotationId);
          const next = entry?.next;
          if (!entry || !next) break;
          entry.next = undefined;
          await next();
        }
        summaryRuns.current.delete(annotationId);
      })();
      summaryRuns.current.set(annotationId, { running });
      return running;
    },
    [readPaper, setTakeaways]
  );

  // Opening the Concepts tab: catch up threads never summarised, one at a
  // time. A named thread is written afresh whatever its state. Reads the
  // conversations as they stand when it runs, so it is one function for the
  // life of the page and the map panel need not re-render for every word.
  const takeawaysSource = useRef({ annotations: session.annotations, concepts: session.concepts, streamingIds, paperId });
  useEffect(() => {
    takeawaysSource.current = { annotations: session.annotations, concepts: session.concepts, streamingIds, paperId };
  });
  const refreshTakeaways = useCallback(async (only?: string) => {
    const { annotations, concepts, streamingIds: streaming, paperId: forPaper } = takeawaysSource.current;
    if (only) {
      await summarizeThread(only, forPaper ?? undefined, { force: true });
      return;
    }
    for (const a of annotations) {
      const concept = concepts.find((c) => c.annotationId === a.id);
      if (concept?.edited || !isStale(concept?.summarizedTurns, a.messages.length)) continue;
      if (streaming.has(a.id)) continue;
      await summarizeThread(a.id, forPaper ?? undefined);
    }
  }, [summarizeThread]);
  const resummarize = useCallback((id: string) => void refreshTakeaways(id), [refreshTakeaways]);

  // Every question — selection explain, figure, general, follow-up — goes
  // through the fused per-paper conversation on /api/ask. The provider's
  // session id is captured once and resumed for all later asks.
  const streamAsk = useCallback(
    async (
      annotationId: string,
      ask: {
        kind: AskKind;
        // An edited question's turn and those after it in its conversation,
        // deleted from the thread before the new version is asked
        replaces_turns?: number[];
        selected_text?: string;
        question?: string;
        page_number?: number;
        // Where I have read up to; the model answers from there back. The
        // page in view is added to every ask, and this is never less than it.
        read_up_to?: number;
        // The page of the card a follow-up is asked in
        card_page?: number;
        // The images attached to the question, as data URLs
        images_base64?: string[];
        web_search?: boolean;
      }
    ) => {
      setExplainOpen(true);
      setStreamingIds((s) => new Set(s).add(annotationId));
      setAskSeq((n) => n + 1);
      // The paper this answer belongs to. The reader may move to another
      // paper while it streams; every piece still lands in this one.
      const forPaper = paperId ?? undefined;
      // One controller per conversation, so Stop cancels this answer and not
      // whatever else is streaming in another card
      abortControllers.current.get(annotationId)?.controller.abort();
      const controller = new AbortController();
      abortControllers.current.set(annotationId, { controller, paper: paperId });
      let accumulated = "";
      let failed = false;
      try {
        const provider = providerIdFor(session.model);
        const inView = readingPage();
        const res = await fetch("/api/ask", {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            paper_id: paperId,
            paper_title: session.pdfName,
            ...ask,
            // Where I am looking now, and how far I have read: a follow-up in a
            // card about page 4 asked while looking at page 2 has read to 4,
            // and is looking at 2
            current_page: inView,
            read_up_to: Math.max(ask.read_up_to ?? 0, inView ?? 0) || undefined,
            annotation_id: annotationId,
            model: session.model,
            effort: session.effort,
            session_id: session.providerSessions?.[provider],
            skills: activeSkillIds,
          }),
        });

        if (!res.ok || !res.body) {
          failed = true;
          updateLastAssistantMessage(annotationId, "Error: could not get a response from the model.", forPaper);
          return;
        }

        let sessionCaptured = false;
        // A line can arrive split across two chunks: the shared reader keeps
        // the unfinished tail, so no event is dropped at a chunk boundary
        await readLines(res.body, (line) => {
          const event = parseAgentEvent(line);
          if (!event) return;
          // Capture the provider session id — the fused paper conversation
          if (event.type === "turn" && typeof event.turn === "number") {
            // What the model will cite this ask as, if it points back at it
            markTurn(annotationId, event.turn, forPaper);
          } else if (!sessionCaptured && event.type === "system" && event.session_id) {
            setProviderSession(provider, event.session_id, forPaper);
            sessionCaptured = true;
          } else if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
            accumulated += event.delta.text ?? "";
            updateLastAssistantMessage(annotationId, accumulated, forPaper);
          } else if (event.type === "assistant" && Array.isArray(event.message?.content)) {
            for (const block of event.message.content) {
              if (block.type === "text") accumulated += block.text ?? "";
            }
            updateLastAssistantMessage(annotationId, accumulated, forPaper);
          } else if (event.type === "result" && event.result && !accumulated) {
            accumulated = typeof event.result === "string" ? event.result : "";
            updateLastAssistantMessage(annotationId, accumulated, forPaper);
          } else if (event.type === "tool" && event.detail) {
            const detail = event.detail;
            setActivities((a) => ({ ...a, [annotationId]: detail }));
          }
        });
      } catch (err) {
        // Stopping is a choice, not a failure — keep whatever arrived
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          failed = true;
          console.error(err);
          updateLastAssistantMessage(annotationId, "Error: failed to connect to the model.", forPaper);
        }
      } finally {
        // Only this ask's own controller: an edit stops the old stream and
        // starts the new one at once, and the old one's ending must not mark
        // the new one as finished
        if (abortControllers.current.get(annotationId)?.controller === controller) {
          abortControllers.current.delete(annotationId);
          setStreamingIds((s) => { const next = new Set(s); next.delete(annotationId); return next; });
          setActivities((a) => {
            if (!(annotationId in a)) return a;
            const next = { ...a };
            delete next[annotationId];
            return next;
          });
          // The thread's concept follows its answers: every one that
          // arrived — stopped short or not — is folded into the notes now
          if (!failed && accumulated.trim()) void summarizeThread(annotationId, forPaper, { answer: accumulated });
        }
      }
    },
    [session.model, session.effort, session.pdfName, session.providerSessions, paperId, activeSkillIds, updateLastAssistantMessage, setProviderSession, markTurn, summarizeThread, readingPage]
  );

  // Following a citation the model wrote.
  //
  // The link text has to be copied off the page for the passage to be found.
  // When it is not — the model paraphrased, or labelled the link instead of
  // quoting into it — the page number alone would land the reader somewhere
  // near and light nothing up, which reads as the feature being broken. So the
  // whole document is searched before giving up, and giving up says so.
  const [citeMiss, setCiteMiss] = useState<string | null>(null);

  const followCitation = useCallback(
    async (page: number, quote: string, fromAnnotationId?: string) => {
      setCiteMiss(null);
      const viewer = pdfViewerRef.current;
      if (!viewer) return;

      let located = await viewer.highlightText(page, quote);
      if (!located) {
        // The page number may simply be wrong; the words are what matter
        const found = await viewer.locateText?.(quote);
        if (found && found !== page) located = await viewer.highlightText(found, quote);
      }

      if (!located) {
        setCiteMiss("Those exact words aren't in the paper — the model paraphrased its citation.");
        setTimeout(() => setCiteMiss(null), 6000);
        return;
      }

      // Marked only once it has actually been found, so the trail on the page
      // never contains a passage nobody was shown
      setCitedPassages((prev) => {
        const existing = prev.find((p) => p.text === quote && p.pageNumber === located.pageNumber);
        // Upgrade a citation made before exact geometry was available instead
        // of keeping its old text-layer-derived position for the session.
        if (existing) {
          return prev.map((passage) => passage.id === existing.id
            ? { ...passage, occurrence: located.occurrence, position: located.position }
            : passage);
        }
        const label = session.annotations.find((a) => a.id === fromAnnotationId)?.label;
        return [
          ...prev,
          {
            id: `cited:${fromAnnotationId ?? "?"}:${prev.length}`,
            text: quote,
            pageNumber: located.pageNumber,
            label,
            kind: "cited" as const,
            occurrence: located.occurrence,
            position: located.position,
          },
        ];
      });
    },
    [session.annotations]
  );

  const handleViewInPdf = useCallback(
    (annotationId: string) => {
      const annotation = session.annotations.find((a) => a.id === annotationId);
      if (!annotation?.selectedText || !annotation.pageNumber) return;
      pdfViewerRef.current?.highlightText(annotation.pageNumber, annotation.selectedText);
    },
    [session.annotations]
  );

  // "Explain" reads the passage in the paper; "Define" asks what the term is
  // on its own, with the paper left out — for the reader stuck on a word
  // rather than on the argument.
  // A selection made across pages arrives as one share per page. The
  // conversation is one — the passage is one — and every page's share is kept
  // so each can be marked; `pageNumber` and `position` are the first share's.
  const handleTextSelected = useCallback(
    (text: string, pageNumber?: number, occurrence = 0, position?: PdfRects, intent: SelectionIntent = "explain", segments?: SelectionSegment[]) => {
      const positions = segments && segments.length > 1 ? segments : undefined;
      const id = addAnnotation({ type: "text", selectedText: text, pageNumber, occurrence, position, positions, messages: [{ role: "assistant", content: "" }] });
      setActiveAnnotationId(id);
      streamAsk(id, { kind: intent, selected_text: text, page_number: pageNumber, read_up_to: pageNumber });
    },
    [addAnnotation, streamAsk]
  );

  // A passage of the paper, held for the next question asked in the panel —
  // a follow-up in any conversation, or a fresh general question
  const handleQuoteSelection = useCallback((text: string, pageNumber?: number) => {
    panelScroll.current?.quote(text, pageNumber);
    setExplainOpen(true);
  }, []);

  const handleAskAboutSelection = useCallback(
    (text: string, question: string, pageNumber?: number, occurrence = 0, position?: PdfRects, segments?: SelectionSegment[]) => {
      const positions = segments && segments.length > 1 ? segments : undefined;
      const id = addAnnotation({
        type: "text",
        selectedText: text,
        pageNumber,
        occurrence,
        position,
        positions,
        messages: [{ role: "user", content: question }, { role: "assistant", content: "" }],
      });
      setActiveAnnotationId(id);
      streamAsk(id, { kind: "question", selected_text: text, question, page_number: pageNumber, read_up_to: pageNumber });
    },
    [addAnnotation, streamAsk]
  );

  // "Ask anything" composer: paper text as context, optional image and a
  // referenced paper from the Zotero library
  const handleAskGeneral = useCallback(
    async (question: string, images?: string[], reference?: { key: string; title: string }, webSearch?: boolean) => {
      const displayContent = reference ? `${question}\n\n(referencing: ${reference.title})` : question;
      const id = addAnnotation({
        type: images?.length ? "image" : "text",
        // The card shows the first; the question carries them all
        imageDataUrl: images?.[0],
        messages: [
          { role: "user", content: displayContent, ...imageFields(images) },
          { role: "assistant", content: "" },
        ],
      });
      setActiveAnnotationId(id);

      // A referenced library paper travels inside the question text — the
      // paper itself is already in the fused session's context
      let fusedQuestion = question;
      if (reference) {
        const extracted = await extractZoteroItemText(reference.key);
        if ("text" in extracted) {
          fusedQuestion = `${question}\n\nI am also referencing another paper from my library, "${reference.title}". Its extracted text (possibly truncated):\n\n${extracted.text}`;
        }
      }

      streamAsk(id, {
        kind: images?.length ? "figure" : "question",
        question: fusedQuestion,
        images_base64: images,
        web_search: webSearch,
        read_up_to: readingPage(),
      });
    },
    [addAnnotation, streamAsk, readingPage]
  );

  // Zero-copy annotations: for Zotero papers, highlights are written into
  // Zotero as real annotation items. The write happens *after* the local
  // highlight is painted — Zotero round-trips through zotero.org and its sync,
  // which is far too slow to make the user wait for ink on the page.
  const [zoteroSyncError, setZoteroSyncError] = useState<string | null>(null);
  // Highlights undone before their Zotero write came back; the annotation is
  // deleted again as soon as we learn its key, so nothing is left stranded.
  const abandonedHighlights = useRef<Set<string>>(new Set());

  // Every edit to an existing highlight — colour, note — goes through here to
  // the one annotation in Zotero
  const patchZoteroAnnotation = useCallback((key: string, patch: { color?: string; comment?: string }) => {
    fetch("/api/zotero/annotations", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, ...patch }),
    }).catch(() => {});
  }, []);

  const syncHighlightToZotero = useCallback(
    async (
      id: string,
      text: string,
      note: string | undefined,
      position: { pageIndex: number; rects: number[][] },
      color: string
    ) => {
      const attachmentKey = session.zoteroAttachmentKey;
      if (!attachmentKey) return; // not a Zotero paper — session-local only
      try {
        const data = await createZoteroHighlight(
          attachmentKey,
          { text, pageIndex: position.pageIndex, rects: position.rects },
          { comment: note, color }
        );
        if (abandonedHighlights.current.delete(id)) {
          fetch(`/api/zotero/annotations?key=${encodeURIComponent(data.key)}`, { method: "DELETE" }).catch(() => {});
          return;
        }
        setHighlightZoteroKey(id, data.key);
        // Edits made while this write was in flight had no key to target yet.
        // Replay them now so the Zotero copy never lags behind what's on screen.
        const current = (highlightsRef.current || []).find((h) => h.id === id);
        const drift: { color?: string; comment?: string } = {};
        if (current && current.color !== color) drift.color = current.color;
        if (current && (current.note || "") !== (note || "")) drift.comment = current.note || "";
        if (Object.keys(drift).length > 0) patchZoteroAnnotation(data.key, drift);
      } catch (error) {
        setZoteroSyncError(
          error instanceof Error ? error.message : "Could not reach Zotero — the highlight is saved locally only."
        );
      }
    },
    [session.zoteroAttachmentKey, setHighlightZoteroKey, patchZoteroAnnotation]
  );

  // Most-recent-first stack of highlights made on the open paper, for ⌘Z undo.
  // Reset per paper so an undo can never reach back into a different one.
  const highlightUndo = useRef<string[]>([]);
  useEffect(() => {
    highlightUndo.current = [];
  }, [paperId]);

  // A highlight lives on one page — Zotero's annotations do — so a selection
  // made across pages becomes one highlight per page, each with its own words
  // and geometry. A note goes on the first; the rest carry the colour only.
  const highlightShares = useCallback(
    (text: string, note: string | undefined, pageNumber: number | undefined, position: PdfRects | undefined, color: string, occurrence: number, segments?: SelectionSegment[]) => {
      const shares = segments && segments.length > 1
        ? segments.map((s, index) => ({ text: s.text, note: index === 0 ? note : undefined, pageNumber: s.pageIndex + 1, position: { pageIndex: s.pageIndex, rects: s.rects }, occurrence: 0 }))
        : [{ text, note, pageNumber, position, occurrence }];
      for (const share of shares) {
        const id = addHighlight({ text: share.text, note: share.note, pageNumber: share.pageNumber, color, occurrence: share.occurrence, position: share.position });
        highlightUndo.current.push(id);
        if (share.position) syncHighlightToZotero(id, share.text, share.note, share.position, color);
      }
    },
    [addHighlight, syncHighlightToZotero]
  );

  const handleHighlight = useCallback(
    (text: string, pageNumber?: number, position?: PdfRects, color = DEFAULT_HIGHLIGHT_COLOR, occurrence = 0, segments?: SelectionSegment[]) =>
      highlightShares(text, undefined, pageNumber, position, color, occurrence, segments),
    [highlightShares]
  );

  const handleNote = useCallback(
    (text: string, note: string, pageNumber?: number, position?: PdfRects, color = DEFAULT_HIGHLIGHT_COLOR, occurrence = 0, segments?: SelectionSegment[]) =>
      highlightShares(text, note, pageNumber, position, color, occurrence, segments),
    [highlightShares]
  );

  // Edit a question already asked and send it again, dropping the answer it
  // got and anything after it — the chat-box gesture. What was dropped from
  // the panel is deleted from the thread too, before the new version is
  // asked, and the model is told nothing of the edit: what it is sent from
  // here on never holds the old wording. (A CLI provider resumed by session
  // id may still remember it; it is not pointed at it.)
  const handleEditMessage = useCallback(
    (annotationId: string, index: number, text: string) => {
      const annotation = session.annotations.find((a) => a.id === annotationId);
      const previous = annotation?.messages[index];
      if (!annotation || previous?.role !== "user" || !text.trim()) return;

      stopAsk(annotationId);
      const images = messageImages(previous);
      replaceMessageFrom(annotationId, index, { role: "user", content: text, ...imageFields(images) });
      setActiveAnnotationId(annotationId);

      // Re-editing the opening question keeps it grounded in its passage; later
      // turns are follow-ups, the passage having been established already
      const opening = index === 0 && !!annotation.selectedText;
      streamAsk(annotationId, {
        kind: opening ? "question" : "followup",
        question: text,
        selected_text: opening ? annotation.selectedText : undefined,
        page_number: opening ? annotation.pageNumber : undefined,
        images_base64: images,
        read_up_to: annotation.pageNumber ?? readingPage(),
        card_page: annotation.pageNumber,
        replaces_turns: annotation.messages.slice(index).map((m) => m.turn).filter((t): t is number => !!t),
      });
    },
    [session.annotations, replaceMessageFrom, stopAsk, streamAsk, readingPage]
  );

  // Delete a follow-up and its answer, from the panel and the thread
  const handleDeletePair = useCallback(
    (annotationId: string, start: number, end: number) => {
      const turn = session.annotations.find((a) => a.id === annotationId)?.messages[start]?.turn;
      removeMessages(annotationId, start, end);
      deleteFromThread({ turns: [turn] });
    },
    [session.annotations, removeMessages, deleteFromThread]
  );

  const handleRemoveZoteroAnnotation = useCallback(
    (key: string) => {
      const forKey = session.zoteroKey;
      setZoteroNotesState((prev) =>
        prev && prev.forKey === forKey
          ? { ...prev, annotations: prev.annotations.filter((a) => a.key !== key) }
          : prev
      );
      fetch(`/api/zotero/annotations?key=${encodeURIComponent(key)}`, { method: "DELETE" }).catch(() => {});
    },
    [session.zoteroKey]
  );

  // One entry point for both stores: highlights loaded from Zotero carry a
  // "zotero-<key>" id, ones made here a plain uuid plus (once the write lands)
  // the key of the annotation they were mirrored into.
  const handleRemoveHighlight = useCallback(
    (id: string) => {
      highlightUndo.current = highlightUndo.current.filter((h) => h !== id);
      if (id.startsWith("zotero-")) {
        handleRemoveZoteroAnnotation(id.slice(7));
        return;
      }
      const local = (session.highlights || []).find((h) => h.id === id);
      removeHighlight(id);
      if (local?.zoteroKey) handleRemoveZoteroAnnotation(local.zoteroKey);
      // Written to Zotero but the key hasn't come back yet — clean it up then
      else abandonedHighlights.current.add(id);
    },
    [handleRemoveZoteroAnnotation, removeHighlight, session.highlights]
  );

  const handleRecolorHighlight = useCallback(
    (id: string, color: string) => {
      if (id.startsWith("zotero-")) {
        const key = id.slice(7);
        const forKey = session.zoteroKey;
        setZoteroNotesState((prev) =>
          prev && prev.forKey === forKey
            ? { ...prev, annotations: prev.annotations.map((a) => (a.key === key ? { ...a, color } : a)) }
            : prev
        );
        patchZoteroAnnotation(key, { color });
      } else {
        recolorHighlight(id, color);
        const local = (session.highlights || []).find((h) => h.id === id);
        if (local?.zoteroKey) patchZoteroAnnotation(local.zoteroKey, { color });
      }
    },
    [session.zoteroKey, session.highlights, recolorHighlight, patchZoteroAnnotation]
  );

  // Editing a note goes to the same single copy the highlight lives in
  const handleEditNote = useCallback(
    (id: string, note: string) => {
      if (id.startsWith("zotero-")) {
        const key = id.slice(7);
        const forKey = session.zoteroKey;
        setZoteroNotesState((prev) =>
          prev && prev.forKey === forKey
            ? { ...prev, annotations: prev.annotations.map((a) => (a.key === key ? { ...a, comment: note } : a)) }
            : prev
        );
        patchZoteroAnnotation(key, { comment: note });
      } else {
        setHighlightNote(id, note);
        const local = (session.highlights || []).find((h) => h.id === id);
        if (local?.zoteroKey) patchZoteroAnnotation(local.zoteroKey, { comment: note });
      }
    },
    [session.zoteroKey, session.highlights, setHighlightNote, patchZoteroAnnotation]
  );

  // ⌘Z / Ctrl+Z removes the highlight you just made
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.key === "z" && (e.metaKey || e.ctrlKey)) || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return; // let text fields undo
      const last = highlightUndo.current.pop();
      if (!last) return;
      e.preventDefault();
      handleRemoveHighlight(last);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleRemoveHighlight]);

  const pdfNameRef = useRef(session.pdfName);
  useEffect(() => {
    pdfNameRef.current = session.pdfName;
  }, [session.pdfName]);

  const handleGenerateMindmap = useCallback(async () => {
    const forPaper = pdfNameRef.current;
    setMindmapLoading(true);
    setMindmapError(null);
    try {
      const paperText = await pdfViewerRef.current?.getDocumentText();
      if (!paperText?.trim()) {
        if (pdfNameRef.current === forPaper) {
          setMindmapError("Could not extract text from this PDF (it may be a scanned document).");
        }
        return;
      }
      const res = await fetch("/api/mindmap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paper_text: paperText,
          paper_id: paperId,
          model: session.model,
          effort: session.effort,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to generate the paper map");
      // Pinned to the originating paper — discarded if the user switched away
      setMindmap(data.mindmap, forPaper);
    } catch (err) {
      if (pdfNameRef.current === forPaper) {
        setMindmapError(err instanceof Error ? err.message : "Failed to generate the paper map");
      }
    } finally {
      setMindmapLoading(false);
    }
  }, [session.model, session.effort, paperId, setMindmap]);

  // Initialize the paper's context store once per paper: cache the extracted
  // text as paper.md (agentic models read it with file tools), then upload
  // page snapshots in the background so multimodal models can see each page
  // as laid out. Both are skipped server-side if already present.
  const paperInitDone = useRef<string | null>(null);
  useEffect(() => {
    if (restoring || !session.pdfDataUrl || !session.pdfName || !paperId) return;
    if (paperInitDone.current === paperId) return;
    const id = paperId;
    const isPdf = session.docType !== "html";
    const mindmapAtInit = session.mindmap;
    let cancelled = false;
    let tries = 0;

    // Page snapshots for multimodal models: rendered in the background, well
    // after the paper has opened, and yielding between batches — thirty page
    // renders are seconds of work that used to compete with the first read
    const idle = () => new Promise<void>((resolve) => {
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(() => resolve(), { timeout: 2000 });
      else setTimeout(resolve, 250);
    });
    const uploadPageSnapshots = async () => {
      const PAGE_LIMIT = 30;
      const CHUNK = 2;
      for (let start = 1; start <= PAGE_LIMIT && !cancelled; start += CHUNK) {
        await idle();
        if (cancelled) return;
        const nums = Array.from({ length: CHUNK }, (_, i) => start + i);
        const imgs = await pdfViewerRef.current?.renderPageImages?.(nums);
        if (!imgs?.length) break;
        await fetch("/api/paper/pages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, pages: imgs }),
        }).catch(() => {});
      }
    };

    const init = (body: Record<string, unknown>) =>
      fetch("/api/paper/init", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, title: session.pdfName, mindmap: mindmapAtInit ?? undefined, ...body }) })
        .then((r) => r.json() as Promise<{ hasText?: boolean; pagesCount?: number }>);

    // Ask first what the server already has: extracting a paper's text is
    // seconds of work, and every reopen used to do it before asking
    const attempt = async () => {
      if (cancelled) return;
      let have: { hasText?: boolean; pagesCount?: number };
      try {
        have = await init({});
      } catch {
        return; // server unreachable — context files will be written on next open
      }
      if (cancelled) return;
      if (!have.hasText) {
        const text = await pdfViewerRef.current?.getDocumentText(PAPER_TEXT_CHARS);
        if (cancelled) return;
        if (!text?.trim()) {
          if (++tries < 15) setTimeout(attempt, 900);
          return;
        }
        try {
          have = await init({ text });
        } catch {
          return;
        }
      }
      paperInitDone.current = id;
      if (!cancelled && isPdf && !have.pagesCount) {
        await new Promise((resolve) => setTimeout(resolve, 6000));
        if (!cancelled) await uploadPageSnapshots();
      }
    };
    const t = setTimeout(attempt, 900);
    return () => { cancelled = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoring, session.pdfDataUrl, session.pdfName, session.docType, paperId]);

  // Auto-generate the paper map when new material opens. Waits for the
  // background session restore to finish first — a previously generated map
  // is restored with the session and must never be regenerated.
  const autoMapAttempted = useRef<string | null>(null);
  useEffect(() => {
    if (restoring || !session.pdfDataUrl || !session.pdfName || session.mindmap) return;
    if (autoMapAttempted.current === session.pdfName) return;
    autoMapAttempted.current = session.pdfName;

    let cancelled = false;
    let tries = 0;
    const attempt = async () => {
      if (cancelled) return;
      const probe = await pdfViewerRef.current?.getDocumentText(500);
      if (cancelled) return;
      if (probe?.trim()) {
        handleGenerateMindmap();
      } else if (++tries < 15) {
        setTimeout(attempt, 800);
      }
    };
    const t = setTimeout(attempt, 800);
    return () => { cancelled = true; clearTimeout(t); };
  }, [restoring, session.pdfDataUrl, session.pdfName, session.mindmap, handleGenerateMindmap]);

  const handleRegionCaptured = useCallback(
    (result: RegionResult) => {
      const id = addAnnotation({
        type: "image",
        selectedText: "Figure region",
        imageDataUrl: result.imageDataUrl,
        messages: [{ role: "assistant", content: "" }],
      });
      setActiveAnnotationId(id);
      streamAsk(id, { kind: "figure", images_base64: [result.imageDataUrl] });
    },
    [addAnnotation, streamAsk]
  );

  const handleReExplainImage = useCallback(
    (annotationId: string) => {
      const annotation = session.annotations.find((a) => a.id === annotationId);
      if (!annotation?.imageDataUrl) return;
      // Create a fresh annotation — same as capturing a new region
      const id = addAnnotation({
        type: "image",
        selectedText: "Figure region",
        imageDataUrl: annotation.imageDataUrl,
        messages: [{ role: "assistant", content: "" }],
      });
      setActiveAnnotationId(id);
      streamAsk(id, { kind: "figure", images_base64: [annotation.imageDataUrl] });
    },
    [session.annotations, addAnnotation, streamAsk]
  );

  const handleFollowUp = useCallback(
    (annotationId: string, question: string, images?: string[]) => {
      const annotation = session.annotations.find((a) => a.id === annotationId);
      if (!annotation) return;

      appendMessage(annotationId, "user", question, images);
      appendMessage(annotationId, "assistant", "");
      setActiveAnnotationId(annotationId);

      // Follow-ups continue the fused paper conversation — the model already
      // has this card's context from earlier turns
      streamAsk(annotationId, { kind: "followup", question, images_base64: images, read_up_to: annotation.pageNumber ?? readingPage(), card_page: annotation.pageNumber });
    },
    [appendMessage, session.annotations, streamAsk, readingPage]
  );

  const handlePdfUpload = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const dataUrl = ev.target?.result as string;
        openMaterial(file.name, dataUrl);
        // Offer to file the PDF into the user's Zotero library
        setPendingZoteroSave({ name: file.name, dataUrl });
      };
      reader.readAsDataURL(file);
      e.target.value = "";
    },
    [openMaterial]
  );

  const handleLoadSession = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) loadSession(file);
    },
    [loadSession]
  );

  // Built once per change of what they show, so the panels they sit in are
  // not handed a new element — and re-rendered — on every word of an answer
  const explainModelControls = useMemo(() => (
    <AgentPicker
      label="Model for questions and the notebook"
      value={session.model}
      effort={session.effort}
      onChange={(model, effort) => { setModel(model); setEffort(effort); }}
    />
  ), [session.model, session.effort, setModel, setEffort]);

  // The panels' handlers, made once: every panel is memoised, and a handler
  // written inline in the JSX would be a new prop on every render
  const toggleLibrary = useCallback(() => setZoteroOpen((v) => !v), []);
  const toggleConversation = useCallback(() => setExplainOpen((v) => !v), []);
  const toggleNotebook = useCallback(() => setSidebarOpen((v) => !v), []);
  const revealInLibrary = useCallback((key: string) => {
    setZoteroOpen(true);
    setRevealCollection({ key, nonce: Date.now() });
  }, []);
  const citePaper = useCallback((page: number, quote: string, fromAnnotationId?: string) => {
    void followCitation(page, quote, fromAnnotationId);
  }, [followCitation]);
  const jumpToSource = useCallback((page: number, quote: string) => {
    void pdfViewerRef.current?.highlightText(page, quote);
  }, []);

  // ── Going to a search result ──
  // The paper is opened as the library opens it; once it and its saved
  // conversations are on screen, the result is landed on: the turn in the Ask
  // panel and its passage in the paper, the note and its highlight, or the
  // words on the page.
  type ReaderPlace = Extract<Locator, { paperId: string }>;
  const [pendingJump, setPendingJump] = useState<ReaderPlace | null>(null);
  const goToPlace = useCallback(async (loc: Locator) => {
    if (!("paperId" in loc)) return;
    if (loc.paperId !== paperId) {
      try {
        if (tabs.some((t) => t.id === loc.paperId)) {
          await openTab(loc.paperId);
        } else if (loc.zoteroKey) {
          const loaded = await fetchZoteroDocument(loc.zoteroKey);
          openMaterial(loaded.docType === "html" ? loc.title : `${loc.title}.pdf`, loaded.data, loaded.docType, loc.zoteroKey, loaded.attachmentKey, loaded.sourceUrl);
        } else {
          const res = await fetch(`/api/sessions?id=${encodeURIComponent(loc.paperId)}`);
          const { state } = res.ok ? await res.json() : { state: null };
          if (!state?.pdfDataUrl || !state.pdfName) throw new Error("This paper's document is no longer here.");
          openMaterial(state.pdfName, state.pdfDataUrl, state.docType, undefined, undefined, state.sourceUrl);
        }
      } catch (error) {
        setCiteMiss(`Could not open “${loc.title}”: ${error instanceof Error ? error.message : "unknown error"}`);
        setTimeout(() => setCiteMiss(null), 6000);
        return;
      }
    }
    setPendingJump(loc);
  }, [paperId, tabs, openTab, openMaterial]);

  // Handed over from the Workspace, once the paper open at launch is back;
  // and from the search box on this page
  const goToPlaceRef = useRef(goToPlace);
  useEffect(() => { goToPlaceRef.current = goToPlace; });
  useEffect(() => {
    if (!hydrated) return;
    const handed = takePendingJump("reader");
    if (handed) void goToPlaceRef.current(handed);
  }, [hydrated]);
  useEffect(() => onJump((loc) => void goToPlaceRef.current(loc)), []);

  useEffect(() => {
    const loc = pendingJump;
    if (!loc || restoring || paperId !== loc.paperId || !session.pdfDataUrl) return;
    setPendingJump(null);
    // The viewer draws the document a moment after the paper opens: tried
    // until it is there, or a few seconds have passed
    const whenReady = async (attempt: () => Promise<unknown> | unknown, tries = 40) => {
      for (let i = 0; i < tries; i++) {
        if (await attempt()) return true;
        await new Promise((r) => setTimeout(r, 250));
      }
      return false;
    };
    const viewer = () => pdfViewerRef.current;
    const showWords = async (page: number, words: string) => {
      if (!(await whenReady(() => viewer()?.goToPage?.(page)))) return;
      const located = await viewer()?.highlightText(page, words);
      if (located) return;
      const found = await viewer()?.locateText?.(words);
      if (found && found !== page) await viewer()?.highlightText(found, words);
    };
    if (loc.kind === "conversation" && loc.annotationId) {
      const card = session.annotations.find((a) => a.id === loc.annotationId);
      if (card) {
        setExplainOpen(true);
        setActiveAnnotationId(card.id);
        // The question the result is about: by its place, checked against the
        // card as it is now, else by its turn
        const atIndex = loc.messageIndex !== undefined && card.messages[loc.messageIndex] ? loc.messageIndex : -1;
        const index = atIndex >= 0 ? atIndex : loc.turn ? card.messages.findIndex((m) => m.role === "user" && m.turn === loc.turn) : -1;
        if (index >= 0) panelScroll.current?.revealMessage(card.id, index, loc.quote);
        else panelScroll.current?.reveal(card.id);
        if (card.type !== "image" && card.pageNumber && card.selectedText) void showWords(card.pageNumber, card.selectedText.slice(0, 400));
        else if (card.pageNumber) void whenReady(() => viewer()?.goToPage?.(card.pageNumber!));
        return;
      }
    }
    if (loc.kind === "concept") {
      // Its card in the Concepts tab, and the conversation it came from
      setSidebarOpen(true);
      setFocusConcept((prev) => ({ id: loc.annotationId, n: (prev?.n ?? 0) + 1 }));
      if (session.annotations.some((a) => a.id === loc.annotationId)) {
        setExplainOpen(true);
        setActiveAnnotationId(loc.annotationId);
        panelScroll.current?.reveal(loc.annotationId);
      }
      return;
    }
    if (loc.kind === "note") {
      revealNote(loc.noteId);
      if (loc.page) {
        void whenReady(() => viewer()?.goToPage?.(loc.page!)).then(async (ready) => {
          if (!ready) return;
          const landed = await viewer()?.scrollToHighlight?.(loc.noteId, loc.page);
          if (!landed && loc.text) await viewer()?.highlightText(loc.page!, loc.text);
        });
      }
      return;
    }
    if (loc.page && "quote" in loc && loc.quote) void showWords(loc.page, loc.quote);
    else if (loc.page) void whenReady(() => viewer()?.goToPage?.(loc.page!));
  }, [pendingJump, restoring, paperId, session.pdfDataUrl, session.annotations, revealNote]);

  if (!isClient) {
    return <div className="h-screen" style={{ background: "var(--paper)" }} />;
  }

  return (
    <div className="pr-reader-shell h-screen flex flex-col overflow-hidden" style={{ background: "var(--paper)" }}>
      {/* Shared shell: Reader and Workspace always switch in the same place. */}
      <header className="pr-app-bar">
        <div className="pr-brand select-none">
          <span>P</span>
          <strong>Paper Reader</strong>
        </div>

        <nav className="pr-surface-switch" aria-label="Application surface">
          <Link href="/" className="active" aria-current="page">Reader</Link>
          <Link href="/workspace">Workspace</Link>
          <Link href="/knowledge">Knowledge</Link>
        </nav>

        <div className="pr-reader-actions">
          <SearchPalette surface="reader" reading={paperId && session.pdfName ? { id: paperId, title: session.pdfName.replace(/\.pdf$/i, "") } : undefined} />
          <button type="button" onClick={() => setSkillsOpen(true)} className="pr-capability-button" title="Choose agent skills">
            <i aria-hidden>◆</i><span>Skills</span>{activeSkillIds.length > 0 && <small>{activeSkillIds.length}</small>}
          </button>
          <button
            type="button"
            onClick={() => { setSetupOpen(true); setSetupNeedsAttention(false); }}
            className="pr-capability-button"
            title={setupNeedsAttention ? "Something needs attention — Zotero or a provider" : "Check Zotero and provider setup"}
          >
            <i aria-hidden>⚙</i><span>Setup</span>{setupNeedsAttention && <span className="pr-setup-badge" aria-label="needs attention" />}
          </button>

        <label className="btn-primary cursor-pointer text-xs px-3 py-1.5">
          Open PDF
          <input type="file" accept=".pdf" onChange={handlePdfUpload} className="hidden" />
        </label>

        <button onClick={() => setUrlModalOpen(true)} className="btn-ghost text-xs px-3 py-1.5">
          Open URL
        </button>

        {/* Save the open material into Zotero — shown when it isn't from there */}
        {session.pdfDataUrl && !session.zoteroKey && (
          <button
            onClick={() =>
              setPendingZoteroSave({
                name: session.pdfName,
                dataUrl: session.pdfDataUrl,
                docType: session.docType === "html" ? "html" : "pdf",
                // Older sessions predate URL tracking — recover the page's real
                // URL from the <base> tag the fetcher embeds in the snapshot
                sourceUrl:
                  session.sourceUrl ||
                  (session.docType === "html"
                    ? session.pdfDataUrl.match(/<base\s+href="([^"]+)"/i)?.[1]
                    : undefined),
              })
            }
            className="btn-ghost text-xs px-3 py-1.5"
            title="Save this material into your Zotero library"
          >
            ⤴ Save to Zotero
          </button>
        )}

          <details className="pr-more-menu">
            <summary title="More reader actions">•••</summary>
            <div>
              {session.pdfName && <button onClick={saveSession}>Save session</button>}
              <label>Load session<input type="file" accept=".json,application/json" onChange={handleLoadSession} className="hidden" /></label>
            </div>
          </details>
        </div>
      </header>

      <MaterialTabs
        tabs={visibleTabs}
        activeId={paperId}
        loadingId={switchingTo}
        onSelect={openTab}
        onClose={closeTab}
        onReorder={setTabs}
        rememberAs="reader"
      />

      {setupOpen && (
        <SetupDialog
          firstRun={setupFirstRun}
          onClose={() => {
            setSetupOpen(false);
            setSetupFirstRun(false);
            try { localStorage.setItem(SETUP_SEEN_KEY, "1"); } catch {}
          }}
        />
      )}

      <SkillsDrawer
        open={skillsOpen}
        onClose={() => setSkillsOpen(false)}
        skills={skills}
        activeIds={activeSkillIds}
        onToggle={toggleSkill}
        loading={skillsLoading}
      />

      {pendingZoteroSave && (
        <SaveToZoteroModal
          fileName={pendingZoteroSave.name}
          dataUrl={pendingZoteroSave.dataUrl}
          docType={pendingZoteroSave.docType}
          sourceUrl={pendingZoteroSave.sourceUrl}
          onDone={() => setPendingZoteroSave(null)}
          onSaved={bumpLibraryRefresh}
        />
      )}

      {urlModalOpen && (
        <OpenUrlModal
          onOpen={(title, data, finalUrl, docType) => openMaterial(title, data, docType, undefined, undefined, finalUrl)}
          onClose={() => setUrlModalOpen(false)}
          onSaved={bumpLibraryRefresh}
        />
      )}

      {/* A highlight that couldn't reach Zotero still exists locally — say so
          rather than letting it look synced */}
      {zoteroSyncError && (
        <div
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[60] flex items-center gap-3 px-4 py-2.5 rounded-xl text-xs pr-fade-up"
          style={{ background: "var(--paper)", border: "1px solid var(--border)", boxShadow: "var(--shadow-lg)", color: "var(--ink)" }}
          role="status"
        >
          <span style={{ color: "#F87171" }}>⚠</span>
          <span className="max-w-[420px]">{zoteroSyncError}</span>
          <button onClick={() => setZoteroSyncError(null)} className="btn-icon w-5 h-5 leading-none" title="Dismiss">×</button>
        </div>
      )}

      {/* A citation whose words are not on the page: say so, rather than
          leaving the reader on the right page wondering what was highlighted */}
      {citeMiss && (
        <div
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[60] flex items-center gap-3 px-4 py-2.5 rounded-lg text-xs pr-fade-up"
          style={{ background: "var(--paper)", border: "1px solid var(--border)", boxShadow: "var(--shadow-modal)", color: "var(--ink-muted)" }}
          role="status"
        >
          <span style={{ color: "var(--quote)" }}>❝</span>
          <span className="max-w-[420px]">{citeMiss}</span>
          <button onClick={() => setCiteMiss(null)} className="btn-icon w-5 h-5 leading-none">✕</button>
        </div>
      )}

      {/* Main area */}
      <div className="flex flex-1 overflow-hidden">
        {/* Far left: Zotero library */}
        <ZoteroLibrary
          onDocumentLoaded={openMaterial}
          activeDocName={session.pdfName}
          isOpen={zoteroOpen}
          onToggle={toggleLibrary}
          width={zoteroWidth}
          refreshSignal={libraryRefresh}
          revealCollection={revealCollection}
        />
        <ResizeHandle onDrag={dragZotero} onStart={startZotero} onEnd={endZotero} />

        {/* Left: document pane — always keeps readable width; side panels shrink instead.
            It starts from nothing and takes what the panels leave, so a panel is
            only ever as wide as it was set, and its edge stays under the hand */}
        <div className="flex flex-col overflow-hidden" style={{ flex: "1 1 0", minWidth: 340, borderRight: "1px solid var(--border)" }}>
          {session.pdfDataUrl && session.docType === "html" ? (
            <HtmlViewer
              ref={pdfViewerRef}
              html={session.pdfDataUrl}
              onTextSelected={handleTextSelected}
              onAskAboutSelection={handleAskAboutSelection}
              onQuoteSelection={handleQuoteSelection}
              onHighlight={handleHighlight}
              onNote={handleNote}
              onRemoveHighlight={handleRemoveHighlight}
              onRecolorHighlight={handleRecolorHighlight}
              onEditHighlightNote={handleEditNote}
              onHighlightClick={revealNote}
              highlights={allHighlights}
              onReload={session.zoteroKey ? reloadCurrentMaterial : undefined}
              reloading={reloading}
              zoteroKey={session.zoteroKey}
              positionKey={paperId ?? undefined}
              onRevealCollection={revealInLibrary}
            />
          ) : session.pdfDataUrl ? (
            <PdfViewer
              ref={pdfViewerRef}
              pdfDataUrl={session.pdfDataUrl}
              onTextSelected={handleTextSelected}
              onAskAboutSelection={handleAskAboutSelection}
              onQuoteSelection={handleQuoteSelection}
              onRegionCaptured={handleRegionCaptured}
              onHighlight={handleHighlight}
              onNote={handleNote}
              onRemoveHighlight={handleRemoveHighlight}
              onRecolorHighlight={handleRecolorHighlight}
              onEditHighlightNote={handleEditNote}
              onHighlightClick={revealNote}
              highlights={allHighlights}
              askedPassages={askedPassages}
              onAskedClick={openConversation}
              onReload={session.zoteroKey ? reloadCurrentMaterial : undefined}
              reloading={reloading}
              zoteroKey={session.zoteroKey}
              positionKey={paperId ?? undefined}
              onRevealCollection={revealInLibrary}
            />
          ) : (
            <div className="pr-reader-empty">
              <span aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <path d="M14 2.75H6.5a2 2 0 0 0-2 2v14.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8.25z" />
                  <path d="M14 2.75v5.5h5.5M8.5 13h7M8.5 16.5h7M8.5 9.5h2" />
                </svg>
              </span>
              <h2>Open a paper to read</h2>
              <p>Open a PDF or a web page, or pick a paper from your Zotero library on the left. Select any passage to have it explained.</p>
              <div className="pr-reader-empty-actions">
                <label className="pr-reader-empty-primary">
                  Open PDF
                  <input type="file" accept=".pdf" onChange={handlePdfUpload} className="hidden" />
                </label>
                <button type="button" onClick={() => setUrlModalOpen(true)} className="pr-reader-empty-secondary">
                  Open URL
                </button>
              </div>
              <label className="pr-reader-empty-link">
                or load a previous session
                <input type="file" accept=".json,application/json" onChange={handleLoadSession} className="hidden" />
              </label>
            </div>
          )}
        </div>

        {/* Right: Ask panel — the conversation (collapsible) */}
        <ResizeHandle onDrag={dragExplain} onStart={startExplain} onEnd={endExplain} />
        <ExplainPanel
          annotations={session.annotations}
          activeId={activeAnnotationId}
          askSeq={askSeq}
          model={session.model}
          streamingIds={streamingIds}
          activities={activities}
          onFollowUp={handleFollowUp}
          onStop={stopAsk}
          onEditMessage={handleEditMessage}
          onDeletePair={handleDeletePair}
          onAskGeneral={handleAskGeneral}
          onDelete={handleDelete}
          onReExplainImage={handleReExplainImage}
          onViewInPdf={handleViewInPdf}
          onFocusedChange={setFocusedAnnotationId}
          onCitePaper={citePaper}
          annotationRefs={annotationRefs}
          scrollHandle={panelScroll}
          isOpen={explainOpen}
          onToggle={toggleConversation}
          width={explainWidth}
          modelControls={explainModelControls}
          positionKey={paperId ?? undefined}
        />

        {/* Far right: paper mindmap + concepts + notes */}
        <ResizeHandle onDrag={dragMindmap} onStart={startMindmap} onEnd={endMindmap} />
        <MindmapSidebar
          mindmap={session.mindmap}
          mindmapLoading={mindmapLoading}
          mindmapError={mindmapError}
          hasPdf={!!session.pdfDataUrl}
          onGenerateMindmap={handleGenerateMindmap}
          onJumpToSource={jumpToSource}
          onJumpToHighlight={jumpToHighlight}
          onAskAboutNode={handleAskAboutSelection}
          onQuote={handleQuoteSelection}
          concepts={session.concepts}
          onSelectConcept={openConversation}
          summarizingIds={summarizing}
          onConceptsShown={refreshTakeaways}
          onResummarize={resummarize}
          onEditTakeaways={editTakeaways}
          highlights={session.highlights || NO_HIGHLIGHTS}
          onRemoveHighlight={handleRemoveHighlight}
          onEditNote={handleEditNote}
          focusNote={focusNote}
          focusConcept={focusConcept}
          focusedConversation={focusedAnnotationId}
          zoteroNotes={zoteroNotes}
          zoteroAnnotations={visibleZoteroAnnotations}
          onRemoveZoteroAnnotation={handleRemoveZoteroAnnotation}
          isOpen={sidebarOpen}
          onToggle={toggleNotebook}
          width={mindmapWidth}
        />
      </div>
    </div>
  );
}
