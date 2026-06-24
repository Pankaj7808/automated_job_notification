// The push layer (§6) — rich, tappable cards.
//
// Each job is sent as its own message with an inline keyboard (real buttons),
// which reads far better than cramped text links:
//
//   🟢 Software Engineer (Fullstack)
//   🏢 Postman   📍 Bengaluru, India
//   ▰▰▰▰▰▰▰░░░  70 / 100
//   🧩 react · node · typescript
//   🕒 Posted 2d ago · greenhouse
//   [ 🚀 Apply ]   [ 🔗 Find referral ]
//
// Needs env: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.

const API = 'https://api.telegram.org';
const MAX_CARDS = 30; // safety cap; the orchestrator already limits via notifyMax

/** Recipients — TELEGRAM_CHAT_ID may be a comma/space separated list. */
export function chatIds() {
  return (process.env.TELEGRAM_CHAT_ID ?? '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function telegramConfigured() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && chatIds().length);
}

/** Build a referral search link for a company (§7). */
export function referralLink(company, anchor = process.env.REFERRAL_ANCHOR ?? '') {
  const q = encodeURIComponent(`${company} ${anchor}`.trim());
  return `https://www.linkedin.com/search/results/people/?keywords=${q}`;
}

/**
 * Digest: a header, then one rich card per job, ranked by score.
 * `to` (optional) overrides recipients — pass [chatId] for a per-user /rescan;
 * default broadcasts to everyone in TELEGRAM_CHAT_ID.
 */
export async function sendDigest(jobs, { to, header = 'new' } = {}) {
  if (!jobs.length) return;
  const ranked = [...jobs].sort((a, b) => b.score - a.score);
  const shown = ranked.slice(0, MAX_CARDS);

  const plural = ranked.length === 1 ? 'match' : 'matches';
  await send(
    {
      text:
        `📡 <b>Job Radar</b> — <b>${ranked.length}</b> ${header} ${plural}\n` +
        `<i>ranked best-first · ${dateLabel()}</i>`,
    },
    to,
  );

  for (const j of shown) await send(jobCard(j), to);

  if (ranked.length > shown.length) {
    await send({ text: `…and <b>${ranked.length - shown.length}</b> more below the cut.` }, to);
  }
}

/** Instant high-urgency alert for a single role (§6 "apply first" edge). */
export async function sendAlert(j) {
  await send({ text: '⚡️ <b>Instant match — apply now</b>' });
  await send(jobCard(j));
}

// ── card builder ─────────────────────────────────────────────────────────────

function jobCard(j) {
  const tier = j.score >= 80 ? '🔴' : j.score >= 65 ? '🟢' : '🟡';
  const lines = [
    `${tier} <b>${esc(j.title)}</b>`,
    `🏢 ${esc(j.company)}${j.location ? `   📍 ${esc(j.location)}` : ''}`,
    `${bar(j.score)}  <b>${j.score}</b> / 100`,
  ];

  if (j.matched?.length) {
    lines.push(`🧩 ${esc(j.matched.slice(0, 6).join(' · '))}`);
  }

  const meta = [postedAgo(j.postedAt), j.remote ? 'remote' : null, j.source]
    .filter(Boolean)
    .join(' · ');
  if (meta) lines.push(`🕒 ${esc(meta)}`);

  return {
    text: lines.join('\n'),
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🚀 Apply', url: j.url },
          { text: '🔗 Find referral', url: referralLink(j.company) },
        ],
        // Callback button — handled by the always-on bot.js listener.
        [{ text: '✅ Mark applied', callback_data: `ap:${j.key}` }],
      ],
    },
  };
}

// 10-segment match bar, e.g. ▰▰▰▰▰▰▰░░░
function bar(score) {
  const filled = Math.max(0, Math.min(10, Math.round(score / 10)));
  return '▰'.repeat(filled) + '▱'.repeat(10 - filled);
}

function postedAgo(iso) {
  if (!iso) return '';
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms) || ms < 0) return '';
  const h = Math.floor(ms / 3.6e6);
  if (h < 1) return 'Posted just now';
  if (h < 24) return `Posted ${h}h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'Posted 1d ago' : `Posted ${d}d ago`;
}

function dateLabel() {
  return new Date().toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  });
}

// ── transport ────────────────────────────────────────────────────────────────

// Send one message to each recipient (defaults to the whole TELEGRAM_CHAT_ID
// list; pass `to` for a single user). A bad chat id logs and is skipped — it
// never aborts the rest of the digest.
async function send({ text, reply_markup }, to) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const recipients = to ?? chatIds();
  for (const chat_id of recipients) {
    const res = await fetch(`${API}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(reply_markup ? { reply_markup } : {}),
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.error(`⚠️  Telegram send to ${chat_id} failed: HTTP ${res.status} ${body}`);
    }
  }
}

function esc(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
