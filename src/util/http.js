// Tiny HTTP layer. Every network call in the project goes through here so that
// retry, backoff, timeout and politeness are handled in exactly one place.

const UA =
  'job-radar/1.0 (+https://github.com/; personal job-intelligence poller)';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * fetch JSON with timeout + exponential backoff.
 * Throws after `retries` exhausted so the caller (per-source try/catch) can
 * isolate the failure and keep the rest of the run alive.
 */
export async function getJSON(url, opts = {}) {
  const {
    method = 'GET',
    body,
    headers = {},
    retries = 3,
    timeoutMs = 15000,
  } = opts;

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      const backoff = Math.min(500 * 2 ** (attempt - 1), 8000);
      await sleep(backoff);
    }

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        headers: {
          'User-Agent': UA,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: ac.signal,
      });

      // Retry transient server / rate-limit errors; fail fast on 4xx (except 429).
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status} for ${url}`);
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      // AbortError / network error → fall through to retry.
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error(`Failed to fetch ${url}`);
}

/** Strip HTML to plain-ish text for keyword scoring. Cheap, not a real parser. */
export function stripHtml(html = '') {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#?\w+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
