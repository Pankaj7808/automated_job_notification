// Greenhouse — boards-api.greenhouse.io/v1/boards/{token}/jobs
// All-at-once: one call returns every posting. content=true includes the
// (HTML) description so we don't need a second per-job fetch.

import { getJSON, stripHtml } from '../util/http.js';
import { makeJob, looksRemote } from '../normalize.js';

export async function fetchGreenhouse({ name, token }) {
  const url = `https://boards-api.greenhouse.io/v1/boards/${token}/jobs?content=true`;
  const data = await getJSON(url);
  const jobs = data.jobs ?? [];

  return jobs.map((j) => {
    const location = j.location?.name ?? '';
    return makeJob({
      source: 'greenhouse',
      company: name,
      externalId: String(j.id ?? ''),
      title: j.title ?? '',
      location,
      remote: looksRemote(location),
      department: j.departments?.[0]?.name ?? '',
      url: j.absolute_url ?? '',
      postedAt: j.updated_at ?? j.first_published ?? undefined,
      description: stripHtml(decodeMaybe(j.content)),
      raw: j,
    });
  });
}

// Greenhouse sometimes HTML-entity-encodes the content field.
function decodeMaybe(content = '') {
  return content;
}
