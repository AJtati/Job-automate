import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NewSponsorsRegistry } from "../new_sponsors";

const root = mkdtempSync(join(tmpdir(), "new-sponsors-test-"));
const now = new Date().toISOString();
mkdirSync(join(root, "data"));
writeFileSync(join(root, "data/new_sponsors.json"), JSON.stringify({
  fetchedAt: now,
  sourceUrl: "https://uktiersponsorslist.co.uk/",
  records: [{ organisation: "Actavo (PDC) Ltd", date: now }, { organisation: "People Example Ltd", date: now }],
}));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("NewSponsorsRegistry - Newly Approved UK Sponsors", () => {
  test("loads cached new sponsors and matches exact company names", () => {
    const registry = new NewSponsorsRegistry(root);

    const status = registry.status();
    expect(status.count).toBe(2);
    expect(status.sourceUrl).toContain("uktiersponsorslist.co.uk");
    expect(registry.find("Actavo (PDC) Ltd")?.isNew).toBe(true);
  });

  test("matches company with legal entity variations (Ltd, Limited, prefix)", () => {
    const registry = new NewSponsorsRegistry(root);
    for (const name of ["Actavo", "Actavo (PDC) Limited"]) {
      const match = registry.find(name);
      expect(match?.isNew).toBe(true);
      expect(match?.organisation).toBe("Actavo (PDC) Ltd");
      expect(match?.formattedDate).toBeDefined();
    }
  });

  test("returns null for non-existent companies", () => {
    const registry = new NewSponsorsRegistry(root);
    const match = registry.find("Completely Nonexistent Fake Startup 987654");
    expect(match).toBeNull();
  });

  test("does not falsely prefix-match generic single tokens like 'People'", () => {
    const registry = new NewSponsorsRegistry(root);
    const match = registry.find("People");
    expect(match).toBeNull();
  });
});

