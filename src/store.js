// State for exactly-once notify (§5) + the application funnel (§8).
// v1 = a JSON file: `keys` we've already notified, `history` of every notified
// job, and `applied` events recorded when someone taps "Mark applied".
//
// The cardinal rule for notify: persist `seen` ONLY after a successful send,
// so a failed notify never silently drops a job.
//
// v2 swaps this module for SQLite without touching callers.

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const DEFAULT_PATH = process.env.SEEN_PATH ?? 'data/seen.json';

export async function loadStore(path = DEFAULT_PATH) {
  let state = { keys: [], history: [], applied: [], userSeen: {} };
  try {
    const txt = await readFile(path, 'utf8');
    const parsed = JSON.parse(txt);
    state = {
      keys: parsed.keys ?? [],
      history: parsed.history ?? [],
      applied: parsed.applied ?? [],
      userSeen: parsed.userSeen ?? {},
    };
  } catch {
    // first run — no file yet
  }

  const seen = new Set(state.keys);
  const history = state.history;
  const applied = state.applied;
  const userSeen = state.userSeen; // { [userId]: [keys notified to that user] }
  // dedupe applied by (key + user) so a double-tap is idempotent
  const appliedSet = new Set(applied.map((a) => `${a.key}|${a.by}`));

  const save = () =>
    persist(path, { keys: [...seen], history, applied, userSeen });

  return {
    has: (key) => seen.has(key),
    /** filter a list of jobs down to those never notified before */
    fresh: (jobs) => jobs.filter((j) => !seen.has(j.key)),

    /** Mark jobs notified + append to history. Call AFTER a successful send. */
    async commit(jobs) {
      const now = new Date().toISOString();
      for (const j of jobs) {
        if (seen.has(j.key)) continue;
        seen.add(j.key);
        history.push({
          key: j.key,
          company: j.company,
          title: j.title,
          source: j.source,
          score: j.score ?? null,
          url: j.url,
          seenAt: now,
        });
      }
      await save();
    },

    /** Record an "applied" tap. Idempotent per (job, user). Returns false if dupe. */
    async markApplied({ key, by, byName }) {
      const dedup = `${key}|${by}`;
      if (appliedSet.has(dedup)) return false;
      appliedSet.add(dedup);
      const h = history.find((x) => x.key === key);
      applied.push({
        key,
        by,
        byName: byName ?? null,
        company: h?.company ?? null,
        title: h?.title ?? null,
        appliedAt: new Date().toISOString(),
      });
      await save();
      return true;
    },

    isApplied: (key, by) => appliedSet.has(`${key}|${by}`),

    /** All jobs a given user marked applied, newest first. */
    appliedFor: (by) =>
      applied
        .filter((a) => String(a.by) === String(by))
        .sort((x, y) => (x.appliedAt < y.appliedAt ? 1 : -1)),

    /** Look up the notified job by key (for rebuilding the card on apply). */
    get: (key) => history.find((x) => x.key === key) ?? null,

    // ── per-user notify gate (for on-demand /rescan) ──────────────────────────
    // A job is "new to user U" if U hasn't been sent it via /rescan AND the group
    // digest hasn't already broadcast it (globally seen → U received it there).
    freshForUser(by, jobs) {
      const mine = new Set(userSeen[String(by)] ?? []);
      return jobs.filter((j) => !mine.has(j.key) && !seen.has(j.key));
    },
    async commitForUser(by, jobs) {
      const id = String(by);
      const set = new Set(userSeen[id] ?? []);
      for (const j of jobs) set.add(j.key);
      userSeen[id] = [...set];
      await save();
    },

    size: () => seen.size,
    appliedCount: () => applied.length,
  };
}

// Atomic write: temp file + rename, so a crash mid-write can't corrupt state.
async function persist(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, path);
}
