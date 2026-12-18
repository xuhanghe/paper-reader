# Paper Reader

A local reading companion for papers, built around your Zotero library. Open a
PDF or a saved web snapshot, highlight as you read, and ask questions about the
passage in front of you — answered by a model that has the whole paper, your
highlights, and the rest of the conversation already in hand.

Everything runs on your machine. Papers are read from Zotero, highlights are
written back to Zotero, and the conversation lives in a plain-text file next to
the paper.

> A fork of [aditya-adiga/paper-reader](https://github.com/aditya-adiga/paper-reader),
> substantially rewritten: Zotero as the store, one fused conversation per paper,
> a paper map, HTML snapshot reading, and four interchangeable model providers.
> MIT, same as upstream.

---

## Contents

- [What you get](#what-you-get)
- [Requirements](#requirements)
- [Setup](#setup)
- [Providers](#providers)
- [Configuration](#configuration)
- [How it fits together](#how-it-fits-together)
- [Project layout](#project-layout)
- [Host it on another machine](#host-it-on-another-machine)
- [Development](#development)
- [Known gaps](#known-gaps)
- [License](#license)

---

## What you get

**Read from your library.** Browse Zotero collections in the left sidebar and
open any attachment — PDFs and HTML snapshots both. Papers open zero-copy: the
document is fetched from Zotero rather than duplicated into the session, and the
reload button re-reads it so you always see the current file.

Items can also be removed from the sidebar, after a confirmation step. They go
to Zotero's **trash**, not into thin air — the API's outright delete has no way
back, and neither would a stray click. Restore anything from Zotero's own trash.

**Highlight, and mean it.** Select a passage and pick one of Zotero's eight
annotation colours, with or without a note. For PDFs there is exactly one copy
of that highlight and it lives in Zotero — recolour it, edit its note or delete
it here and Zotero changes; do the same in Zotero and the reader follows. Delete
one in Zotero and it disappears here rather than lingering.

Some PDFs' invisible text layers sit off the printed glyphs entirely — old
Type 1 LaTeX fonts, positioned with metrics pdf.js has to guess, each span off
by its own amount in its own direction. The browser hit-tests against that
layer, so selection, copy and clicks all lie with it: sweeping a printed line
selects the line above. The reader measures every span against the rendered
ink when a page appears and nudges it onto its glyphs, vertically and
horizontally; a clean layer measures ~0 and is untouched, and a console line
reports when a page needed correcting.

Highlights are drawn as smooth per-line bands snapped to the actual ink on the
page, not to the PDF text layer — the line a band belongs to is decided by which
glyphs it overlaps rather than by which is nearest, or a box sitting low would
attach itself to the sentence below — which sits several pixels below the glyphs and
made the native selection look ragged and misaligned. Selections use Zotero's own
`#71ADFD` at the alpha its reader uses, so the two look identical.

**One conversation per paper.** Every question — explaining a selection, asking
about a figure, a follow-up, a question from the map — goes into a single thread
for that paper, resumed by session id on each ask. Ask about section 3 an hour
later and the model still knows what you asked about section 2.

The conversations in the panel are one workspace rather than separate chats:
select any passage in any of them and **❝ Quote** carries it into your next
question, whichever conversation you ask it in. Hold several at once and each
gets a label — `[1]`, `[2]` — shown on its chip and sent to the model, so a
question can say *"why does [1] contradict [2]?"* and be answered precisely.
Clicking a chip drops its label at the cursor. An answer streaming in can be
stopped, and a question already asked can be rewritten and sent again.

Once a passage has been used, the link stays walkable in both directions. The
passage is underlined in blue where it was originally written, and clicking it
jumps to the question that quoted it; the question shows the passage as a chip,
and clicking that goes back. Either end unfolds a folded conversation on the way.
None of it is stored separately — a question keeps the passages it carried inside
its own text, so the links are read back out of threads that already exist.

**Answers that point at things.** When the model draws on the paper it links
the passage — the words it quoted, underlined, with the page after them — and
clicking lands on those words in the document, not the top of the page, and
leaves them underlined there — in the quote colour, so a passage the model cited
is never mistaken for one you asked about. When it
builds on something already settled it links that instead of repeating it, and
clicking goes back to the question it means. A pointer that resolves to nothing
is rendered as plain words rather than a link that goes nowhere.

**Concepts you can write in.** The Concepts tab holds what each conversation
actually established — a few lines per conversation, written by the model when
you open the tab rather than after every answer. They are notes, not output:
rewrite a line, add one, empty one to drop it. Once you have edited a list the
automatic pass leaves it alone, and only an explicit ↻ replaces your words.

**Going back.** Every jump — a citation into the paper, an underlined passage
into a conversation, a quote back to where it was said — records where it
started, and ↰ ↱ beside the conversations undo and redo it, both panes at once.
A jump that lands where you already were is not counted as a step.

**A map of the paper.** A generated outline grounded in verbatim quotes, each of
which jumps to its passage. Alongside it, a notes column listing every highlight
and Zotero note: click one to land on the passage itself — not the top of its
page — and to open a box for writing a note straight back into Zotero. Click a
highlight in the paper and the matching entry reveals itself.

**Figures.** Click the capture button — or hold `Alt` — and drag a box over any
chart, table or diagram to ask about it directly.

**Web pages.** Paste a URL to read a page in the reader, with the same highlight
layer, and save it to Zotero as a snapshot if you want to keep it.

**A workspace for what comes after reading.** The Workspace — the switch at the
top — pairs a project folder with papers linked from Zotero (linked, not copied)
and an agent that works in that folder. It reads the open document and the
files, draws on what you asked about each paper in the Reader, and in *Auto*
mode edits and runs what the work needs; in *Discussion* it thinks with you and
at most writes notes. Each workspace keeps its own conversation, its own agent
and model, and the documents you left open, and an answer keeps streaming into
its workspace while you look at another. Markdown notes edit and preview in
place, and a conversation exports to a Markdown file for another agent or
machine.

**A knowledge base of what you have read.** *Knowledge*, beside Reader and
Workspace, holds one card for every paper you have left something on — a
question, a highlight, a note — and one profile of your reading across all of
them. A card says what the paper is and what you did with it: what you dug
into, what you came to understand, where you were stuck, your own reactions,
what is still open. It keeps apart what you said, what a model told you and
what the paper claims, and every line ends with the turns and pages it rests
on, which open that question or that page in the Reader. The profile says what
you work on, what you are after now, what you know and what is shaky, and how
you read — the page an agent should read first before it helps you think.

Cards are written by a model (Claude, reading files and nothing else) from the
record of your reading, and written again when that record has moved on:
*Update now* does it by hand, and a [hosted reader](#host-it-on-another-machine)
does it by itself every night. They are plain Markdown files in
`.paper-reader-sessions/_knowledge/` — `profile.md`, `papers/<id>.md` — and
never the record themselves: delete them and they are written again.

**Your library, as a connector.** An assistant you talk to somewhere else can
read all of this: the reader serves it at `/api/mcp` over the Model Context
Protocol. It gets tools that only read — your profile, the list of papers,
one paper's card and its sections, a search over everything you left on the
papers, a search of the papers' own text, a paper's pages, your conversations
as they were had, what you asked, marked and read in a stretch of days, your
collections — and is told to start from the notebook, go to the record for
the evidence, and keep apart what you wrote, what a model answered and what a
paper says.

It reads every paper that has a PDF in Zotero, not only those you have
opened. A paper nobody has opened is read on the host the first time an
assistant asks for it — the same text the viewer would have kept, kept in the
same place — and that makes it neither read nor worked on as far as the
Reader and the notebook are concerned. Its sections are the PDF's own
bookmarks, where it has them; nothing is guessed from the text.

Two tools write. `add_paper` puts a paper into Zotero, the way the Reader's
own "save to Zotero" does. It takes a PDF and the collection to file it
under; Zotero works out the title and authors, and the text is kept so the
assistant can read the paper at once. The PDF is a file on the machine the
assistant runs on — one you downloaded, or one a publisher hands to nothing
but a browser — or an arXiv id or a link the reader fetches it from. A file
is not something the reader can open from where it is, so the assistant sends
it: the tool answers with the `curl` command that posts it to
`/api/mcp/file`, and `scripts/library-connector.mjs` sends it by itself. A
paper already in the library is not added twice.

`file_paper` puts a paper that is in the library into a collection, or moves
it out of one into another — a reading queue kept in Zotero as *To read*,
*Reading*, *Done* — with the move the Reader's own drag and drop makes, so it
needs `ZOTERO_API_KEY` and is left out without one. It is yours to say yes
to, each time: the tool is marked as changing what is there, which is what an
assistant's app asks you about before running it, and its first call changes
nothing — it answers with what it would do and a code, tells the assistant to
ask you, and only a second call carrying that code makes the move. The reader
cannot see whether you were asked; the app's own question is the one that
cannot be skipped, so leave it on "ask every time" for this tool. Which
collections a paper is in is all that can be changed through the connector,
and nothing can be removed.

Where the reader itself fetches from is limited on purpose. An assistant picks the address,
and an assistant that has read a page or a paper written to mislead it could
be talked into "adding" an address of the writer's own with your notes
spelled out in it. So a paper is fetched only from where papers are
published — arXiv, OpenReview, the ACL Anthology, IACR ePrint, USENIX, PMLR,
NeurIPS, CVF, ACM, IEEE and the like (`PAPER_SOURCES` in
`lib/library-actions.ts`) — and no redirect leads away from them.
`PAPER_READER_CONNECTOR_ADD=any` lifts that: any public address then, and web
pages too (`as: "page"`, rendered to a PDF as "open a URL" does), though
still never the host itself, its network or the tailnet. `off` leaves both
writing tools out, and the assistant with tools that only read.

*Connect an assistant* at the foot of the Knowledge page has the command for
your reader's address:

```
claude mcp add --transport http --scope user paper-reader https://<your reader>/api/mcp
```

That is Claude Code, in a terminal or an editor. For an assistant that starts
its connectors as programs on your machine — the Claude desktop app's chat —
`scripts/library-connector.mjs` stands in between: `node
scripts/library-connector.mjs https://<your reader>/api/mcp`. Either way the
assistant must be on a device that can open the reader itself: whoever may
open the Reader may connect, and nobody else. A connector added on claude.ai
is called from Anthropic's servers, which cannot reach a reader kept private.

---

## Requirements

| | | |
|---|---|---|
| **Node.js** | 20+ | Required by Next.js 16; 22 recommended |
| **Zotero** | 7 | With the local API enabled — see below |
| **A provider** | one of | `claude` CLI, `codex` CLI, `opencode`, or any OpenAI/Anthropic-compatible endpoint |

Zotero is optional in the sense that you can still open a local PDF or a URL
without it, but the library, highlight sync and notes all need it.

---

## Setup

One command from a fresh clone to the reader open in your browser:

```bash
./start
```

It checks for Node.js (the one thing it can't install for you — `brew install
node` or [nodejs.org](https://nodejs.org)), starts Zotero if it is installed and
not running, installs the dependencies the first time, starts the server and
opens the reader when it answers. Run again while the reader is up, it just
opens it. Stop it with Ctrl-C.

On Windows the same command is `start.cmd`. Double-click `make-shortcut.cmd`
once and a **Paper Reader** shortcut appears on the desktop and in the Start
menu: one click starts Zotero and the reader and opens it in your browser. The
reader runs in a minimized window; closing that window stops it.
By hand, anywhere:

```bash
npm install
npm run dev          # then open http://localhost:3000
```

**Then let the setup assistant do the rest.** On a machine where nothing is
connected yet it opens by itself; otherwise it is ⚙ Setup in the header. It
walks four steps and does each one for you where a local app can: finds Zotero
(or sends you to the download and notices when it is installed), starts it,
switches its local API on by editing Zotero's own settings and restarting it,
checks your zotero.org key against zotero.org before saving it, detects which
coding agents are installed and whether they are signed in, installs a missing
one with its own package manager, and opens a terminal on the sign-in command
when a browser login is needed — then watches until it is done. A dot on the
button means something needs attention. The steps below are the same thing done
by hand.

**Enable Zotero's local API.** In Zotero: *Settings → Advanced → Allow other
applications on this computer to communicate with Zotero*. This is what lets the
reader list your collections and fetch attachments. It is read-only.

**Add an API key for writing highlights.** The local API cannot write, so
annotations go through zotero.org and sync back down. Create a key at
[zotero.org/settings/keys](https://www.zotero.org/settings/keys) with library
read/write access, then:

```bash
echo 'ZOTERO_API_KEY=your-key-here' >> .env.local
```

Without the key everything still works, but highlights stay local to the session
instead of becoming real Zotero annotations. A key with library access but *not*
write access is the common trap — it looks configured and silently fails to sync.
⚙ Setup reports that case specifically.

**Optional — give the model your library.** If the `zotero-mcp` server is
installed, the three CLI providers get it automatically and can search your
library while answering. It is configured per invocation from `.env.local`, so
your global `claude`/`codex`/`opencode` configs are left alone. If the binary
isn't there, nothing changes.

---

## Providers

The agent, its model and its effort are chosen with the picker in a panel's
header — the Reader's questions, the paper map and each workspace's agent keep
their own choice. What it offers is what each backend reports, not a list built
into the app: the `claude` CLI's models with the effort levels each one takes,
Codex's models and reasoning efforts (from `codex app-server`), OpenCode's
providers and their variants, and each custom endpoint's own model list. Any
other model id can be typed in. Each provider keeps its own conversation, so
switching to another and back resumes where you were.

| Provider | How it runs | Notes |
|---|---|---|
| **Claude Code** | `claude` CLI | Reads the paper text from disk as a file, so long papers cost nothing extra per turn |
| **Codex** | `codex` CLI | Same agentic file access, in a Codex home of its own |
| **OpenCode** | headless HTTP server | Started on first use, adopted if already running, shut down when idle and on exit |
| **Custom endpoint** | direct HTTP | Any OpenAI-compatible or Anthropic Messages endpoint — as many as you like |

Custom endpoints are added from the picker (＋ Add endpoint), with presets for
OpenAI, Anthropic, OpenRouter, Google Gemini, DeepSeek, Groq, Mistral, xAI,
Ollama and LM Studio. *Check connection* asks the endpoint for its models with
the URL and key as typed, before anything is saved. Endpoints and their keys
are kept by the server in `.paper-reader-endpoints.json` in the data folder,
readable only by you; a key is never sent back to the browser. A custom API set
up in an older version moves there by itself.

The 🌐 toggle turns on web search where the provider supports it. Effort levels
are the backend's own words — Claude's low … max, Codex's minimal … xhigh,
OpenCode's variants; a custom endpoint gets one only when its model list says
the model takes it (OpenRouter's reasoning models do).

OpenCode gets a full lifecycle rather than a spawn per question: `opencode run`
hung indefinitely on one of two trivial probes during testing, which would have
left the panel spinning forever behind a stuck child process. The server form
makes hangs recoverable — there is a timeout and an explicit abort endpoint.

---

## Configuration

All optional, in `.env.local`:

| Variable | Default | Purpose |
|---|---|---|
| `ZOTERO_API_KEY` | — | Required to write highlights back to Zotero |
| `ZOTERO_API_URL` | `http://127.0.0.1:23119/api/users/0` | Local Zotero API |
| `ZOTERO_CONNECTOR_URL` | `http://127.0.0.1:23119` | Used when saving pages to Zotero |
| `ZOTERO_USER_ID` | auto-detected | Your zotero.org user id |
| `ZOTERO_MCP_BIN` | `~/.local/bin/zotero-mcp` | Where `zotero-mcp` lives |
| `CLAUDE_BIN` / `CODEX_BIN` / `OPENCODE_BIN` | looked up on `PATH` | Point at a CLI explicitly when the server's `PATH` can't find it |
| `OPENCODE_PORT` | `4599` | Port for the headless server |
| `OPENCODE_MODEL` | server default | `provider/model` used when OpenCode's default is picked |
| `OPENCODE_IDLE_MS` | `900000` | Shut the server down after this long idle |
| `OPENCODE_TIMEOUT_MS` | `180000` | Give up on a single answer after this long |
| `PAPER_READER_ALLOWED_LOGINS` | — | The Tailscale logins a [hosted reader](#host-it-on-another-machine) answers; unset, there is no check |
| `PAPER_READER_KNOWLEDGE_AT` | `03:30` hosted, else off | The time of day the knowledge base is brought up to date by itself; `off` for never |
| `PAPER_READER_KNOWLEDGE_MODEL` | `claude:opus` | The Claude model that writes the cards and the profile |
| `PAPER_READER_CONNECTOR_ADD` | papers from where they are published | What a connected assistant may add to the library: `any` for any public address and web pages too, `off` for nothing — and no filing either |

---

## How it fits together

Each paper gets a directory under `.paper-reader-sessions/`, keyed by its Zotero
item key so it survives renames:

```
.paper-reader-sessions/<zotero-key>/
  state.json        UI state — highlights, annotation cards, preferences
  document.dataurl  the PDF itself, for a paper opened from disk rather than Zotero
  paper.md          extracted text, written once; agentic providers read it from disk
  pages/            per-page JPEGs, for questions about figures
  figures/          regions you captured, stored once rather than re-sent
  mindmap.json      the paper map
  thread.jsonl      the conversation, append-only
```

Keeping the paper text out of `state.json` is what makes the agentic providers
work: they read `paper.md` as a file instead of having the whole document
re-injected into every prompt. The same goes for a local PDF's bytes: they are
sent and written once, to `document.dataurl`, so the autosave after each answer
writes only the few kilobytes of `state.json`. A Zotero paper keeps no copy — it
is read from Zotero when opened.

Nothing inside a session directory records where the project lives — figure
references in `thread.jsonl` are stored relative to the session — so the folder
can be moved, renamed or copied to another machine and the threads keep
working. Absolute paths exist only transiently, in the prompt handed to a CLI
that has to open the file.

A highlight records where it sits as it is made — the ink-snapped bands you saw
while selecting, converted to PDF-space rectangles, the same format Zotero
stores — and is painted from that record at any zoom. Text matching still
places the invisible click targets, and remains the fallback for records made
before positions existed and for citations the model writes. Highlights are
matched to the page by text plus which occurrence of it was
selected — a phrase like "operator-level granularities" often appears in both an
abstract and a contributions list, and matching on text alone always painted the
first one. Matching ignores whitespace entirely on both
sides — necessary because a browser selection and a PDF text layer rarely agree
about it. CJK text gives every character its own span and Chrome inserts line
breaks where the DOM has none, so `暮易\nIntro` has to match `暮易Intro`. The same
matcher paints highlights into HTML snapshots inside their iframe.

---

## Project layout

```
app/
  page.tsx              the reader — panels, session, highlight and Zotero wiring
  api/ask/              the one endpoint every question goes through
  api/models/           the models and efforts each backend reports
  api/endpoints/        saved custom endpoints, and checking one
  api/zotero/           library, attachments, notes, annotations
  api/sessions/         per-paper state
  api/paper/            text extraction and page snapshots
  api/mindmap/          paper map generation
  api/takeaways/        one conversation, summarised
  api/knowledge/        the knowledge base: its cards, its profile, a pass over them
  api/mcp/              the library as a connector: MCP over HTTP, and where an assistant sends a PDF of its own
  api/fetch-page/       reading a URL
components/
  PdfViewer.tsx         pdf.js viewer, ink-snapped bands, region capture
  HtmlViewer.tsx        sandboxed snapshot reader with the same highlight layer
  MindmapSidebar.tsx    paper map and notes column
  ZoteroLibrary.tsx     collection browser
  AskPanel.tsx          the conversation
  MarkdownAnswer.tsx    how every answer is drawn, citations included
  AgentPicker.tsx       agent, model and effort
  WorkspaceShell.tsx    the Workspace: workspaces, project tree, documents
  WorkspaceAgent.tsx    the Workspace's agent
  KnowledgeShell.tsx    the knowledge base, read
lib/
  highlight-dom.ts      whitespace-insensitive passage matching and painting
  providers.ts          claude / codex / opencode / custom
  model-spec.ts         a model choice as one string: claude:opus, codex:gpt-5.5, custom:<endpoint>:<model>
  model-catalog.ts      asking each backend for its models and efforts
  endpoints.ts          the saved custom endpoints
  workspace-chat.ts     the Workspace agent's conversations, per workspace
  opencode-server.ts    headless server lifecycle
  mcp-config.ts         Zotero MCP, rendered per provider
  session-store.ts      the per-paper directory layout
  knowledge.ts          a paper's card and the profile: what they are written from, what is asked of the model
  knowledge-digest.ts   one pass: the cards behind their sources, then the profile
  knowledge-run.ts      the pass over this library, one at a time, and nightly
  library-tools.ts      what an assistant outside the Reader reads the library with
  library-actions.ts    what it adds to the library with — a paper, as a file or by its address — and files a paper with
  library-source.ts     this library, handed to those tools
  zotero-save.ts        saving into Zotero and finding it there again, for the Reader and the connector alike
  zotero-file.ts        the file a paper is read from, for the viewer and for the server reading a paper nobody has opened
  zotero-collections.ts which collections a paper is in, and moving it between them, for the Reader and the connector alike
  fetch-page.ts         a URL as HTML or as a PDF, plainly or through Chrome
  public-url.ts         fetching an address someone else chose: public ones only
  pdf-text.ts           a PDF's text as the Reader keeps it, the same in the viewer and on the server
  mcp.ts                the Model Context Protocol, for a server with tools only
  zotero-server.ts      local + web Zotero APIs
```

---

## Run as an app

The reader can run as a desktop app instead of in a browser tab. The app is a window around the same server, started on a free port when the app opens and stopped when it quits; it renders with Chromium rather than Safari.

```bash
npm run desktop          # a window on the dev server, started here if it is not already running
npm run desktop:build    # a production build packaged into dist-app/mac-arm64/Paper Reader.app
```

Two things the app supplies that a browser tab gets from the shell it was started in:

- **Your shell's PATH.** The app asks your login shell for it, so `claude` and `codex` are found wherever they are installed.
- **A data folder.** Started from a shell, the reader keeps its sessions, workspaces and `.env.local` in the working directory. The app keeps them in a folder of your choosing instead — Paper Reader ▸ Data Folder… in the menu — and reads that folder's `.env.local` for its settings. Until one is chosen it uses `~/Library/Application Support/Paper Reader/data`. To keep using sessions made from a checkout, choose the checkout folder.

The app is unsigned; on first launch macOS may ask you to allow it in System Settings ▸ Privacy & Security. The `PAPER_READER_HOME` environment variable sets the data folder for a server started any other way.

## Host it on another machine

The reader can live on a machine that stays on — a Mac mini, a home server — and be read from a laptop or a phone. Zotero, the agents, the sessions and the server are all on that machine; the other devices only bring a browser.

The server has no accounts of its own, and what is behind it is more than papers: the workspace routes read and write files, and the agents run commands. So it is never put on a network directly. `./host` serves it on `127.0.0.1` only, and [Tailscale Serve](https://tailscale.com/kb/1312/serve) is the one way in: it carries the reader to the devices in your tailnet, over HTTPS, and tells the app which Tailscale login each request comes from. The app answers the logins you name and nobody else.

On the host, with Node, Zotero (signed in to the same account as your other machines, so the library follows) and an agent CLI installed:

```bash
PAPER_READER_ALLOWED_LOGINS=you@example.com ./host    # your Tailscale login; refuses to start without one
tailscale serve --bg 3000                             # once; it stays on across restarts
```

Then open `https://<host>.<tailnet>.ts.net` from any of your devices. Serve needs HTTPS certificates turned on for the tailnet (the command prints the link the first time); it is not Funnel, and nothing is reachable from the internet.

`./host` builds when the sources have changed since the last build and serves the production build, so updating is: change the sources, start it again. To keep it running on a Mac, give launchd a user agent in `~/Library/LaunchAgents` whose program is `node` followed by the full path of `scripts/host.mjs`, with `PAPER_READER_ALLOWED_LOGINS` in its environment — an agent rather than a daemon, because Zotero and the CLIs' sign-ins belong to your login session. If the checkout is under Desktop or Documents, macOS asks once, on that machine's screen, whether `node` may read the folder.

What changes when the browser is not on the machine the server runs on:

- **How you left the reader is the host's too.** Open tabs and the paper being read, the panels, where each paper was scrolled to, drafts, workspaces and their conversations are written by the app into the browser's storage, as ever; underneath, every browser keeps that level with one copy on the host (`.paper-reader-sessions/_ui-state/`, with a copy of each of the last seven days beside it). A second device opens on what the first one left. A page left open reloads to show what another device did when you come back to it — not while you are using it, and not while an answer is arriving. If two pages wrote the same thing without having seen each other, conversations and reading positions are merged and anything else goes to the one you touched last.
- **What an older address remembered is brought over once.** State kept by a browser under another address (`localhost`, before the move) is not this copy. `/export-local-data.html` at the old address saves it to a file, and `/restore-local-data.html` at the new one puts it into the browser there; the next time the reader opens it goes to the host, and so to every device.
- **Folders are the host's.** A workspace's folder is a path on the host, typed in; the "Choose…" buttons open their dialog on the host's screen, not yours. The same goes for the setup assistant's sign-in windows.
- **Zotero is the host's.** New papers reach it through Zotero's own sync from wherever you save them.
- **The connector is as private as the reader.** `/api/mcp` sits behind the same gate as every page: a request must come through Tailscale Serve carrying one of `PAPER_READER_ALLOWED_LOGINS`, so an assistant connects from your own devices on the tailnet and from nowhere else. What it adds goes into the host's Zotero, and from there to your other devices by Zotero's own sync.
- **The knowledge base keeps itself up to date.** At 03:30 every night (`PAPER_READER_KNOWLEDGE_AT`) the host rewrites the cards of the papers read since, and the profile; if it was off at that hour, it does so when it is next up.

## Development

```bash
npm test             # node:test, no watch mode
npx tsc --noEmit     # types
npm run lint
npm run build
```

Tests cover the parts worth protecting: passage matching and painting (against a
real DOM via jsdom, including snapshots with inline `<script>` blocks), both
custom wire formats against a stand-in server, provider dispatch, and MCP config
rendering. There is also `scripts/opencode-lifecycle-check.ts`, which asserts the
headless server starts once, is reused, restarts after an external kill, and
leaves no orphan.

---

## Known gaps

Worth knowing before you rely on them:

- **Highlights on HTML snapshots stay local.** They persist per paper and repaint
  on reload, but they are not written to Zotero. Zotero stores snapshot
  annotations with a different position format, and guessing it would put
  malformed items in your library.
- **The Anthropic custom-endpoint format has only been tested against a local
  mock**, not a live Anthropic-compatible service.
- **Custom API endpoints get no tools** — no Zotero MCP, no web search. That
  needs a server-side tool-calling loop the CLI providers get for free.
- **Stopping an answer does not un-write it.** The text that arrived is kept
  and saved, and the provider's own child process is killed, but the CLIs
  record what they had already generated in their server-side session — so the
  next turn may refer to a passage you never saw.
- **A citation is only as exact as the model made it.** The link text has to be
  copied from the paper verbatim to be found. A wrong page number is survivable
  — the whole document is searched for the words — but a paraphrase is not, and
  the reader is told so rather than left on a page with nothing lit up.
- **Marks made before positions were recorded resolve by first text match.**
  A highlight or question saved by an older version has no stored geometry and
  no occurrence index, so when its passage repeats on the page it paints on the
  first copy. Highlights that were synced heal automatically — Zotero has held
  their exact rectangles all along — but an old question about repeated words
  stays where the first match is until it is re-asked. Everything created now
  records its position at selection time. `node scripts/band-audit.mjs` drives
  a real browser through select/highlight/underline against an authored PDF
  and verifies every band, with screenshots.
- **Rewriting a question cannot un-ask it.** The CLI providers keep their own
  history server-side and are resumed by session id, so the model still
  remembers the original wording and reads the edit as a correction. The panel
  shows only the edited version.
- **A trashed item can reappear in the sidebar until Zotero syncs.** The list is
  read from the local Zotero API but the trashing goes through zotero.org, so ↻
  before the sync lands will show it again. The sidebar says so when it happens.
- **A model list is as fresh as its last answer.** Each backend is asked when a
  page first goes idle and the answer is kept for ten minutes; ↻ in the picker
  asks again — after installing a CLI or signing in, say.

---

## License

MIT — see [LICENSE](LICENSE). Copyright remains with the original author of the
project this is forked from.
