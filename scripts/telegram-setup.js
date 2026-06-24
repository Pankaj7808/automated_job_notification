// Telegram setup helper. Two jobs:
//
//   node scripts/telegram-setup.js id          → find your chat id (after you DM the bot)
//   node scripts/telegram-setup.js test         → send a test message to TELEGRAM_CHAT_ID
//
// Token comes from TELEGRAM_BOT_TOKEN (env or --env-file=.env). You can also pass
// the token/chat as args:  node scripts/telegram-setup.js id <token>
//
// Run with:  node --env-file=.env scripts/telegram-setup.js id

const API = 'https://api.telegram.org';
const [, , cmd = 'id', argToken, argChat] = process.argv;

const token = argToken || process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error(
    '✗ No bot token. Set TELEGRAM_BOT_TOKEN in .env (then use --env-file=.env)\n' +
      '  or pass it: node scripts/telegram-setup.js id <token>',
  );
  process.exit(1);
}

if (cmd === 'id') await findChatId();
else if (cmd === 'test') await sendTest();
else {
  console.error(`Unknown command "${cmd}". Use: id | test`);
  process.exit(1);
}

// ── find your chat id from recent messages to the bot ────────────────────────
async function findChatId() {
  const me = await call('getMe');
  console.log(`🤖 Bot: @${me.username} (${me.first_name})\n`);

  const updates = await call('getUpdates');
  if (!updates.length) {
    console.log('No messages yet. Do this, then re-run:');
    console.log(`  1. Open Telegram → search @${me.username}`);
    console.log('  2. Press Start (or send it any message like "hi")');
    console.log('  3. node --env-file=.env scripts/telegram-setup.js id');
    return;
  }

  const chats = new Map();
  for (const u of updates) {
    const c = u.message?.chat ?? u.channel_post?.chat;
    if (c) chats.set(c.id, c);
  }

  console.log('Found chat id(s) — put the right one in .env as TELEGRAM_CHAT_ID:\n');
  for (const c of chats.values()) {
    const who =
      c.type === 'private'
        ? `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || c.username
        : c.title;
    console.log(`  TELEGRAM_CHAT_ID=${c.id}    (${c.type}: ${who})`);
  }
}

// ── send a test message to confirm everything is wired ───────────────────────
async function sendTest() {
  // TELEGRAM_CHAT_ID may be a comma/space separated list — broadcast to each.
  const ids = (argChat || process.env.TELEGRAM_CHAT_ID || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!ids.length) {
    console.error('✗ No chat id. Set TELEGRAM_CHAT_ID in .env or pass it as an arg.');
    process.exit(1);
  }
  for (const chat_id of ids) {
    const ok = await trySend(chat_id, {
      chat_id,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      text:
        '📡 <b>Job Radar</b> is connected.\n\nIf you can read this, your bot token and chat id are correct. 🎯',
    });
    console.log(`${ok ? '✅ sent to' : '❌ failed for'} ${chat_id}`);
  }
}

// Send to one chat; return false (don't exit) so one bad id can't block the rest.
async function trySend(chat_id, body) {
  const res = await fetch(`${API}/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ ok: false }));
  if (!data.ok) console.error(`   ${chat_id}: ${data.description ?? res.status}`);
  return data.ok;
}

// ── thin Bot API wrapper ─────────────────────────────────────────────────────
async function call(method, body) {
  const res = await fetch(`${API}/bot${token}/${method}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!data.ok) {
    console.error(`✗ Telegram API error on ${method}: ${data.description}`);
    process.exit(1);
  }
  return data.result;
}
