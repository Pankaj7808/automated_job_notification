// The interactive bot (§6 v3). An always-on process that long-polls Telegram for:
//   • button taps      → "✅ Mark applied" records the apply + repaints the card
//   • slash commands    → /start, /rescan (scan now), /applied (your apply list)
//
// Run it:  npm run bot     (keep it running)
//
// Concurrency note: the store is reloaded per operation rather than held in
// memory, so a /rescan (which loads + writes the store internally) can never
// clobber an "applied" write, and vice-versa. Telegram serializes updates here.

import { loadStore } from './store.js';
import { scanMatches } from './index.js';
import { sendDigest } from './notify/telegram.js';

const API = 'https://api.telegram.org';
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;

if (!TOKEN) {
  console.error('✗ TELEGRAM_BOT_TOKEN missing. Run with: npm run bot');
  process.exit(1);
}

let offset = 0;
let scanning = false;
const recentRescans = new Map();
const RESCAN_COOLDOWN_MS = 60_000;

await registerCommands();
console.log('🤖 Job Radar bot is up — listening for taps & commands. (Ctrl-C to stop)');

while (true) {
  let updates = [];
  try {
    updates = await call('getUpdates', {
      offset,
      timeout: 30, // long poll
      allowed_updates: ['callback_query', 'message'],
    });
  } catch (err) {
    console.error('poll error:', err.message);
    await sleep(3000);
    continue;
  }

  for (const u of updates) {
    offset = u.update_id + 1;
    try {
      if (u.callback_query) await onCallback(u.callback_query);
      else if (u.message?.text) await onCommand(u.message);
    } catch (err) {
      console.error('handler error:', err.message);
    }
  }
}

// ── slash commands ───────────────────────────────────────────────────────────

async function onCommand(msg) {
  const chatId = msg.chat.id;
  const cmd = msg.text.trim().split(/\s+/)[0].toLowerCase().replace(/@.*$/, '');

  if (cmd === '/start' || cmd === '/help') return cmdStart(chatId);
  if (cmd === '/rescan') return cmdRescan(chatId, msg.from);
  if (cmd === '/applied') return cmdApplied(chatId, msg.from);
  // ignore anything else quietly
}

function cmdStart(chatId) {
  return sendTo(
    chatId,
    [
      '📡 <b>Job Radar</b> — your personal job-intelligence bot.',
      '',
      'I watch company hiring pages and ping you the moment a matching role appears, ranked by fit.',
      '',
      '<b>Commands</b>',
      '/rescan — scan all sources right now',
      '/applied — your applied-jobs list',
      '/help — this message',
      '',
      'On each job card, tap <b>✅ Mark applied</b> to track it.',
    ].join('\n'),
  );
}

// Per-user scan: results go ONLY to whoever ran /rescan, gated by their own
// seen set so repeat scans don't repeat roles. Never touches the group state.
async function cmdRescan(chatId, from) {
  const last = recentRescans.get(String(chatId)) ?? 0;
  const age = Date.now() - last;
  if (age < RESCAN_COOLDOWN_MS) {
    const wait = Math.ceil((RESCAN_COOLDOWN_MS - age) / 1000);
    return sendTo(chatId, `⏳ I just handled /rescan here. Try again in ${wait}s.`);
  }
  if (scanning) {
    return sendTo(chatId, '⏳ A scan is already running — hang on…');
  }
  recentRescans.set(String(chatId), Date.now());
  scanning = true;
  await sendTo(chatId, '🔄 Scanning all sources now…');
  const t0 = Date.now();
  try {
    const { passing, survivors, failures, profile } = await scanMatches();

    const store = await loadStore();
    const allFresh = store.freshForUser(from.id, passing);
    const notifyMax = profile?.notifyMax ?? 15;
    const fresh = allFresh.slice(0, notifyMax);
    const held = allFresh.length - fresh.length;

    if (fresh.length) {
      await sendDigest(fresh, { to: [String(chatId)], header: 'fresh' });
      await store.commitForUser(from.id, fresh);
    }

    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    const msg = fresh.length
      ? `✅ Scan done in ${secs}s — sent you <b>${fresh.length}</b> fresh role${fresh.length > 1 ? 's' : ''} above. 👆` +
        (held > 0 ? `\n(${held} more held — run /rescan again to see them.)` : '')
      : `✅ Scan done in ${secs}s — no new roles for you right now. ` +
        `(${survivors} cleared filters; you've already seen the matches.)`;
    const warn = failures?.length ? `\n⚠️ ${failures.length} source(s) failed.` : '';
    await sendTo(chatId, msg + warn);
  } catch (err) {
    await sendTo(chatId, `❌ Scan failed: ${esc(err.message)}`);
  } finally {
    scanning = false;
  }
}

// Applied list, grouped by date (newest first), company + role under each day.
async function cmdApplied(chatId, from) {
  const store = await loadStore();
  const list = store.appliedFor(from.id);
  if (!list.length) {
    return sendTo(
      chatId,
      "You haven't marked any jobs applied yet. Tap <b>✅ Mark applied</b> on a card to start tracking.",
    );
  }

  // group by IST calendar day
  const groups = new Map(); // dayLabel → { ts, items: [] }
  for (const a of list) {
    const d = new Date(a.appliedAt);
    const day = d.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }); // DD/MM/YYYY
    if (!groups.has(day)) groups.set(day, { ts: d.getTime(), items: [] });
    const g = groups.get(day);
    g.ts = Math.max(g.ts, d.getTime());
    g.items.push(a);
  }

  const sortedDays = [...groups.entries()].sort((a, b) => b[1].ts - a[1].ts);
  const blocks = sortedDays.map(([day, g]) => {
    const rows = g.items
      .map((a) => {
        const title = a.title ? ` — ${esc(a.title)}` : '';
        return `• <b>${esc(a.company ?? 'Unknown')}</b>${title}`;
      })
      .join('\n');
    return `📅 <b>${day}</b>\n${rows}`;
  });

  await sendTo(
    chatId,
    `✅ <b>You've applied for ${list.length} role${list.length > 1 ? 's' : ''}:</b>\n\n` +
      blocks.join('\n\n'),
  );
}

// ── button taps ──────────────────────────────────────────────────────────────

async function onCallback(cq) {
  const data = cq.data ?? '';
  if (data === 'noop') return answer(cq.id, 'Already marked ✅');
  if (!data.startsWith('ap:')) return answer(cq.id, '');

  const key = data.slice(3);
  const by = cq.from?.id;
  const byName = cq.from?.first_name ?? cq.from?.username ?? 'someone';

  const store = await loadStore();
  const isNew = await store.markApplied({ key, by, byName });
  await answer(cq.id, isNew ? '✅ Marked as applied!' : 'Already marked ✅');
  await repaintApplied(store, cq.message, key, byName);

  console.log(
    `${isNew ? '✅' : '↻'} ${byName} (${by}) applied → ${key} ` +
      `[total applied: ${store.appliedCount()}]`,
  );
}

// Rewrite the card to its "applied" look (the visual change) + disable the button.
async function repaintApplied(store, message, key, byName) {
  if (!message) return;
  const h = store.get(key);
  const text = [
    `✅ <b>APPLIED</b> · <i>${esc(byName)}</i>`,
    `🏢 ${esc(h?.company ?? '')}`,
    `<s>${esc(h?.title ?? message.text ?? 'this role')}</s>`,
    h?.score != null ? `score ${h.score} / 100` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const rows = (message.reply_markup?.inline_keyboard ?? []).map((row) =>
    row.map((btn) =>
      typeof btn.callback_data === 'string' && btn.callback_data.startsWith('ap:')
        ? { text: `✅ Applied by ${byName}`, callback_data: 'noop' }
        : btn,
    ),
  );

  try {
    await call('editMessageText', {
      chat_id: message.chat.id,
      message_id: message.message_id,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: rows },
    });
  } catch (err) {
    console.error('   (could not edit message:', err.message + ')');
  }
}

// ── Bot API helpers ──────────────────────────────────────────────────────────

function registerCommands() {
  return call('setMyCommands', {
    commands: [
      { command: 'rescan', description: 'Scan all sources right now' },
      { command: 'applied', description: 'Your applied-jobs list' },
      { command: 'help', description: 'What this bot does' },
    ],
  }).catch(() => {});
}

function sendTo(chat_id, text) {
  return call('sendMessage', {
    chat_id,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  }).catch((err) => console.error('send error:', err.message));
}

function answer(id, text) {
  return call('answerCallbackQuery', { callback_query_id: id, text }).catch(() => {});
}

async function call(method, body) {
  const res = await fetch(`${API}/bot${TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const out = await res.json();
  if (!out.ok) throw new Error(`${method}: ${out.description}`);
  return out.result;
}

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Function declaration (hoisted) so the top-level poll loop can use it in its
// error handler before this line is reached — a const arrow would be in the TDZ.
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
