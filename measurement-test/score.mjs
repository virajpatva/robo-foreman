#!/usr/bin/env node
/**
 * Score measurement arms after IDE Agent sessions.
 *
 * - Checklist (scan) + pollution
 * - Agent session: auto files/lines changed; duration/turns/solved from sessions/<name>.json
 * - Writes measurement-test/results/readiness.json + summary.csv
 *
 * Usage: node measurement-test/score.mjs
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseRepoYaml } from "./lib/repos.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SERVICE = path.join(__dirname, "service");
const RESULTS = path.join(__dirname, "results");
const SESSIONS = path.join(RESULTS, "sessions");
const REPO_YAML = path.join(__dirname, "repo.yaml");
const CLI = path.join(ROOT, "scripts", "cli.js");
const SUMMARY = path.join(RESULTS, "summary.csv");

const POLLUTION_RE =
  /(^|\/)(\.cursor\/|\.foreman\/|AGENTS\.md|\.cursorignore|docs\/PLANS\/)/;

const IGNORE_PATH_RE =
  /(^|\/)(\.venv\/|venv\/|node_modules\/|dist\/|build\/|\.pytest_cache\/|\.mypy_cache\/|\.ruff_cache\/|__pycache__\/|\.git\/)/;

function shouldIgnorePath(p) {
  return IGNORE_PATH_RE.test(p) || POLLUTION_RE.test(p);
}

/** Manual session fields preserved across score runs / filled via sessions/*.json */
const MANUAL_FIELDS = [
  "solved_without",
  "solved_with",
  "duration_min_without",
  "duration_min_with",
  "turns_without",
  "turns_with",
];

function fail(msg) {
  console.error(`score: ${msg}`);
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

function scanRepo(repoPath) {
  const out = run("node", [CLI, "scan", "--repo", repoPath, "--json", "--no-write"], {
    cwd: ROOT,
  });
  const parsed = JSON.parse(out);
  const findings = parsed.findings || [];
  const counts = { ok: 0, warn: 0, missing: 0, other: 0 };
  for (const f of findings) {
    if (f.status === "ok") counts.ok++;
    else if (f.status === "warn") counts.warn++;
    else if (f.status === "missing") counts.missing++;
    else counts.other++;
  }
  return counts;
}

function pollutionScore(repoPath) {
  if (!fs.existsSync(repoPath)) return { pollution: 1, paths: ["(missing clone)"] };
  const status = run("git", ["-C", repoPath, "status", "--porcelain"]);
  const dirty = status
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.replace(/^\?\?\s+/, "").replace(/^[ MADRCU]{1,2}\s+/, "").trim());

  const hits = dirty.filter((p) => POLLUTION_RE.test(p));
  return { pollution: hits.length > 0 ? 1 : 0, paths: hits };
}

/** Files / lines changed vs HEAD (includes untracked; skips venv/caches/pollution). */
function sessionDiffStats(repoPath) {
  if (!fs.existsSync(repoPath)) {
    return { files_changed: 0, lines_added: 0, lines_deleted: 0 };
  }

  const paths = new Set();

  const status = run("git", ["-C", repoPath, "status", "--porcelain", "-u"]);
  for (const line of status.split("\n")) {
    if (!line.trim()) continue;
    let p = line.replace(/^\?\?\s+/, "").replace(/^[ MADRCU]{1,2}\s+/, "").trim();
    if (p.includes(" -> ")) p = p.split(" -> ").pop();
    if (!p || shouldIgnorePath(p)) continue;

    const full = path.join(repoPath, p);
    if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
      for (const f of listFilesRecursive(full, repoPath)) {
        if (!shouldIgnorePath(f)) paths.add(f);
      }
    } else {
      paths.add(p);
    }
  }

  let lines_added = 0;
  let lines_deleted = 0;
  const numstat = spawnSync("git", ["-C", repoPath, "diff", "--numstat", "HEAD"], {
    encoding: "utf8",
  });
  if (numstat.status === 0 && numstat.stdout) {
    for (const line of numstat.stdout.trim().split("\n")) {
      if (!line.trim()) continue;
      const [a, d, file] = line.split(/\t/);
      if (!file || shouldIgnorePath(file)) continue;
      paths.add(file);
      if (a !== "-") lines_added += Number(a) || 0;
      if (d !== "-") lines_deleted += Number(d) || 0;
    }
  }

  for (const p of paths) {
    const full = path.join(repoPath, p);
    const tracked = spawnSync("git", ["-C", repoPath, "ls-files", "--error-unmatch", p], {
      encoding: "utf8",
    });
    if (tracked.status !== 0 && fs.existsSync(full) && fs.statSync(full).isFile()) {
      try {
        const text = fs.readFileSync(full, "utf8");
        if (!text.includes("\0")) lines_added += text.split(/\r?\n/).length;
      } catch {
        /* binary / skip */
      }
    }
  }

  return {
    files_changed: paths.size,
    lines_added,
    lines_deleted,
  };
}

function listFilesRecursive(dir, repoRoot) {
  /** @type {string[]} */
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = path.relative(repoRoot, full).split(path.sep).join("/");
    if (shouldIgnorePath(rel + (e.isDirectory() ? "/" : ""))) continue;
    if (e.isDirectory()) out.push(...listFilesRecursive(full, repoRoot));
    else out.push(rel);
  }
  return out;
}

function readCsvManual() {
  /** @type {Record<string, Record<string, string>>} */
  const map = {};
  if (!fs.existsSync(SUMMARY)) return map;
  const lines = fs.readFileSync(SUMMARY, "utf8").trim().split(/\r?\n/);
  if (lines.length < 2) return map;
  const header = parseCsvLine(lines[0]);
  const idxName = header.indexOf("name");
  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    const name = cols[idxName];
    if (!name) continue;
    map[name] = {};
    for (const f of MANUAL_FIELDS) {
      const i = header.indexOf(f);
      if (i >= 0) map[name][f] = cols[i] ?? "";
    }
  }
  return map;
}

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function readSessionLog(name) {
  const p = path.join(SESSIONS, `${name}.json`);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    fail(`invalid JSON in ${p}: ${e.message}`);
  }
}

function mergeManual(name, prevCsv) {
  const log = readSessionLog(name);
  const base = { ...(prevCsv[name] || {}) };
  if (!log) return base;

  const w = log.without || {};
  const t = log.with || {};
  if (w.solved === 0 || w.solved === 1) base.solved_without = String(w.solved);
  if (t.solved === 0 || t.solved === 1) base.solved_with = String(t.solved);
  if (w.duration_min != null && w.duration_min !== "") base.duration_min_without = String(w.duration_min);
  if (t.duration_min != null && t.duration_min !== "") base.duration_min_with = String(t.duration_min);
  if (w.turns != null && w.turns !== "") base.turns_without = String(w.turns);
  if (t.turns != null && t.turns !== "") base.turns_with = String(t.turns);
  return base;
}

function csvEscape(v) {
  const s = String(v ?? "");
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function main() {
  if (!fs.existsSync(REPO_YAML)) fail(`missing ${REPO_YAML}`);
  const repos = parseRepoYaml(fs.readFileSync(REPO_YAML, "utf8"));
  if (!repos.length) fail("no repos in repo.yaml");

  fs.mkdirSync(RESULTS, { recursive: true });
  fs.mkdirSync(SESSIONS, { recursive: true });
  const prev = readCsvManual();
  const readiness = { generatedAt: new Date().toISOString(), repos: {} };
  const rows = [];

  const header = [
    "name",
    "issue",
    "sha",
    "ok_without",
    "warn_without",
    "missing_without",
    "ok_with",
    "warn_with",
    "missing_with",
    "pollution_without",
    "pollution_with",
    "solved_without",
    "solved_with",
    "duration_min_without",
    "duration_min_with",
    "turns_without",
    "turns_with",
    "files_without",
    "files_with",
    "lines_added_without",
    "lines_added_with",
    "lines_deleted_without",
    "lines_deleted_with",
    "notes",
  ];

  for (const entry of repos) {
    const withoutPath = path.join(SERVICE, `${entry.name}-without`);
    const withPath = path.join(SERVICE, `${entry.name}-with`);
    const metaPath = path.join(SERVICE, `${entry.name}.meta.json`);
    if (!fs.existsSync(withoutPath) || !fs.existsSync(withPath)) {
      fail(`missing clones for ${entry.name} — run node measurement-test/prepare.mjs first`);
    }
    const meta = fs.existsSync(metaPath)
      ? JSON.parse(fs.readFileSync(metaPath, "utf8"))
      : { sha: run("git", ["-C", withoutPath, "rev-parse", "HEAD"]) };

    console.log(`scanning ${entry.name}-without`);
    const cWithout = scanRepo(withoutPath);
    console.log(`scanning ${entry.name}-with`);
    const cWith = scanRepo(withPath);

    const pWithout = pollutionScore(withoutPath);
    const pWith = pollutionScore(withPath);
    const dWithout = sessionDiffStats(withoutPath);
    const dWith = sessionDiffStats(withPath);
    const manual = mergeManual(entry.name, prev);

    // Ensure session template exists for this repo
    const sessionPath = path.join(SESSIONS, `${entry.name}.json`);
    if (!fs.existsSync(sessionPath)) {
      const template = {
        name: entry.name,
        issue: entry.issue,
        without: {
          duration_min: null,
          turns: null,
          solved: null,
          notes: "Fill after WITHOUT Agent chat. turns ≈ user+assistant messages or tool rounds.",
        },
        with: {
          duration_min: null,
          turns: null,
          solved: null,
          notes: "Fill after WITH /scan+/build then solve chat.",
        },
      };
      fs.writeFileSync(sessionPath, JSON.stringify(template, null, 2) + "\n");
      console.log(`  created session log template → measurement-test/results/sessions/${entry.name}.json`);
    }

    readiness.repos[entry.name] = {
      sha: meta.sha,
      issue: entry.issue,
      without: { ...cWithout, ...dWithout, pollution: pWithout },
      with: { ...cWith, ...dWith, pollution: pWith },
      session: manual,
    };

    rows.push({
      name: entry.name,
      issue: entry.issue,
      sha: meta.sha,
      ok_without: cWithout.ok,
      warn_without: cWithout.warn,
      missing_without: cWithout.missing,
      ok_with: cWith.ok,
      warn_with: cWith.warn,
      missing_with: cWith.missing,
      pollution_without: pWithout.pollution,
      pollution_with: pWith.pollution,
      solved_without: manual.solved_without ?? "",
      solved_with: manual.solved_with ?? "",
      duration_min_without: manual.duration_min_without ?? "",
      duration_min_with: manual.duration_min_with ?? "",
      turns_without: manual.turns_without ?? "",
      turns_with: manual.turns_with ?? "",
      files_without: dWithout.files_changed,
      files_with: dWith.files_changed,
      lines_added_without: dWithout.lines_added,
      lines_added_with: dWith.lines_added,
      lines_deleted_without: dWithout.lines_deleted,
      lines_deleted_with: dWith.lines_deleted,
      notes: [
        pWithout.paths.length ? `without_pollution=${pWithout.paths.join("|")}` : "",
        pWith.paths.length ? `with_pollution=${pWith.paths.join("|")}` : "",
      ]
        .filter(Boolean)
        .join("; "),
    });

    console.log(
      `  missing: ${cWithout.missing}→${cWith.missing} | files: ${dWithout.files_changed}/${dWith.files_changed} | pollution: ${pWithout.pollution}/${pWith.pollution}`,
    );
  }

  fs.writeFileSync(path.join(RESULTS, "readiness.json"), JSON.stringify(readiness, null, 2) + "\n");

  const csv =
    [
      header.join(","),
      ...rows.map((r) => header.map((h) => csvEscape(r[h])).join(",")),
    ].join("\n") + "\n";
  fs.writeFileSync(SUMMARY, csv);

  console.log(`wrote measurement-test/results/readiness.json`);
  console.log(`wrote measurement-test/results/summary.csv`);
  console.log(`Fill measurement-test/results/sessions/<name>.json (duration_min, turns, solved), then re-run score.`);
}

main();
