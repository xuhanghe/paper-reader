// Runs once when the server starts. The one thing begun here is the clock
// for the notebook's nightly pass (lib/knowledge-run), and only in the Node
// server: it reads the papers' folders and starts the claude CLI.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startKnowledgeSchedule } = await import("@/lib/knowledge-run");
  startKnowledgeSchedule();
}
