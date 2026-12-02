import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Some tests import server.ts, which starts the server and loads local registries.
// Give the entire suite a disposable data directory before any of those imports.
const root = mkdtempSync(join(tmpdir(), "job-search-app-tests-"));
process.env.AI_JOB_SEARCH_ROOT = root;
process.env.AI_JOB_SEARCH_APP_ROOT = root;
process.env.PORT = "0";

const now = new Date().toISOString();
mkdirSync(join(root, "data"));
copyFileSync(resolve(import.meta.dir, "../../data/profiles.template.json"), join(root, "data/profiles.template.json"));
writeFileSync(join(root, "data/ai_config.json"), JSON.stringify({ provider: "builtin" }));
writeFileSync(join(root, "data/new_sponsors.json"), JSON.stringify({
  fetchedAt: now,
  sourceUrl: "https://uktiersponsorslist.co.uk/",
  records: [{ organisation: "Example Sponsor Ltd", date: now }],
}));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
