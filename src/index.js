// The orchestrator — the one-way pipeline from §1:
//   FETCH → NORMALIZE → DEDUP → FILTER+SCORE → NOTIFY → TRACK
//
// Run modes:
//   node src/index.js          full run (sends Telegram if configured)
//   node src/index.js --dry    fetch + score, print to console, send nothing,
//                              and DON'T persist seen (so you can re-run freely)

import { readFile } from 'node:fs/promises';
import { fetchCompany } from './sources/index.js';
import { compileFilters, hardFilter, softScore } from './score.js';
import { loadStore } from './store.js';
import {
  sendDigest,
  sendAlert,
  telegramConfigured,
  referralLink,
} from './notify/telegram.js';

const FETCH_CONCURRENCY = Number(process.env.FETCH_CONCURRENCY ?? 16);

async function loadJSON(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

/**
 * Run the full pipeline once. Used by both the CLI and the bot's /rescan.
 * Returns a summary so callers (e.g. the bot) can report counts.
 *   { sources, unique, survivors, passing, sent, instant, failures, ms }
 */
/**
 * FETCH → NORMALIZE → DEDUP → FILTER+SCORE, with NO notify and NO state writes.
 * Returns the ranked passing matches so any caller (group digest or a per-user
 * /rescan) can decide who to notify. Returns { passing, unique, survivors, failures, sources }.
 */
export async function scanMatches() {
  const profile = await loadJSON('profile.json');
  const companies = await loadJSON('companies.json');
  // Aggregators (Adzuna etc.) live in their own file so the company-builder
  // never clobbers them. Optional — missing file is fine.
  const aggregators = await loadJSON('aggregators.json').catch(() => []);
  const sources = [...companies, ...aggregators];
  const filters = compileFilters(profile);

  // ── FETCH (per-source isolation: one failure never kills the run) ──────────
  const failures = [];
  const all = [];
  await pool(sources, FETCH_CONCURRENCY, async (company) => {
    const { ok, jobs, error } = await fetchCompany(company);
    if (!ok) {
      failures.push(error);
      log(`  ✗ ${company.name} (${company.ats}): ${error}`);
      return;
    }
    log(`  ✓ ${company.name} (${company.ats}): ${jobs.length} postings`);
    all.push(...jobs);
  });

  // ── DEDUP within this run (same role from two sources) ─────────────────────
  // Two layers: exact dedup key, plus a content signature (company|title|location)
  // so the same role doesn't repeat across sources (ATS + Adzuna) or when an
  // aggregator re-lists it under different ids.
  const byKey = new Map();
  const sigs = new Set();
  for (const j of all) {
    if (byKey.has(j.key)) continue;
    const sig = `${j.company}|${j.title}|${j.location}`
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
    if (sigs.has(sig)) continue;
    sigs.add(sig);
    byKey.set(j.key, j);
  }
  const unique = [...byKey.values()];

  // ── FILTER + SCORE ─────────────────────────────────────────────────────────
  const survivors = [];
  for (const j of unique) {
    if (!hardFilter(j, filters).keep) continue;
    const { score, parts, matched } = softScore(j, profile);
    j.score = score;
    j.scoreParts = parts;
    j.matched = matched;
    survivors.push(j);
  }
  survivors.sort((a, b) => b.score - a.score);

  const threshold = profile.notifyThreshold ?? 50;
  const passing = survivors.filter((j) => j.score >= threshold);

  return { passing, unique: unique.length, survivors: survivors.length, failures, sources: sources.length, profile };
}

export async function runPipeline({ dry = false } = {}) {
  const DRY = dry;
  const t0 = Date.now();
  const store = await loadStore();

  log(`📡 Job Radar — ${store.size()} seen so far${DRY ? '  [DRY RUN]' : ''}`);

  const { passing, unique, survivors, failures, sources, profile } = await scanMatches();

  // ── DEDUP vs already-notified (the exactly-once gate) ──────────────────────
  const fresh = store.fresh(passing);

  log(
    `\n${unique} unique → ${survivors} cleared filters → ` +
      `${passing.length} ≥ ${profile.notifyThreshold ?? 50} → ${fresh.length} new to notify`,
  );

  const summary = {
    sources,
    unique,
    survivors,
    passing: passing.length,
    sent: 0,
    instant: 0,
    failures,
    ms: 0,
  };

  if (DRY) {
    printDigest(fresh);
    log(`\n[DRY RUN] nothing sent, nothing persisted. ${took(t0)}`);
    reportFailures(failures);
    return { ...summary, ms: Date.now() - t0 };
  }

  if (!fresh.length) {
    log('Nothing new to send.');
    reportFailures(failures);
    return { ...summary, ms: Date.now() - t0 };
  }

  // ── NOTIFY → then TRACK (persist seen only after a successful send, §5) ────
  if (!telegramConfigured()) {
    log('\n⚠️  Telegram not configured (set TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID).');
    log('    Printing digest instead; NOT marking as seen so you lose nothing.');
    printDigest(fresh);
    reportFailures(failures);
    return { ...summary, ms: Date.now() - t0 };
  }

  // Send only the top N per run; commit ONLY what we send so lower-ranked roles
  // resurface next run instead of being silently marked seen (drains a backlog
  // highest-score-first over a few runs).
  const notifyMax = profile.notifyMax ?? 15;
  const toSend = fresh.slice(0, notifyMax);

  // Instant alerts: high score at a target company → ping immediately.
  const instantFloor = profile.instantAlertScore ?? 80;
  const instant = toSend.filter((j) => j.score >= instantFloor);
  for (const j of instant) await sendAlert(j);

  await sendDigest(toSend);
  await store.commit(toSend); // claim only after the work is done
  const held = fresh.length - toSend.length;
  log(
    `\n✅ Sent ${toSend.length} match(es)${instant.length ? ` (${instant.length} instant)` : ''}` +
      `${held > 0 ? `, ${held} held for next run` : ''} and persisted. ${took(t0)}`,
  );
  reportFailures(failures);
  return {
    ...summary,
    sent: toSend.length,
    instant: instant.length,
    held,
    ms: Date.now() - t0,
  };
}

// ── console helpers ──────────────────────────────────────────────────────────

function printDigest(jobs) {
  if (!jobs.length) {
    log('\n(no new matches)');
    return;
  }
  log('\n──────── digest ────────');
  for (const j of jobs) {
    log(`\n[${j.score}] ${j.company} — ${j.title}`);
    log(`   ${j.location}${j.remote ? ' · remote' : ''} · ${j.source}`);
    log(`   ${j.url}`);
    log(`   referral: ${referralLink(j.company)}`);
    if (j.scoreParts) {
      const p = j.scoreParts;
      log(`   score: stack ${p.stack} · exp ${p.experience} · target ${p.target} · fresh ${p.freshness} · salary ${p.salary}`);
    }
  }
}

function reportFailures(failures) {
  if (failures.length) {
    log(`\n⚠️  ${failures.length} source(s) failed this run:`);
    for (const f of failures) log(`    - ${f}`);
  }
}

const log = (...a) => console.log(...a);
const took = (t0) => `(${((Date.now() - t0) / 1000).toFixed(1)}s)`;

async function pool(items, concurrency, worker) {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, concurrency) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        await worker(items[index], index);
      }
    }),
  );
}

// CLI entry — only run when invoked directly (not when imported by the bot).
const invokedDirectly =
  process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) {
  runPipeline({ dry: process.argv.includes('--dry') }).catch((err) => {
    console.error('FATAL:', err);
    process.exit(1);
  });
}
