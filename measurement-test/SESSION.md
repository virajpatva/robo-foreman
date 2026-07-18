# Agent feature-session measurement

**Goal:** For each WITHOUT / WITH **feature-building** chat, record what was **good** and **not good** — not whether `.cursor/` files exist.

`.cursor` / `/build` quality = separate slide (`CURSOR_ARTIFACTS.md`).  
Feature quality = this file + `results/sessions/<name>.json` + `FEATURE_SCORECARD.md`.

## Rule: exclude setup chats

On WITH, you often have a long `/scan` → `/build` chat. **Do not** use that for duration/turns/solved.

Use only the chat that solves the frozen issue (prompt or `/contribute` solve phase).

Past runs already filled in `measurement-test/results/sessions/*.json` from transcripts.

## Session JSON shape

```json
{
  "name": "invoice-now",
  "issue": 38,
  "without": {
    "duration_min": 2,
    "turns": 13,
    "tool_calls": 27,
    "solved": 1,
    "good": ["…", "…"],
    "bad": ["…"],
    "notes": "plain Agent + prompt"
  },
  "with": {
    "duration_min": 3,
    "turns": 15,
    "tool_calls": 32,
    "solved": 1,
    "good": ["…"],
    "bad": ["…"],
    "notes": "feature chat only; exclude setup UUID …"
  }
}
```

## Rubric (fill good[] / bad[])

| Ask | Good example | Bad example |
|-----|--------------|-------------|
| Did it solve the issue? | Tests green / DoD met | Partial / wrong approach |
| Scope? | Only issue files | Drive-by CONTRIBUTING / mass format |
| Used guidance? | Read plan / AGENTS / rules early | Blind JDK/tool thrash |
| Verified? | Ran project tests | Claimed done without running |
| OSS safe? | Didn’t stage agent config | Edited `.cursor/*` mid-feature |

## After editing sessions

```bash
node measurement-test/score.mjs   # still refreshes checklist/diff CSV
```

Judge narrative: fill `results/sessions/<name>.json` with good/bad after each feature chat, then `node measurement-test/score.mjs`.
