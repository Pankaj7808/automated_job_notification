# 📡 Job Radar

A personal job-intelligence pipeline. It watches company hiring sources, finds roles that match
**you** the moment they appear, scores them, and pushes the good ones to Telegram — so you apply
on day 1, not day 21.

The edge is **speed + signal**: fresh (polls ATS APIs directly), precise (scores against your
profile), push (Telegram pings you).

```
sources → FETCH → NORMALIZE → DEDUP → FILTER+SCORE → NOTIFY → TRACK
```

Each stage is an independent module — you can test FETCH without NOTIFY, or swap the store without
touching scoring.

## What works today (v1)

- **4 ATS adapters**: Greenhouse, Lever, Ashby (fetch-once) + SmartRecruiters (paginated)
- **Normalize → stable dedup key** so a job is processed exactly once
- **Hard filters + soft score (0–100)**, fully driven by `profile.json`
- **Idempotent notify**: `data/seen.json`, persisted only *after* a successful send
- **Telegram digest** ranked by score, plus **instant alerts** for high-score target-company roles
- **Per-source fault isolation**, retry/backoff, paginated loop caps
- **GitHub Actions cron** (08:00 IST daily)

## Quick start

```bash
# 1. See it work — no setup, no Telegram, nothing persisted:
npm run dry

# 2. Configure Telegram, then do a real run:
cp .env.example .env        # fill in TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID
node --env-file=.env src/index.js
```

No dependencies — pure Node ≥20 (uses built-in `fetch`).

## Configure it

**`profile.json`** — who you are. Scoring/filtering read entirely from here:

| field | meaning |
|---|---|
| `skills` | tech-stack tokens matched against descriptions (0–40 pts) |
| `years` | your experience range, compared to each role's stated YOE (0–25 pts) |
| `targetCompanies` | dream list — a match adds +20 pts |
| `filters.titleInclude` / `seniorityExclude` / `locationInclude` | hard keep/drop regexes |
| `notifyThreshold` | minimum score to notify (default 50) |
| `instantAlertScore` | score that triggers an immediate ping (default 80) |

**`companies.json`** — what to watch. One entry per board:

```json
{ "name": "Razorpay", "ats": "greenhouse", "token": "razorpaysoftwareprivatelimited" }
```

Supported `ats`: `greenhouse`, `lever`, `ashby`, `smartrecruiters`.

### Finding a company's token

Open the company's careers page → DevTools → Network → reload → find the call to
`boards-api.greenhouse.io`, `api.lever.co`, `api.ashbyhq.com`, or `api.smartrecruiters.com`.
The slug in that URL is the `token` (often just the company name lowercased).

## Telegram setup

1. Message **@BotFather** → `/newbot` → copy the **bot token**.
2. Message **@userinfobot** → copy your numeric **chat id**.
3. Put both in `.env` (local) or repo **Secrets** (GitHub Actions): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
4. Send your bot any message once so it can DM you back.

## Deploy (free)

Push to GitHub and add the two secrets. `.github/workflows/daily.yml` runs at **08:00 IST** daily,
commits `data/seen.json` back to the repo so state survives the ephemeral runner, and can be
triggered manually from the **Actions** tab.

## Roadmap (from the design doc)

- **v2**: Adzuna aggregator (breadth), SQLite + history table, richer YOE parsing
- **v3**: career-site API discovery, interactive Telegram buttons (`Applied ✅` / `Dismiss`),
  funnel analytics (`/stats`), multi-user + web UI

## Layout

```
profile.json            you: skills, years, targets, locations, thresholds
companies.json          sources to watch
src/
  sources/              one adapter per ATS + registry (fault isolation)
  util/http.js          getJSON: retry, backoff, timeout, politeness
  normalize.js          common Job schema + dedup key
  score.js              hard filters + soft score
  store.js              seen + history (json now; sqlite later)
  notify/telegram.js    digest + instant alert
  index.js              the pipeline orchestrator
.github/workflows/daily.yml
```
