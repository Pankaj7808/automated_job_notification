// Lever — api.lever.co/v0/postings/{token}?mode=json
// All-at-once: one call returns an array of postings with plain-text descriptions.

import { getJSON } from '../util/http.js';
import { makeJob, looksRemote } from '../normalize.js';

export async function fetchLever({ name, token }) {
  const url = `https://api.lever.co/v0/postings/${token}?mode=json`;
  const postings = await getJSON(url);
  if (!Array.isArray(postings)) return [];

  return postings.map((p) => {
    const location = p.categories?.location ?? '';
    return makeJob({
      source: 'lever',
      company: name,
      externalId: String(p.id ?? ''),
      title: p.text ?? '',
      location,
      remote:
        looksRemote(location) ||
        /remote/i.test(p.workplaceType ?? '') ||
        p.workplaceType === 'remote',
      department: p.categories?.team ?? p.categories?.department ?? '',
      url: p.hostedUrl ?? p.applyUrl ?? '',
      postedAt: p.createdAt ? new Date(p.createdAt).toISOString() : undefined,
      description: p.descriptionPlain ?? stripLists(p),
      raw: p,
    });
  });
}

// Fallback: stitch Lever's structured "lists" into scoreable text.
function stripLists(p) {
  const lists = (p.lists ?? [])
    .map((l) => `${l.text}: ${l.content}`)
    .join(' ');
  return `${p.descriptionPlain ?? ''} ${lists}`
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
