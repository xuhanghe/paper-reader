// Where the notebook is kept: a folder of plain files beside the papers'
// own, so that anything that can read a file can read it — the app, an agent
// with file tools, the reader in an editor.
//
//   _knowledge/profile.md        the reader, across everything read
//   _knowledge/papers/<id>.md    one card per paper with something left on it
//   _knowledge/index.json        what each card was written from, and when
//   _knowledge/run/              what a pass hands the model, gone when it ends
//
// Nothing here is the record of anything: it is all written from the papers'
// folders and can be deleted and written again. Server-only.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { emptyIndex, parseIndex, type KnowledgeIndex } from "@/lib/knowledge";

export const KNOWLEDGE_DIR = "_knowledge";

// The same rule as a paper's own folder name (lib/session-store)
const safe = (id: string) => id.replace(/[^\p{L}\p{N}\-_]/gu, "").slice(0, 140);

export function createKnowledgeStore(root: string) {
  const papers = path.join(root, "papers");
  const run = path.join(root, "run");
  const cardPath = (id: string) => path.join(papers, `${safe(id)}.md`);
  const profilePath = path.join(root, "profile.md");
  const indexPath = path.join(root, "index.json");

  // Whole or not at all: a file half written is never what a reader finds
  async function put(file: string, text: string) {
    await mkdir(path.dirname(file), { recursive: true });
    const pending = `${file}.${process.pid}.tmp`;
    await writeFile(pending, text);
    await rename(pending, file);
  }
  const get = (file: string) => readFile(file, "utf8").catch(() => null);

  return {
    root,
    papersDir: papers,
    cardPath,
    profilePath,
    readIndex: async (): Promise<KnowledgeIndex> => {
      const text = await get(indexPath);
      return text === null ? emptyIndex() : parseIndex(text);
    },
    writeIndex: (index: KnowledgeIndex) => put(indexPath, JSON.stringify(index, null, 1)),
    readCard: (id: string) => get(cardPath(id)),
    writeCard: (id: string, text: string) => put(cardPath(id), text),
    removeCard: (id: string) => rm(cardPath(id), { force: true }),
    readProfile: () => get(profilePath),
    writeProfile: (text: string) => put(profilePath, text),
    /** A file for the model to read during a pass; its path. */
    writeRunFile: async (name: string, text: string) => {
      const file = path.join(run, name);
      await put(file, text);
      return file;
    },
    clearRun: () => rm(run, { recursive: true, force: true }).catch(() => {}),
  };
}

export type KnowledgeStore = ReturnType<typeof createKnowledgeStore>;
