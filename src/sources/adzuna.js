// Adzuna — the aggregator / "wide net" (§2c). Unlike the ATS adapters (which
// only see companies on that specific ATS), Adzuna aggregates across job boards,
// so it surfaces roles at ANY company — Google, Zepto, Solytics, small startups —
// regardless of what hiring software they use.
//
// Free keys: register at https://developer.adzuna.com → app_id + app_key.
// Set ADZUNA_APP_ID and ADZUNA_APP_KEY in .env. Without them this adapter is a
// no-op (per-source isolation logs it and the rest of the run continues).
//
// Pagination model C (page-number): increment until a page isn't full (§2 deep).

import { getJSON, stripHtml } from '../util/http.js';
import { makeJob, looksRemote } from '../normalize.js';

const COUNTRY = process.env.ADZUNA_COUNTRY ?? 'in'; // India
const PER_PAGE = 50;
const MAX_PAGES = 5; // safety cap — never loop forever

export async function fetchAdzuna(cfg = {}) {
  const appId = process.env.ADZUNA_APP_ID;
  const appKey = process.env.ADZUNA_APP_KEY;
  if (!appId || !appKey) {
    throw new Error('ADZUNA_APP_ID / ADZUNA_APP_KEY not set (skipping aggregator)');
  }

  const { query = 'software engineer', where = 'India', maxDaysOld = 15 } = cfg;
  const out = [];

  for (let page = 1; page <= MAX_PAGES; page++) {
    const url =
      `https://api.adzuna.com/v1/api/jobs/${COUNTRY}/search/${page}` +
      `?app_id=${appId}&app_key=${appKey}` +
      `&results_per_page=${PER_PAGE}` +
      `&what=${encodeURIComponent(query)}` +
      `&where=${encodeURIComponent(where)}` +
      `&max_days_old=${maxDaysOld}` +
      `&sort_by=date` +
      `&content-type=application/json`;

    const data = await getJSON(url);
    const items = data.results ?? [];
    out.push(...items);
    if (items.length < PER_PAGE) break; // last page
  }

  return out.map((j) => {
    const location = j.location?.display_name ?? '';
    return makeJob({
      source: 'adzuna',
      company: j.company?.display_name?.trim() || 'Unknown',
      externalId: String(j.id ?? ''),
      title: stripHtml(j.title ?? ''),
      location,
      remote: looksRemote(location) || looksRemote(j.title ?? ''),
      department: j.category?.label ?? '',
      url: j.redirect_url ?? '',
      postedAt: j.created ?? undefined,
      description: stripHtml(j.description ?? ''),
      raw: j,
    });
  });
}
