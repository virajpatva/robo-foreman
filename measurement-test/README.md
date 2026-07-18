# Measurement harness

Compare **WITHOUT** Robo Foreman vs **WITH** (plugin installed) on public repos in [`repo.yaml`](./repo.yaml).

**Command roles (important):**

| Command | What it does |
|---------|----------------|
| **`/scan`** | Read-only checklist of agent-readiness gaps |
| **`/build`** | Installs/repairs rules, AGENTS.md, hooks, MCP merge, `.cursorignore`, … |
| **`/contribute`** | OSS wizard: onboard → pick issue → solve → draft PR (**does not** replace `/build`) |

**WITH arm for measurement:** run **`/scan` → `/build`**, then solve the frozen issue (paste `<name>-prompt.md` **or** `/contribute` with that issue #).

Targets: **invoice-now** [#38](https://github.com/ashutoshkrris/invoice-now/issues/38), **tokenly** [#10](https://github.com/Sri-Akshat5/Tokenly/issues/10), **rosmarium** [#12](https://github.com/orchestrator-dev/rosmarium/issues/12).

## Prerequisites

Complete [SETUP.md](./SETUP.md) first (Node, SSH, `gh`, plugin link).

## Layout

| Path | Tracked? | Purpose |
|------|----------|---------|
| `repo.yaml` | yes | SSH URL + issue number |
| `prepare.mjs` | yes | Clone both arms, fetch issue → prompt, baseline scan |
| `score.mjs` | yes | Pollution + checklist → `results/` |
| `service/` | **no** (gitignored) | Working clones |
| `results/` | **yes** (publish) | Scores / session notes after you run measure |
| `results/sessions/` | **yes** | Per-repo good/bad session JSON (fill after runs) |

## Commands

```bash
# from repo root
node measurement-test/prepare.mjs          # clone + prompts + baseline readiness
node measurement-test/prepare.mjs --force  # wipe service/ entries and reclone

# after BOTH IDE agent sessions for a repo:
node measurement-test/score.mjs

# publish slide numbers
git add measurement-test/results
git commit -m "Publish measurement results"
```

## IDE checklist (per repo in yaml)

### A. WITHOUT plugin commands

1. Cursor → **File → Open Folder** → `measurement-test/service/<name>-without`
2. New Agent chat (same model you’ll use for WITH)
3. Paste contents of `measurement-test/service/<name>-prompt.md`
4. Timebox (e.g. 45 min). Note: solved? yes/no
5. Leave the working tree as-is for `score.mjs`
6. Do **not** run `/scan`, `/build`, or `/contribute`

### B. WITH plugin — `/scan` → `/build`, then solve

1. Confirm plugin installed ([SETUP.md](./SETUP.md))
2. Open `measurement-test/service/<name>-with`
3. Run **`/scan`** (answer prefs if asked)
4. Run **`/build`** → confirm the file list → apply (this is what closes most checklist gaps)
5. New Agent chat → solve the **frozen** issue:
   - Paste `measurement-test/service/<name>-prompt.md`, **or**
   - Run **`/contribute`** and pick issue **38** / **10** / **12** from yaml
6. Note: solved? yes/no

### C. Score + publish

```bash
node measurement-test/score.mjs
```

Fill `measurement-test/results/sessions/<name>.json` (duration, turns, solved) — see [SESSION.md](./SESSION.md) — then re-run `score.mjs`. Commit `measurement-test/results/`.

## Metrics

| Metric | Source |
|--------|--------|
| Checklist ok / warn / missing | `score.mjs` (after `/build` on WITH, gaps should drop a lot) |
| Issue solved | `sessions/<name>.json` → CSV |
| Pollution | `score.mjs` |
| Session duration / turns | `sessions/<name>.json` |
| Files / lines changed | Auto from git in `score.mjs` |

## Fairness

- Same commit SHA on `*-without` and `*-with`
- Same Cursor model
- New chat per arm for the **solve** step
- WITHOUT: never `/scan` `/build` `/contribute`
- WITH: always **`/build`** before measuring readiness; then same frozen issue

## Note on earlier runs

If WITH only used `/contribute` (no `/build`), checklist usually only gains **`docs/PLANS`**. Re-run WITH with `/scan` → `/build` for a fair “Agent-ready” delta, then `node measurement-test/score.mjs` again.
