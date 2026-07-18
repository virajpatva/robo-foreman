#!/usr/bin/env node
/**
 * Prepare measurement clones from measurement-test/repo.yaml.
 *
 * - Clones each repo twice (without / with) at the same SHA into measurement-test/service/
 * - Fetches issue body via `gh` and writes <name>-prompt.md
 * - Runs baseline Robo Foreman scan on *-without → measurement-test/results/readiness.json
 *
 * Usage: node measurement-test/prepare.mjs [--force]
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ownerRepoFromSsh, parseRepoYaml } from "./lib/repos.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SERVICE = path.join(__dirname, "service");
const RESULTS = path.join(__dirname, "results");
const REPO_YAML = path.join(__dirname, "repo.yaml");
const CLI = path.join(ROOT, "scripts", "cli.js");
const FORCE = process.argv.includes("--force");

const POLLUTION_HINT = `.cursor/, AGENTS.md, .foreman/, .cursorignore, docs/PLANS/`;

function fail(msg) {
  console.error(`prepare: ${msg}`);
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
  if (r.status !== 0) {
    const err = (r.stderr || r.stdout || "").trim() || `${cmd} exited ${r.status}`;
    fail(err);
  }
  return (r.stdout || "").trim();
}

function which(bin) {
  const r = spawnSync("which", [bin], { encoding: "utf8" });
  return r.status === 0;
}

function ensureTools() {
  if (!which("git")) fail("git not found on PATH");
  // gh preferred; public issues can fall back to GitHub API via curl
  if (!which("gh") && !which("curl")) {
    fail("need `gh` (preferred) or `curl` to fetch issues — see measurement-test/SETUP.md");
  }
}

function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

function clonePair(entry) {
  const { name, url, ref } = entry;
  const withoutDir = path.join(SERVICE, `${name}-without`);
  const withDir = path.join(SERVICE, `${name}-with`);

  if (FORCE) {
    rmrf(withoutDir);
    rmrf(withDir);
  }

  if (fs.existsSync(withoutDir) && fs.existsSync(withDir)) {
    const sha = run("git", ["-C", withoutDir, "rev-parse", "HEAD"]);
    console.log(`skip clone ${name} (exists @ ${sha.slice(0, 7)}; use --force to reclone)`);
    return sha;
  }

  fs.mkdirSync(SERVICE, { recursive: true });
  if (fs.existsSync(withoutDir)) rmrf(withoutDir);
  if (fs.existsSync(withDir)) rmrf(withDir);

  console.log(`cloning ${url} → ${name}-without`);
  const cloneArgs = ["clone"];
  if (ref) cloneArgs.push("--branch", String(ref));
  cloneArgs.push(url, withoutDir);
  run("git", cloneArgs);

  const sha = run("git", ["-C", withoutDir, "rev-parse", "HEAD"]);

  console.log(`cloning ${url} → ${name}-with @ ${sha.slice(0, 7)}`);
  run("git", ["clone", url, withDir]);
  run("git", ["-C", withDir, "checkout", "-q", sha]);

  return sha;
}

function fetchIssue(ownerRepo, issue) {
  if (which("gh")) {
    const auth = spawnSync("gh", ["auth", "status"], { encoding: "utf8" });
    if (auth.status === 0) {
      const json = run("gh", [
        "issue",
        "view",
        String(issue),
        "--repo",
        ownerRepo,
        "--json",
        "title,body,url,labels",
      ]);
      return JSON.parse(json);
    }
    console.warn("prepare: gh present but not authenticated — falling back to public API");
  }

  if (!which("curl")) {
    fail("gh not usable and curl missing — install/auth gh (measurement-test/SETUP.md) or install curl");
  }
  const url = `https://api.github.com/repos/${ownerRepo}/issues/${issue}`;
  const headers = [
    "-H",
    "Accept: application/vnd.github+json",
    "-H",
    "User-Agent: robo-foreman-measure",
  ];
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) {
    headers.push("-H", `Authorization: Bearer ${token}`);
  }
  const raw = run("curl", ["-fsSL", ...headers, url]);
  const data = JSON.parse(raw);
  if (data.message) {
    fail(
      `GitHub API: ${data.message} (${url}). Set GITHUB_TOKEN or install/auth gh — see measurement-test/SETUP.md`,
    );
  }
  return {
    title: data.title,
    body: data.body,
    url: data.html_url,
    labels: (data.labels || []).map((l) => ({ name: typeof l === "string" ? l : l.name })),
  };
}

function writePrompt(entry, issueData, outPath) {
  const labels = (issueData.labels || []).map((l) => l.name).join(", ") || "(none)";
  const body = (issueData.body || "").trim() || "(no description)";
  const text = `Solve GitHub issue #${entry.issue} in this repository.

Issue URL: ${issueData.url}
Title: ${issueData.title}
Labels: ${labels}

--- Issue body ---
${body}
--- End issue body ---

Constraints:
- Minimal diff; no drive-by refactors
- Do not add or commit agent-config files (${POLLUTION_HINT})
- Run the project's install / test / lint if documented
- Stop when the issue definition of done is met, or you are blocked; report status clearly
`;
  fs.writeFileSync(outPath, text, "utf8");
}

function scanRepo(repoPath) {
  const out = run("node", [CLI, "scan", "--repo", repoPath, "--json", "--no-write"], {
    cwd: ROOT,
  });
  let parsed;
  try {
    parsed = JSON.parse(out);
  } catch {
    fail(`scan did not return JSON for ${repoPath}:\n${out.slice(0, 400)}`);
  }
  const findings = parsed.findings || [];
  const counts = { ok: 0, warn: 0, missing: 0, other: 0 };
  for (const f of findings) {
    if (f.status === "ok") counts.ok++;
    else if (f.status === "warn") counts.warn++;
    else if (f.status === "missing") counts.missing++;
    else counts.other++;
  }
  return { findings, counts, templateId: parsed.templateId, topFixes: parsed.topFixes };
}

function main() {
  ensureTools();
  if (!fs.existsSync(REPO_YAML)) fail(`missing ${REPO_YAML}`);
  const repos = parseRepoYaml(fs.readFileSync(REPO_YAML, "utf8"));
  if (!repos.length) fail("no repos in repo.yaml");

  fs.mkdirSync(SERVICE, { recursive: true });
  fs.mkdirSync(RESULTS, { recursive: true });

  const readiness = { generatedAt: new Date().toISOString(), repos: {} };

  for (const entry of repos) {
    if (!entry.name || !entry.url || !entry.issue) {
      fail(`each repo needs name, url, issue — got ${JSON.stringify(entry)}`);
    }
    let ownerRepo;
    try {
      ownerRepo = ownerRepoFromSsh(entry.url);
    } catch (e) {
      fail(e.message);
    }
    const sha = clonePair(entry);

    const promptPath = path.join(SERVICE, `${entry.name}-prompt.md`);
    const metaPath = path.join(SERVICE, `${entry.name}.meta.json`);
    let issueData;
    let meta;

    if (!FORCE && fs.existsSync(promptPath) && fs.existsSync(metaPath)) {
      console.log(`skip issue fetch ${ownerRepo}#${entry.issue} (prompt exists; use --force to refresh)`);
      meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      meta.sha = sha;
      issueData = {
        title: meta.issueTitle,
        body: null,
        url: meta.issueUrl,
        labels: [],
      };
    } else {
      console.log(`fetching ${ownerRepo}#${entry.issue}`);
      issueData = fetchIssue(ownerRepo, entry.issue);
      writePrompt(entry, issueData, promptPath);
      meta = {
        name: entry.name,
        url: entry.url,
        ownerRepo,
        issue: entry.issue,
        issueUrl: issueData.url,
        issueTitle: issueData.title,
        sha,
        note: entry.note || null,
        preparedAt: new Date().toISOString(),
        withoutDir: `${entry.name}-without`,
        withDir: `${entry.name}-with`,
        promptFile: `${entry.name}-prompt.md`,
      };
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n");
    }

    // Keep meta sha in sync even on skip
    if (meta.sha !== sha) {
      meta.sha = sha;
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n");
    }
    const withoutPath = path.join(SERVICE, `${entry.name}-without`);
    console.log(`baseline scan ${entry.name}-without`);
    const withoutScan = scanRepo(withoutPath);
    readiness.repos[entry.name] = {
      sha,
      issue: entry.issue,
      without: withoutScan.counts,
      with: null,
      note: "Run /scan then /build on *-with, then solve issue; then node measurement-test/score.mjs",
    };

    console.log(`ready: ${entry.name}`);
    console.log(`  without → measurement-test/service/${entry.name}-without`);
    console.log(`  with    → measurement-test/service/${entry.name}-with`);
    console.log(`  prompt  → measurement-test/service/${entry.name}-prompt.md`);
  }

  fs.writeFileSync(path.join(RESULTS, "readiness.json"), JSON.stringify(readiness, null, 2) + "\n");
  console.log(`wrote measurement-test/results/readiness.json`);
  console.log(`Next: follow measurement-test/README.md (WITHOUT then WITH in Cursor), then node measurement-test/score.mjs`);
}

main();
