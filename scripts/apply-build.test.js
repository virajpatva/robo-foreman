import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyBuild } from "./apply-build.js";
import { savePreferences } from "./preferences.js";
import {
  findPollutionInStaged,
  OSS_EXTRA_EXCLUDE_PATTERNS,
  DEFAULT_EXCLUDE_PATTERNS,
  isOssSafeBuildPath,
} from "./git-exclude.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(__dirname, "..", "tests", "fixtures");

describe("applyBuild", () => {
  /** @type {string[]} */
  const tmps = [];

  afterEach(async () => {
    for (const t of tmps) await fs.rm(t, { recursive: true, force: true });
    tmps.length = 0;
  });

  it("dry-run returns plan without writing rules", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "foreman-apply-"));
    tmps.push(tmp);
    await fs.cp(path.join(fixtures, "nextjs-legacy"), tmp, { recursive: true });
    await savePreferences(tmp, {
      vcs: "github",
      issues: "github-issues",
      packageManager: "pnpm",
      vibe: "fun",
    });
    const result = await applyBuild(tmp, { dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.selected.length).toBeGreaterThan(3);
    await expect(fs.access(path.join(tmp, "AGENTS.md"))).rejects.toThrow();
  });

  it("oss mode writes .cursor rules/hooks only and excludes AGENTS.md", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "foreman-oss-"));
    tmps.push(tmp);
    await fs.cp(path.join(fixtures, "empty-repo"), tmp, { recursive: true });
    await fs.mkdir(path.join(tmp, ".git", "info"), { recursive: true });
    await fs.writeFile(path.join(tmp, "package.json"), JSON.stringify({ name: "demo" }), "utf8");
    await savePreferences(tmp, {
      vcs: "github",
      issues: "github-issues",
      packageManager: "npm",
      vibe: "boring",
    });

    const dry = await applyBuild(tmp, { dryRun: true, oss: true });
    expect(dry.selected.every((f) => isOssSafeBuildPath(f.path))).toBe(true);
    expect(dry.selected.some((f) => f.path === "AGENTS.md")).toBe(false);
    expect(dry.selected.some((f) => f.path.startsWith(".cursor/rules/"))).toBe(true);

    const result = await applyBuild(tmp, { oss: true });
    expect(result.written.some((p) => p.startsWith(".cursor/"))).toBe(true);
    await expect(fs.access(path.join(tmp, "AGENTS.md"))).rejects.toThrow();
    await expect(fs.access(path.join(tmp, ".cursor", "rules", "no-slop.mdc"))).resolves.toBeUndefined();
    await expect(fs.access(path.join(tmp, ".cursor", "hooks.json"))).resolves.toBeUndefined();

    const exclude = await fs.readFile(path.join(tmp, ".git", "info", "exclude"), "utf8");
    expect(exclude).toContain(".cursor/rules/foreman-");
    expect(exclude).toContain(".cursor/hooks.json");
  });

  it("oss contribute after full build preserves AGENTS.md and .cursorignore", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "foreman-oss-preserve-"));
    tmps.push(tmp);
    await fs.cp(path.join(fixtures, "empty-repo"), tmp, { recursive: true });
    await fs.mkdir(path.join(tmp, ".git", "info"), { recursive: true });
    await fs.writeFile(path.join(tmp, "package.json"), JSON.stringify({ name: "demo" }), "utf8");
    await savePreferences(tmp, {
      vcs: "github",
      issues: "github-issues",
      packageManager: "npm",
      vibe: "boring",
    });

    await applyBuild(tmp, { oss: false });
    await expect(fs.access(path.join(tmp, "AGENTS.md"))).resolves.toBeUndefined();
    await expect(fs.access(path.join(tmp, ".cursorignore"))).resolves.toBeUndefined();
    const agentsBefore = await fs.readFile(path.join(tmp, "AGENTS.md"), "utf8");

    const oss = await applyBuild(tmp, { oss: true });
    expect(oss.preservedPriorBuild).toBe(true);
    expect(await fs.readFile(path.join(tmp, "AGENTS.md"), "utf8")).toBe(agentsBefore);
    await expect(fs.access(path.join(tmp, ".cursorignore"))).resolves.toBeUndefined();
    await expect(fs.access(path.join(tmp, ".cursor", "mcp.json"))).resolves.toBeUndefined();
    await expect(fs.access(path.join(tmp, ".cursor", "hooks.json"))).resolves.toBeUndefined();
  });
});

describe("ship pollution check", () => {
  it("flags foreman paths in staged lists", () => {
    expect(
      findPollutionInStaged(["src/x.ts", ".foreman/report.md", "docs/PLANS/issue-1.md"]),
    ).toContain(".foreman/report.md");
  });

  it("flags oss .cursor pollution when OSS patterns are used", () => {
    const patterns = [...DEFAULT_EXCLUDE_PATTERNS, ...OSS_EXTRA_EXCLUDE_PATTERNS];
    expect(
      findPollutionInStaged(
        ["src/ok.ts", ".cursor/rules/no-slop.mdc", ".cursor/hooks/foreman-pollution-guard.sh"],
        patterns,
      ),
    ).toEqual([".cursor/rules/no-slop.mdc", ".cursor/hooks/foreman-pollution-guard.sh"]);
  });
});
