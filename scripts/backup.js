/**
 * Snapshot target files before Foreman writes; restore from latest backup.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { backupRoot, FOREMAN_DIR } from "./lib/paths.js";

/**
 * @param {string} repoRoot
 * @param {string[]} relativePaths — paths relative to repo root to snapshot
 * @param {{ label?: string }} [opts]
 * @returns {Promise<{ backupId: string, dir: string, saved: string[], missing: string[] }>}
 */
export async function createBackup(repoRoot, relativePaths, opts = {}) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupId = opts.label ? `${stamp}-${opts.label}` : stamp;
  const dir = path.join(backupRoot(repoRoot), backupId);
  await fs.mkdir(dir, { recursive: true });

  const saved = [];
  const missing = [];
  const manifest = [];

  for (const rel of relativePaths) {
    const src = path.join(repoRoot, rel);
    try {
      const stat = await fs.stat(src);
      if (stat.isDirectory()) {
        await copyDir(src, path.join(dir, rel));
      } else {
        await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
        await fs.copyFile(src, path.join(dir, rel));
      }
      saved.push(rel);
      manifest.push({ path: rel, kind: stat.isDirectory() ? "dir" : "file" });
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        missing.push(rel);
        manifest.push({ path: rel, kind: "missing" });
      } else {
        throw err;
      }
    }
  }

  await fs.writeFile(
    path.join(dir, "manifest.json"),
    JSON.stringify(
      {
        backupId,
        createdAt: new Date().toISOString(),
        paths: manifest,
        /** Filled by applyBuild after writes — restore only deletes these */
        createdPaths: [],
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  return { backupId, dir, saved, missing };
}

/**
 * Record which paths an apply actually created/wrote after this backup.
 * Restore uses this so undo cannot wipe unrelated prior-build files.
 * @param {string} backupDir
 * @param {string[]} createdPaths
 */
export async function recordBackupCreatedPaths(backupDir, createdPaths) {
  const manifestFile = path.join(backupDir, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
  manifest.createdPaths = [...new Set(createdPaths.filter(Boolean))];
  await fs.writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}

/**
 * List backups newest-first.
 * @param {string} repoRoot
 */
export async function listBackups(repoRoot) {
  const root = backupRoot(repoRoot);
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/**
 * Restore files from a backup id (default: latest).
 * Restores paths that existed in the backup.
 * For paths that were missing at backup time, only deletes them if they were
 * recorded in `createdPaths` (written by the apply that followed this backup).
 * This prevents contribute undo / old backups from wiping `/robo-foreman-build` files.
 * @param {string} repoRoot
 * @param {{ backupId?: string }} [opts]
 */
export async function restoreBackup(repoRoot, opts = {}) {
  const ids = await listBackups(repoRoot);
  if (!ids.length) {
    const err = new Error("No Foreman backups found under .foreman/backup/");
    err.code = "FOREMAN_NO_BACKUP";
    throw err;
  }
  const backupId = opts.backupId || ids[0];
  const dir = path.join(backupRoot(repoRoot), backupId);
  const manifestText = await fs.readFile(path.join(dir, "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestText);
  const createdPaths = new Set(manifest.createdPaths || []);
  const restored = [];
  const skipped = [];

  for (const entry of manifest.paths || []) {
    if (entry.kind === "missing") {
      // Only remove if this apply recorded creating that path (or a child of it)
      const shouldRemove =
        createdPaths.has(entry.path) ||
        [...createdPaths].some(
          (p) => p === entry.path || p.startsWith(`${entry.path.replace(/\/$/, "")}/`),
        );
      if (!shouldRemove) {
        skipped.push({ path: entry.path, action: "preserved-not-created-by-apply" });
        continue;
      }
      const target = path.join(repoRoot, entry.path);
      try {
        await fs.rm(target, { recursive: true, force: true });
        skipped.push({ path: entry.path, action: "removed-created" });
      } catch {
        skipped.push({ path: entry.path, action: "absent" });
      }
      continue;
    }
    const src = path.join(dir, entry.path);
    const dest = path.join(repoRoot, entry.path);
    if (entry.kind === "dir") {
      // Prefer file-level restore when createdPaths lists specific files under this dir —
      // avoid wiping sibling files from a later /build.
      const childCreated = [...createdPaths].filter(
        (p) => p.startsWith(`${entry.path.replace(/\/$/, "")}/`),
      );
      if (childCreated.length > 0 && createdPaths.size > 0) {
        // Only restore/replace files this apply touched; leave siblings alone
        for (const rel of childCreated) {
          const childSrc = path.join(dir, rel);
          const childDest = path.join(repoRoot, rel);
          try {
            await fs.access(childSrc);
            await fs.mkdir(path.dirname(childDest), { recursive: true });
            await fs.copyFile(childSrc, childDest);
            restored.push(rel);
          } catch {
            // Was created after backup (not in snapshot) — remove it
            await fs.rm(childDest, { recursive: true, force: true }).catch(() => {});
            skipped.push({ path: rel, action: "removed-created" });
          }
        }
        continue;
      }
      await fs.rm(dest, { recursive: true, force: true });
      await copyDir(src, dest);
    } else {
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(src, dest);
    }
    restored.push(entry.path);
  }

  return { backupId, restored, skipped };
}

async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const e of entries) {
    const from = path.join(src, e.name);
    const to = path.join(dest, e.name);
    if (e.isDirectory()) await copyDir(from, to);
    else await fs.copyFile(from, to);
  }
}

/**
 * Default paths /robo-foreman-build snapshots before mutating.
 */
export const DEFAULT_BACKUP_PATHS = [
  ".cursorrules",
  ".cursor/rules",
  ".cursor/mcp.json",
  ".cursor/hooks.json",
  ".cursor/hooks",
  "AGENTS.md",
  ".cursorignore",
  "mcp.json",
  "docs/PLANS",
];

export { FOREMAN_DIR };
