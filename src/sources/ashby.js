// Ashby — api.ashbyhq.com/posting-api/job-board/{token}
// All-at-once. ?includeCompensation=true surfaces salary when the board exposes it.

import { getJSON, stripHtml } from '../util/http.js';
import { makeJob, looksRemote } from '../normalize.js';

export async function fetchAshby({ name, token }) {
  const url = `https://api.ashbyhq.com/posting-api/job-board/${token}?includeCompensation=true`;
  const data = await getJSON(url);
  const jobs = data.jobs ?? [];

  return jobs.map((j) => {
    const location = j.location ?? j.locationName ?? '';
    return makeJob({
      source: 'ashby',
      company: name,
      externalId: String(j.id ?? ''),
      title: j.title ?? '',
      location,
      remote: Boolean(j.isRemote) || looksRemote(location),
      department: j.department ?? j.team ?? '',
      url: j.jobUrl ?? j.applyUrl ?? '',
      postedAt: j.publishedAt ?? j.updatedAt ?? undefined,
      description: j.descriptionPlain ?? stripHtml(j.descriptionHtml ?? ''),
      raw: j,
    });
  });
}
