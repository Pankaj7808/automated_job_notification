// SmartRecruiters — api.smartrecruiters.com/v1/companies/{token}/postings
// Paginated (offset/limit). The listing endpoint is light; the full description
// lives behind a per-posting fetch, so we only pull it for filter survivors (§4).
// Here we attach a `fetchDetail` thunk and let the orchestrator decide.

import { getJSON, stripHtml } from '../util/http.js';
import { makeJob, looksRemote } from '../normalize.js';

const LIMIT = 100;
const SAFETY_CAP = 2000; // never let a hostile/buggy API spin forever

export async function fetchSmartRecruiters({ name, token }) {
  const base = `https://api.smartrecruiters.com/v1/companies/${token}/postings`;
  const out = [];

  for (let offset = 0; offset <= SAFETY_CAP; offset += LIMIT) {
    const page = await getJSON(`${base}?offset=${offset}&limit=${LIMIT}`);
    const items = page.content ?? [];
    out.push(...items);
    if (items.length < LIMIT) break; // last page
  }

  return out.map((p) => {
    const city = p.location?.city ?? '';
    const country = p.location?.country ?? '';
    const location = [city, country].filter(Boolean).join(', ');
    return makeJob({
      source: 'smartrecruiters',
      company: name,
      externalId: String(p.id ?? p.uuid ?? ''),
      title: p.name ?? '',
      location,
      remote: Boolean(p.location?.remote) || looksRemote(location),
      department: p.department?.label ?? p.function?.label ?? '',
      url:
        p.ref ??
        `https://jobs.smartrecruiters.com/${token}/${p.id}`,
      postedAt: p.releasedDate ?? p.createdOn ?? undefined,
      description: stripHtml(p.jobAd?.sections?.jobDescription?.text ?? ''),
      raw: p,
    });
  });
}
