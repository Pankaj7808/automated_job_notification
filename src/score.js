// The scoring engine. Two stages:
//   1. hardFilter  — binary keep/drop (cheap; runs on every job)
//   2. softScore   — 0..100 ranking (only worth running on survivors)
// Everything is driven by profile.json so retuning never touches code.

/** Compile the regex filters once from the profile. */
export function compileFilters(profile) {
  const f = profile.filters ?? {};
  return {
    titleInclude: new RegExp(f.titleInclude ?? '.', 'i'),
    seniorityExclude: new RegExp(f.seniorityExclude ?? '(?!x)x', 'i'),
    locationInclude: new RegExp(f.locationInclude ?? '.', 'i'),
    acceptRemote: f.acceptRemote !== false,
    remoteForeignExclude: f.remoteForeignExclude
      ? new RegExp(f.remoteForeignExclude, 'i')
      : null,
    maxAgeDays: profile.maxAgeDays ?? null,
  };
}

/**
 * Stage 1 — hard filters. A job survives if its title matches include and does
 * NOT match the seniority exclude, and one of:
 *   - its location is in your target geography (locationInclude), or
 *   - it's remote AND not geo-restricted to a foreign market (the "CAN-Remote" trap).
 * Returns { keep, reason } so drops are explainable in logs.
 */
export function hardFilter(job, filters) {
  if (!filters.titleInclude.test(job.title)) {
    return { keep: false, reason: 'title-miss' };
  }
  if (filters.seniorityExclude.test(job.title)) {
    return { keep: false, reason: 'seniority' };
  }

  // Drop stale posts. Unknown postedAt is kept (don't penalize what we can't date).
  if (filters.maxAgeDays && job.postedAt) {
    const ageDays = (Date.now() - new Date(job.postedAt).getTime()) / 8.64e7;
    if (ageDays > filters.maxAgeDays) {
      return { keep: false, reason: 'stale' };
    }
  }

  const loc = job.location ?? '';
  if (filters.locationInclude.test(loc)) {
    return { keep: true, reason: 'pass' };
  }

  const isRemote = job.remote || /remote|anywhere|worldwide/i.test(loc);
  if (filters.acceptRemote && isRemote) {
    // Genuinely global remote is fine; remote-but-foreign-restricted is not.
    if (filters.remoteForeignExclude?.test(loc)) {
      return { keep: false, reason: 'remote-foreign' };
    }
    return { keep: true, reason: 'remote' };
  }

  return { keep: false, reason: 'location' };
}

/**
 * Stage 2 — soft score (0..100). Each signal adds points; tune in profile.json.
 *   tech-stack match  0..40
 *   experience match  0..25
 *   target company    +20
 *   freshness         0..10
 *   salary present    0..5
 */
export function softScore(job, profile) {
  const text = job.description || job.title;
  const matched = matchedSkills(text, profile.skills ?? []);
  const parts = {
    stack: stackScore(text, profile.skills ?? []),
    experience: experienceScore(text, profile.years ?? { min: 0, max: 99 }),
    target: targetScore(job.company, profile.targetCompanies ?? []),
    freshness: freshnessScore(job.postedAt),
    salary: salaryScore(job, profile.salaryFloor ?? 0),
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  return { score: Math.max(0, Math.min(100, total)), parts, matched };
}

// ── individual signals ──────────────────────────────────────────────────────

// Saturating: a realistic role mentions a handful of your skills, never all of
// them. ~5 distinct hits should max the signal — don't divide by your whole list.
const STACK_SATURATION = 5;

/** Which of your skills the description actually mentions (word-boundary safe). */
export function matchedSkills(text = '', mySkills = []) {
  if (!mySkills.length) return [];
  const t = text.toLowerCase();
  return mySkills.filter((s) => {
    const k = s.toLowerCase();
    // word-ish boundary so "go" doesn't match "google", "react" not "reaction"
    return new RegExp(`(^|[^a-z0-9+#.])${escapeRe(k)}([^a-z0-9+#]|$)`, 'i').test(t);
  });
}

export function stackScore(text = '', mySkills = []) {
  const hits = matchedSkills(text, mySkills).length;
  return Math.round(Math.min(1, hits / STACK_SATURATION) * 40);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Pull the YOE requirement out of a description; null when unstated. */
export function requiredYears(text = '') {
  const m = text.match(/(\d+)\s*(?:\+|to|-|–)?\s*(\d+)?\s*\+?\s*years?/i);
  if (!m) return null;
  return { min: +m[1], max: m[2] ? +m[2] : +m[1], plus: /\+/.test(m[0]) };
}

export function experienceScore(text, mine) {
  const req = requiredYears(text);
  if (!req) return 15; // unstated → mild positive, don't penalize
  // Your range overlaps [min-1, max+1] → strong match.
  const lo = req.min - 1;
  const hi = (req.plus ? req.min + 4 : req.max) + 1;
  const overlap = mine.max >= lo && mine.min <= hi;
  if (overlap) return 25;
  // Asking for clearly more than you have → penalize hard.
  if (req.min > mine.max + 1) return 0;
  return 10;
}

export function targetScore(company = '', targets = []) {
  const c = company.toLowerCase();
  return targets.some((t) => c.includes(t.toLowerCase())) ? 20 : 0;
}

export function freshnessScore(postedAt) {
  if (!postedAt) return 3; // unknown age → small benefit of the doubt
  const ageMs = Date.now() - new Date(postedAt).getTime();
  if (Number.isNaN(ageMs)) return 3;
  const hours = ageMs / 3.6e6;
  if (hours <= 24) return 10;
  if (hours <= 72) return 7;
  if (hours <= 168) return 4;
  return 1;
}

export function salaryScore(job, floor) {
  if (!floor) return 0;
  const comp =
    job.raw?.compensation ??
    job.raw?.salaryRange ??
    job.raw?.compensationTierSummary;
  if (!comp) return 0;
  const nums = String(JSON.stringify(comp)).match(/\d[\d,]{3,}/g);
  if (!nums) return 0;
  const max = Math.max(...nums.map((n) => +n.replace(/,/g, '')));
  return max >= floor ? 5 : 0;
}
