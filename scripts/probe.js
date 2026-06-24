// probe.js — verify candidate ATS boards against the live APIs.
//
// Input : scripts/candidates.json  → [{ name, ats, token, tier? }]
// Output: scripts/verified.json     → only candidates whose board returns jobs,
//         enriched with { jobs, indiaJobs }.
//         Also prints a per-tier summary.
//
// "Verified" = the ATS endpoint responds 200 with a non-empty job list.
// indiaJobs = jobs whose location text matches an India hint (rough, just a signal).
//
// Run: node scripts/probe.js            (verifies candidates.json)
//      node scripts/probe.js --variants (also tries token spelling variants)

import { readFileSync, writeFileSync } from 'node:fs';

const CANDIDATES = new URL('./candidates.json', import.meta.url);
const OUT = new URL('./verified.json', import.meta.url);
const TRY_VARIANTS = process.argv.includes('--variants');
const CONCURRENCY = 8;
const TIMEOUT_MS = 12000;

const INDIA = /(india|bengaluru|bangalore|mumbai|pune|hyderabad|delhi|gurgaon|gurugram|noida|chennai|kolkata|ahmedabad|jaipur)/i;

const URLS = {
  greenhouse: (t) => `https://boards-api.greenhouse.io/v1/boards/${t}/jobs?content=false`,
  lever: (t) => `https://api.lever.co/v0/postings/${t}?mode=json`,
  ashby: (t) => `https://api.ashbyhq.com/posting-api/job-board/${t}`,
  smartrecruiters: (t) => `https://api.smartrecruiters.com/v1/companies/${t}/postings?limit=100`,
};

// Pull a normalized [{ location }] list out of each ATS's shape.
function extract(ats, data) {
  if (ats === 'greenhouse') return (data.jobs ?? []).map((j) => j.location?.name ?? '');
  if (ats === 'lever') return Array.isArray(data) ? data.map((p) => p.categories?.location ?? '') : [];
  if (ats === 'ashby') return (data.jobs ?? []).map((j) => j.location ?? j.locationName ?? '');
  if (ats === 'smartrecruiters')
    return (data.content ?? []).map((p) => p.location?.city ?? p.location?.country ?? '');
  return [];
}

async function getJSON(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'user-agent': 'job-radar-probe/1.0' },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

function variants(token) {
  const base = token.toLowerCase();
  const set = new Set([
    token,
    base,
    base.replace(/[\s._-]/g, ''),
    base.replace(/[\s_]/g, '-'),
    base.replace(/[\s-]/g, '_'),
  ]);
  return [...set];
}

async function probeOne(c) {
  const make = URLS[c.ats];
  if (!make) return { ...c, ok: false, reason: 'unknown-ats' };

  const tokens = TRY_VARIANTS ? variants(c.token) : [c.token];
  for (const token of tokens) {
    const data = await getJSON(make(token));
    if (!data) continue;
    const locs = extract(c.ats, data);
    if (locs.length === 0) continue;
    const indiaJobs = locs.filter((l) => INDIA.test(l)).length;
    return { ...c, token, ok: true, jobs: locs.length, indiaJobs };
  }
  return { ...c, ok: false, reason: 'no-jobs-or-404' };
}

// Simple concurrency pool.
async function run(items, worker, n) {
  const out = [];
  let i = 0;
  const workers = Array.from({ length: n }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

const candidates = JSON.parse(readFileSync(CANDIDATES, 'utf8'));
console.log(`Probing ${candidates.length} candidates (variants=${TRY_VARIANTS})…\n`);

const results = await run(
  candidates,
  async (c, idx) => {
    const r = await probeOne(c);
    const tag = r.ok ? `✓ ${String(r.jobs).padStart(4)} jobs (${r.indiaJobs} IN)` : `✗ ${r.reason}`;
    console.log(`[${idx + 1}/${candidates.length}] ${tag.padEnd(28)} ${c.ats}/${c.token}  ${c.name}`);
    return r;
  },
  CONCURRENCY,
);

const verified = results
  .filter((r) => r.ok)
  .map(({ ok, reason, ...keep }) => keep)
  .sort((a, b) => (a.tier ?? '').localeCompare(b.tier ?? '') || b.indiaJobs - a.indiaJobs);

writeFileSync(OUT, JSON.stringify(verified, null, 2) + '\n');

// Summary
const byTier = {};
for (const v of verified) {
  const k = v.tier ?? 'untiered';
  (byTier[k] ??= { companies: 0, withIndia: 0 }).companies++;
  if (v.indiaJobs > 0) byTier[k].withIndia++;
}
console.log(`\n── Verified ${verified.length}/${candidates.length} ──`);
for (const [tier, s] of Object.entries(byTier).sort())
  console.log(`  ${tier.padEnd(12)} ${s.companies} companies  (${s.withIndia} hiring in India now)`);
console.log(`\nWrote ${OUT.pathname}`);
