// The common Job schema + the dedup key. Every adapter produces a job via
// `makeJob`, so the rest of the pipeline never sees source-specific shapes.

import { createHash } from 'node:crypto';

/**
 * @typedef {Object} Job
 * @property {string}  source      which adapter ('greenhouse' | 'lever' | ...)
 * @property {string}  company
 * @property {string}  externalId  the ATS's own id (may be '')
 * @property {string}  title
 * @property {string}  location
 * @property {boolean} remote
 * @property {string}  department
 * @property {string}  url
 * @property {string=} postedAt    ISO 8601, or undefined if the source omits it
 * @property {string}  description plain-ish text for scoring
 * @property {object}  raw         original payload, kept for debugging
 * @property {string}  key         stable dedup key (computed)
 * @property {number=} score       attached later by the scoring engine
 */

/** Build a normalized Job and compute its dedup key in one place. */
export function makeJob(fields) {
  const job = {
    source: '',
    company: '',
    externalId: '',
    title: '',
    location: '',
    remote: false,
    department: '',
    url: '',
    postedAt: undefined,
    description: '',
    raw: {},
    ...fields,
  };
  job.key = dedupKey(job);
  return job;
}

/**
 * The most important field in the system. Idempotent notify depends on it.
 * Prefer the source's stable id; fall back to a content hash when absent.
 */
export function dedupKey(job) {
  if (job.externalId) {
    return `${job.source}:${slug(job.company)}:${job.externalId}`;
  }
  const basis = `${job.company}|${job.title}|${job.location}`.toLowerCase();
  return `${job.source}:${sha1(basis)}`;
}

function sha1(s) {
  return createHash('sha1').update(s).digest('hex').slice(0, 16);
}

function slug(s = '') {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Heuristic remote detection from a location string. */
export function looksRemote(location = '') {
  return /remote|anywhere|work from home|\bwfh\b/i.test(location);
}
