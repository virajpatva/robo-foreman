# Measurement setup

Do this once on your machine before running the harness. Clones use **SSH**; issue text is pulled with **`gh`**.

## 1. Node.js

Robo Foreman needs Node ≥ 20.

```bash
node -v   # v20+
```

From the repo root:

```bash
npm install
npm test
```

## 2. SSH access to GitHub

`measurement-test/repo.yaml` uses SSH clone URLs (`git@github.com:owner/repo.git`).

```bash
ssh -T git@github.com
# expect: Hi <user>! You've successfully authenticated...
```

If that fails: [GitHub SSH key docs](https://docs.github.com/en/authentication/connecting-to-github-with-ssh).

## 3. Pulling issues (GitHub CLI preferred)

`prepare.mjs` writes the Agent prompt from the issue body.

**Preferred — `gh`:**

1. Install: [cli.github.com](https://cli.github.com/)
2. Log in:

```bash
gh auth login
gh auth status
```

3. Smoke-test:

```bash
gh issue view 38 --repo ashutoshkrris/invoice-now
```

**Fallback:** if `gh` is missing or not logged in, prepare uses the **public** GitHub HTTP API via `curl` (works for public issues only; rate-limited).

## 4. Install Robo Foreman (WITH arm only)

You need the plugin available in Cursor so `/scan`, `/build`, and `/contribute` appear in the Agent slash menu.

```bash
# from this repo root
ln -sfn "$(pwd)" ~/.cursor/plugins/local/robo-foreman
```

Then in Cursor: **Developer: Reload Window**. Confirm `/scan` `/build` `/contribute` under Agent `/`.

If Cursor rejects the symlink:

```bash
rsync -a --delete \
  --exclude='.git' --exclude='node_modules' --exclude='measurement-test/service' \
  ./ ~/.cursor/plugins/local/robo-foreman/
```

Reload again after copying.

**WITHOUT sessions:** do not run `/scan`, `/build`, or `/contribute`. Plain Agent + the generated prompt only.

**WITH sessions:** **`/scan` → `/build`** first (installs rules / AGENTS.md / hooks / …). Then solve the frozen issue with the prompt **or** `/contribute`.  
`/contribute` alone does **not** run `/build`.

## 5. Quick verify

```bash
test -e ~/.cursor/plugins/local/robo-foreman && echo "plugin linked"
gh auth status
ssh -T git@github.com
node measurement-test/prepare.mjs   # clones into measurement-test/service/ (gitignored)
```

Next: follow [README.md](./README.md) for WITHOUT vs WITH measurement and publishing `measurement-test/results/`.
