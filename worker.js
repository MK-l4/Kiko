// VPN-бот для Cloudflare Workers + D1. Без npm-зависимостей.

// ════════════ НАСТРОЙКИ ════════════
const STAR_RUB = 1.5;
const MIN_TOPUP = 5, MAX_TOPUP = 10000;
const TOPUP_PRESETS = [5, 15, 50, 100, 250, 500];
const REF_PERCENT = 5;
const TRIAL_DAYS = 1, TRIAL_GB = 3, TRIAL_DEVICES = 1;
const TARIFFS = {
  m1: { title: '1 месяц', rub: 5, days: 30, gb: 50, devices: 5 },
  m3: { title: '3 месяца', rub: 15, days: 90, gb: 200, devices: 10 },
};
const SUPPORT_REASONS = ['Не работает VPN', 'Проблема с оплатой', 'Вопрос по тарифу', 'Не приходит ключ', 'Другая причина'];
const PRIVACY_URL = 'https://example.com/privacy';
const TERMS_URL = 'https://example.com/terms';
const DIFFS = {
  easy: { title: '🟢 Лёгкая', cap: 1 },
  medium: { title: '🟡 Средняя', cap: 2 },
  hard: { title: '🟠 Сложная', cap: 4 },
  hardcore: { title: '🔴 Хардкор', cap: 5 },
};
const AD_PACKAGES = {
  a100: { title: '100 человек', people: 100, stars: 50 },
  a500: { title: '500 человек', people: 500, stars: 200 },
  a1000: { title: '1000 человек', people: 1000, stars: 350 },
  aall: { title: 'Все пользователи', people: 0, stars: 600 },
};
const AUD_NAMES = { all: 'всем', sub: 'с подпиской', nosub: 'без подписки' };

// ════════════ Утилиты ════════════
const now = () => Math.floor(Date.now() / 1000);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (x) => String(Math.round(Number(x) * 100) / 100);
const starsFor = (rub) => Math.max(1, Math.ceil(rub / STAR_RUB - 1e-9));
const price = (rub) => `${money(rub)} ₽ / ${starsFor(rub)} ⭐`;
const pad = (n) => String(n).padStart(2, '0');
const msk = (ts) => new Date((ts + 3 * 3600) * 1000);
const fmtDt = (ts) => {
  const d = msk(ts);
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} МСК`;
};
const devWord = (n) => {
  if (n % 10 === 1 && n % 100 !== 11) return 'устройство';
  if ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)) return 'устройства';
  return 'устройств';
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cb = (text, data) => ({ text, callback_data: data });
const urlBtn = (text, url) => ({ text, url });
function ik(buttons, ...layout) {
  if (!layout.length) layout = [1];
  const rows = [];
  for (let i = 0, li = 0; i < buttons.length; li++) {
    const n = layout[Math.min(li, layout.length - 1)];
    rows.push(buttons.slice(i, i + n));
    i += n;
  }
  return { reply_markup: { inline_keyboard: rows } };
}
const menuBtn = () => cb('⬅️ В меню', 'menu');
const NOPREVIEW = { link_preview_options: { is_disabled: true } };

// ════════════ Мини-клиент Telegram ════════════
function telegram(token) {
  const callApi = async (method, params = {}) => {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params),
    });
    const j = await r.json();
    if (!j.ok) throw new Error(`${method}: ${j.description}`);
    return j.result;
  };
  return {
    callApi,
    sendMessage: (chat_id, text, extra = {}) => callApi('sendMessage', { chat_id, text, parse_mode: 'HTML', ...extra }),
    copyMessage: (chat_id, from_chat_id, message_id, extra = {}) =>
      callApi('copyMessage', { chat_id, from_chat_id, message_id, ...extra }),
    sendInvoice: (chat_id, inv) => callApi('sendInvoice', { chat_id, ...inv }),
  };
}

function createBot(tg) {
  const routes = [], middleware = [];
  const add = (test, fn) => routes.push({ test, fn });
  const bot = {
    use: (fn) => middleware.push(fn),
    start: (fn) => add((c) => /^\/start(@\w+)?(\s|$)/.test(c.message?.text || ''), fn),
    command: (name, fn) => add((c) => new RegExp(`^/${name}(@\\w+)?(\\s|$)`).test(c.message?.text || ''), fn),
    hears: (text, fn) => add((c) => c.message?.text === text, fn),
    action: (pattern, fn) => add((c) => {
      const d = c.callbackQuery?.data;
      if (d === undefined) return false;
      if (typeof pattern === 'string') return d === pattern;
      return !!(c.match = d.match(pattern));
    }, fn),
    on: (type, fn) => add((c) => type === 'pre_checkout_query' ? !!c.update.pre_checkout_query
      : type === 'message' ? !!c.message : !!c.message?.[type], fn),
    async handle(update) {
      const message = update.message, callbackQuery = update.callback_query;
      const chat = message?.chat || callbackQuery?.message?.chat;
      if (chat && chat.type !== 'private') return;
      const from = (message || callbackQuery || update.pre_checkout_query)?.from;
      if (!from) return;
      let answered = false;
      const msgRef = () => ({ chat_id: chat.id, message_id: callbackQuery.message.message_id });
      const ctx = {
        update, message, callbackQuery, from, telegram: tg,
        reply: (text, extra) => tg.sendMessage(from.id, text, extra),
        deleteMessage: () => tg.callApi('deleteMessage', msgRef()),
        editMessageText: (text, extra = {}) => tg.callApi('editMessageText', { ...msgRef(), text, parse_mode: 'HTML', ...extra }),
        answerCbQuery: (text, extra = {}) => {
          if (!callbackQuery || answered) return Promise.resolve();
          answered = true;
          return tg.callApi('answerCallbackQuery', { callback_query_id: callbackQuery.id, text, ...extra }).catch(() => {});
        },
      };
      let i = 0;
      const next = async () => {
        if (i < middleware.length) return middleware[i++](ctx, next);
        const route = routes.find((r) => r.test(ctx));
        if (route) await route.fn(ctx);
      };
      try { await next(); } finally { await ctx.answerCbQuery(); }
    },
  };
  return bot;
}

// ════════════ D1 ════════════
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT, first_name TEXT, balance REAL NOT NULL DEFAULT 0,
    expire INTEGER NOT NULL DEFAULT 0, gb REAL NOT NULL DEFAULT 0, devices INTEGER NOT NULL DEFAULT 0,
    trial_used INTEGER NOT NULL DEFAULT 0, ref_by INTEGER, invited INTEGER NOT NULL DEFAULT 0, ref_earned REAL NOT NULL DEFAULT 0,
    uuid TEXT, custom_key TEXT, key_blocked INTEGER NOT NULL DEFAULT 0, banned INTEGER NOT NULL DEFAULT 0, created INTEGER)`,
  'CREATE TABLE IF NOT EXISTS user_states(uid INTEGER PRIMARY KEY, name TEXT, data TEXT)',
  'CREATE TABLE IF NOT EXISTS payments(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, rub REAL, stars INTEGER, charge_id TEXT UNIQUE, ts INTEGER)',
  'CREATE TABLE IF NOT EXISTS promos(code TEXT PRIMARY KEY, kind TEXT, value REAL, uses_left INTEGER)',
  'CREATE TABLE IF NOT EXISTS promo_used(code TEXT, user_id INTEGER, PRIMARY KEY(code, user_id))',
  "CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, reason TEXT, status TEXT NOT NULL DEFAULT 'open', created INTEGER)",
  'CREATE TABLE IF NOT EXISTS ticket_msgs(id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER, sender TEXT, text TEXT, ts INTEGER)',
  'CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, start_ts INTEGER, end_ts INTEGER, attempts INTEGER, active INTEGER, days_given INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS game_plays(event_id INTEGER, user_id INTEGER, plays INTEGER, PRIMARY KEY(event_id, user_id))',
  `CREATE TABLE IF NOT EXISTS ads(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, pkg TEXT, recipients INTEGER, stars INTEGER,
    chat_id INTEGER, msg_id INTEGER, link TEXT, run_at INTEGER, status TEXT, charge_id TEXT, created INTEGER, sent INTEGER, failed INTEGER)`,
  `CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER, ad_id INTEGER, chat_id INTEGER, msg_id INTEGER,
    text TEXT, link TEXT, ok INTEGER NOT NULL DEFAULT 0, fail INTEGER NOT NULL DEFAULT 0)`,
  'CREATE TABLE IF NOT EXISTS job_queue(job_id INTEGER, uid INTEGER, PRIMARY KEY(job_id, uid))',
];
let schemaReady = false;
async function initDb(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
  schemaReady = true;
}
const q1 = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const qAll = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
const qRun = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const changed = async (env, sql, ...a) => (await qRun(env, sql, ...a)).meta.changes > 0;

const getUser = (env, uid) => q1(env, 'SELECT * FROM users WHERE id=?', uid);
const setField = (env, uid, obj) => {
  const keys = Object.keys(obj);
  return qRun(env, `UPDATE users SET ${keys.map((k) => `${k}=?`).join(', ')} WHERE id=?`, ...keys.map((k) => obj[k]), uid);
};
const addBalance = (env, uid, sum) => qRun(env, 'UPDATE users SET balance=ROUND(balance+?, 2) WHERE id=?', sum, uid);

// ════════════ Состояния ════════════
async function getState(env, uid) {
  const row = await q1(env, 'SELECT name, data FROM user_states WHERE uid=?', uid);
  return row ? { name: row.name, data: JSON.parse(row.data || '{}') } : null;
}
async function setState(env, uid, name, data = {}) {
  const cur = await getState(env, uid);
  await qRun(env, 'INSERT INTO user_states(uid, name, data) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET name=excluded.name, data=excluded.data',
    uid, name, JSON.stringify({ ...cur?.data, ...data }));
}
const clearState = (env, uid) => qRun(env, 'DELETE FROM user_states WHERE uid=?', uid);

// ════════════ Пользователи ════════════
const adminIds = (env) => String(env.ADMIN_IDS || '').split(',').map((s) => Number(s.trim())).filter(Boolean);
const isAdmin = (env, id) => adminIds(env).includes(id);
const isActive = (u) => u.expire > now();
const userKey = (env, u) => u.custom_key || String(env.VPN_KEY_TEMPLATE || 'ВСТАВЬТЕ_КЛЮЧ').replaceAll('{uuid}', u.uuid);
const userLink = (u) => `<a href="tg://user?id=${u.id}">${esc(u.first_name || 'user')}</a>` + (u.username ? ` @${esc(u.username)}` : '');

async function safeSend(env, uid, text, extra = {}) {
  try { await env.TELEGRAM.sendMessage(uid, text, extra); return true; }
  catch (e) { console.error(e.message); return false; }
}
function mainMenu(admin) {
  const t = ['🛒 Купить VPN', '👤 Мой VPN', '🎁 Пробный период', '💳 Пополнить', '🌠 Звездопад',
    '🎟 Промокод', '👥 Партнёрка', '📢 Купить рекламу', '📄 Документы', '🆘 Поддержка'];
  const rows = [];
  for (let i = 0; i < t.length; i += 2) rows.push(t.slice(i, i + 2).map((text) => ({ text })));
  if (admin) rows.push([{ text: '🛠 Админ-панель' }]);
  return { reply_markup: { keyboard: rows, resize_keyboard: true } };
}
const WELCOME = (name) => `👋 Привет, ${esc(name)}!\n\nЭто быстрый и стабильный VPN.\n\n` +
  '🚀 Высокая скорость\n📱 Несколько устройств на одной подписке\n🆘 Поддержка прямо в боте\n\nВыберите действие в меню ниже 👇';

async function applyPlan(env, uid, days, gb, devices) {
  const n = now();
  await qRun(env, `UPDATE users SET gb=CASE WHEN expire>?1 THEN gb+?3 ELSE ?3 END,
    devices=CASE WHEN expire>?1 THEN MAX(devices,?4) ELSE ?4 END, expire=MAX(expire,?1)+?2 WHERE id=?5`,
  n, days * 86400, gb, devices, uid);
}
async function addDays(env, uid, days) {
  const n = now();
  await qRun(env, `UPDATE users SET gb=CASE WHEN expire>?1 THEN gb ELSE MAX(gb,?3) END,
    devices=CASE WHEN expire>?1 THEN devices ELSE MAX(devices,?4) END, expire=MAX(expire,?1)+?2 WHERE id=?5`,
  n, days * 86400, TRIAL_GB, TRIAL_DEVICES, uid);
}

function cardText(u, header = '👤 <b>Карточка пользователя</b>') {
  const sub = !u.expire ? 'нет' : isActive(u) ? `активна до ${fmtDt(u.expire)}` : `истекла ${fmtDt(u.expire)}`;
  const key = (u.custom_key ? 'кастомный' : 'общий шаблон') + (u.key_blocked ? ' · 🔒 ЗАБЛОКИРОВАН' : '');
  return `${header}\n\n🆔 <code>${u.id}</code>\n${userLink(u)}\n💰 Баланс: ${money(u.balance)} ₽\n📅 Подписка: ${sub}\n` +
    `📦 Трафик: ${money(u.gb)} ГБ\n📱 Устройств: ${u.devices}\n🔑 Ключ: ${key}\n` +
    `👥 Приглашено: ${u.invited} (заработано ${money(u.ref_earned)} ₽)` +
    (u.ref_by ? `\n🔗 Пригласил: <code>${u.ref_by}</code>` : '') +
    `\n🕒 Регистрация: ${fmtDt(u.created)}` + (u.banned ? '\n\n🚫 <b>ЗАБЛОКИРОВАН В БОТЕ</b>' : '');
}
function cardKb(u) {
  const id = u.id;
  const b = [cb('➕ Дни', `a:days:${id}`), cb('➕ ГБ', `a:gb:${id}`), cb('📱 Устройства', `a:dev:${id}`),
    cb('💰 Баланс', `a:bal:${id}`), cb('🔑 Выдать ключ', `a:key:${id}`)];
  if (u.custom_key) b.push(cb('♻️ Сбросить ключ', `a:keyreset:${id}`));
  b.push(cb(u.key_blocked ? '🔓 Разблокировать ссылку' : '🔒 Заблокировать ссылку', `a:lock:${id}`));
  b.push(cb(u.banned ? '✅ Разбанить' : '🚫 Заблокировать в боте', `a:ban:${id}`));
  b.push(cb('✉️ Написать', `a:msg:${id}`));
  return ik(b, 2, 2, 2, 1, 1, 1);
}

async function register(env, tg, ref) {
  const u = await getUser(env, tg.id);
  const username = tg.username ?? null, first = tg.first_name ?? null;
  if (u) {
    if (u.username !== username || u.first_name !== first) await setField(env, tg.id, { username, first_name: first });
    return;
  }
  const refBy = ref && ref !== tg.id && await getUser(env, ref) ? ref : null;
  const created = await changed(env, 'INSERT OR IGNORE INTO users(id, username, first_name, ref_by, uuid, created) VALUES(?,?,?,?,?,?)',
    tg.id, username, first, refBy, crypto.randomUUID(), now());
  if (!created) return;
  if (refBy) await qRun(env, 'UPDATE users SET invited=invited+1 WHERE id=?', refBy);
  const nu = await getUser(env, tg.id);
  for (const a of adminIds(env)) await safeSend(env, a, cardText(nu, '🆕 <b>Новый пользователь</b>'), cardKb(nu));
}

// ════════════ Рассылки (очередь, отправляет Cron) ════════════
const audienceWhere = { all: 'banned=0', sub: 'banned=0 AND expire>?', nosub: 'banned=0 AND expire<=?' };
const audienceArgs = (kind) => (kind === 'all' ? [] : [now()]);
const audienceCount = async (env, kind) =>
  (await q1(env, `SELECT COUNT(*) n FROM users WHERE ${audienceWhere[kind]}`, ...audienceArgs(kind))).n;

async function createJob(env, j, kind = 'all', exclude = 0, limit = -1) {
  const r = await qRun(env, 'INSERT INTO jobs(admin_id, ad_id, chat_id, msg_id, text, link) VALUES(?,?,?,?,?,?)',
    j.admin_id ?? null, j.ad_id ?? null, j.chat_id ?? null, j.msg_id ?? null, j.text ?? null, j.link ?? null);
  await qRun(env, `INSERT INTO job_queue(job_id, uid) SELECT ?, id FROM users WHERE ${audienceWhere[kind]} AND id<>? ORDER BY RANDOM() LIMIT ?`,
    r.meta.last_row_id, ...audienceArgs(kind), exclude, limit);
}

async function runScheduler(env) {
  const ad = await q1(env, "SELECT * FROM ads WHERE status='scheduled' AND run_at<=? ORDER BY run_at LIMIT 1", now());
  if (ad && await changed(env, "UPDATE ads SET status='running' WHERE id=? AND status='scheduled'", ad.id)) {
    await createJob(env, { ad_id: ad.id, chat_id: ad.chat_id, msg_id: ad.msg_id, link: ad.link }, 'all', ad.user_id, ad.recipients || -1);
  }
  const job = await q1(env, 'SELECT * FROM jobs ORDER BY id LIMIT 1');
  if (!job) return;
  const size = Number(env.BATCH) || 30;
  const rows = await qAll(env, 'SELECT uid FROM job_queue WHERE job_id=? ORDER BY uid LIMIT ?', job.id, size);
  if (rows.length) {
    // сначала удаляем из очереди, чтобы никто не получил дубль
    await qRun(env, 'DELETE FROM job_queue WHERE job_id=? AND uid<=?', job.id, rows[rows.length - 1].uid);
    let ok = 0, fail = 0;
    for (const { uid } of rows) {
      try {
        if (job.text) await env.TELEGRAM.sendMessage(uid, job.text);
        else await env.TELEGRAM.copyMessage(uid, job.chat_id, job.msg_id, job.link ? ik([urlBtn('🔗 Перейти', job.link)]) : {});
        ok++;
      } catch { fail++; }
      await sleep(50);
    }
    job.ok += ok; job.fail += fail;
    await qRun(env, 'UPDATE jobs SET ok=?, fail=? WHERE id=?', job.ok, job.fail, job.id);
  }
  if (rows.length === size) return;
  await qRun(env, 'DELETE FROM jobs WHERE id=?', job.id);
  if (job.ad_id) {
    await qRun(env, "UPDATE ads SET status='done', sent=?, failed=? WHERE id=?", job.ok, job.fail, job.ad_id);
    const a = await q1(env, 'SELECT user_id FROM ads WHERE id=?', job.ad_id);
    await safeSend(env, a.user_id, `📢 Ваша реклама #${job.ad_id} разослана!\n✅ Доставлено: ${job.ok}`);
    for (const id of adminIds(env)) await safeSend(env, id, `📢 Реклама #${job.ad_id} завершена: доставлено ${job.ok}, ошибок ${job.fail}`);
  } else {
    await safeSend(env, job.admin_id, `✅ Рассылка завершена\nДоставлено: ${job.ok}\nНе доставлено: ${job.fail}`);
  }
}

// ════════════ Бот ════════════
function buildBot(env) {
  const bot = createBot(env.TELEGRAM);

  bot.use(async (ctx, next) => {
    if (!ctx.message && !ctx.callbackQuery) return next();
    if (ctx.from.is_bot) return;
    const m = ctx.message?.text?.match(/^\/start(?:@\w+)?\s+ref(\d+)$/);
    await register(env, ctx.from, m ? Number(m[1]) : null);
    const u = await getUser(env, ctx.from.id);
    if (u.banned && !isAdmin(env, u.id) && !ctx.message?.successful_payment) {
      if (ctx.message) return ctx.reply('🚫 Вы заблокированы в этом боте.');
      return ctx.answerCbQuery('🚫 Вы заблокированы', { show_alert: true });
    }
    return next();
  });

  const sendMenu = async (ctx) => {
    await clearState(env, ctx.from.id);
    await ctx.reply(WELCOME(ctx.from.first_name), mainMenu(isAdmin(env, ctx.from.id)));
  };
  bot.start(sendMenu);
  bot.action('menu', async (ctx) => { await ctx.deleteMessage().catch(() => {}); await sendMenu(ctx); });
  // кнопка главного меню всегда сбрасывает текущий ввод
  const menu = (title, fn) => bot.hears(title, async (ctx) => { await clearState(env, ctx.from.id); await fn(ctx); });

  // ── Тарифы ──
  const showTariffs = (ctx) => {
    const lines = ['🛒 <b>Выберите тариф</b>\n'];
    for (const t of Object.values(TARIFFS)) lines.push(`◻️ <b>${t.title}</b> — ${price(t.rub)}\n    ${t.gb} ГБ трафика · ${t.devices} ${devWord(t.devices)}`);
    lines.push('\nНажмите на тариф для оплаты с баланса 👇');
    return ctx.reply(lines.join('\n'), ik([...Object.entries(TARIFFS).map(([k, t]) => cb(`${t.title} · ${t.rub} ₽`, `buy:${k}`)), menuBtn()]));
  };
  menu('🛒 Купить VPN', showTariffs);
  bot.action('tariffs', showTariffs);

  bot.action(/^buy:(\w+)$/, async (ctx) => {
    const t = TARIFFS[ctx.match[1]];
    if (!t) return;
    const uid = ctx.from.id;
    const paid = await changed(env, 'UPDATE users SET balance=ROUND(balance-?1, 2) WHERE id=?2 AND balance>=?1-0.000001', t.rub, uid);
    if (!paid) {
      const u = await getUser(env, uid);
      const need = Math.max(Math.ceil(t.rub - u.balance), MIN_TOPUP);
      return ctx.reply(`Недостаточно средств. Тариф «${t.title}» — ${price(t.rub)}.\nВаш баланс: ${money(u.balance)} ₽.`,
        ik([cb(`⭐ Пополнить на ${need} ₽ (${starsFor(need)} ⭐)`, `topup:${need}`), cb('💳 Другая сумма', 'topup_custom'), menuBtn()]));
    }
    await applyPlan(env, uid, t.days, t.gb, t.devices);
    const u = await getUser(env, uid);
    await ctx.reply(`✅ Тариф «${t.title}» активирован!\n⏳ До: <b>${fmtDt(u.expire)}</b>\nКлюч — в разделе «👤 Мой VPN».`);
  });

  menu('👤 Мой VPN', async (ctx) => {
    const u = await getUser(env, ctx.from.id);
    let text = `👤 <b>Мой VPN</b>\n\n💰 Баланс: ${money(u.balance)} ₽\n\n`;
    if (!u.expire) text += '⚪️ Подписки пока нет. Купите тариф или активируйте пробный период.';
    else if (!isActive(u)) text += `🔴 Истекла\n⏳ До: ${fmtDt(u.expire)}`;
    else if (u.key_blocked) text += '🔒 <b>Ваша ссылка заблокирована администратором.</b>\nЕсли это ошибка — напишите в «🆘 Поддержка».';
    else {
      text += `🟢 Активна\n⏳ До: ${fmtDt(u.expire)}\n📦 Трафик: ${money(u.gb)} ГБ\n📱 Устройств: ${u.devices}\n\n` +
        `🔑 Ваш ключ (нажмите, чтобы скопировать):\n<code>${esc(userKey(env, u))}</code>`;
    }
    await ctx.reply(text, ik([cb('🔄 Продлить', 'tariffs'), menuBtn()]));
  });

  menu('🎁 Пробный период', async (ctx) => {
    const uid = ctx.from.id;
    if (!await changed(env, 'UPDATE users SET trial_used=1 WHERE id=? AND trial_used=0', uid)) return ctx.reply('⚠️ Пробный период уже был использован.');
    await applyPlan(env, uid, TRIAL_DAYS, TRIAL_GB, TRIAL_DEVICES);
    const u = await getUser(env, uid);
    await ctx.reply(`🎁 Пробный период активирован!\n⏳ До: <b>${fmtDt(u.expire)}</b>\n` +
      `📦 ${TRIAL_GB} ГБ · 📱 ${TRIAL_DEVICES} ${devWord(TRIAL_DEVICES)}\n\nКлюч — в разделе «👤 Мой VPN».`);
  });

  // ── Пополнение ──
  menu('💳 Пополнить', async (ctx) => {
    const u = await getUser(env, ctx.from.id);
    const b = TOPUP_PRESETS.map((a) => cb(`${a} ₽ · ${starsFor(a)} ⭐`, `topup:${a}`));
    b.push(cb('✏️ Своя сумма', 'topup_custom'), menuBtn());
    await ctx.reply(`⭐ <b>Пополнение баланса</b>\n\n💰 Баланс: ${money(u.balance)} ₽\nКурс: 1 ⭐ = ${money(STAR_RUB)} ₽\n` +
      `Оплата только Telegram Stars.\nСумма: от ${MIN_TOPUP} до ${MAX_TOPUP} ₽.\n\nВыберите сумму 👇`, ik(b, 2, 2, 2, 1, 1));
  });
  bot.action('topup_custom', async (ctx) => {
    await setState(env, ctx.from.id, 'topup');
    await ctx.reply(`Введите сумму в рублях (${MIN_TOPUP}–${MAX_TOPUP}):`);
  });
  const invoice = (ctx, title, description, payload, label, amount) => ctx.telegram.sendInvoice(ctx.from.id,
    { title, description, payload, provider_token: '', currency: 'XTR', prices: [{ label, amount }] });
  const topupInvoice = (ctx, rub) => invoice(ctx, `Пополнение на ${rub} ₽`, `Пополнение баланса на ${rub} ₽ (${starsFor(rub)} ⭐)`,
    `topup:${rub}`, `${rub} ₽`, starsFor(rub));
  bot.action(/^topup:(\d+)$/, async (ctx) => {
    const rub = Number(ctx.match[1]);
    if (rub >= MIN_TOPUP && rub <= MAX_TOPUP) await topupInvoice(ctx, rub);
  });

  bot.on('pre_checkout_query', async (ctx) => {
    const q = ctx.update.pre_checkout_query;
    let ok = true;
    if (q.invoice_payload.startsWith('ad:')) {
      ok = !!await q1(env, "SELECT 1 x FROM ads WHERE id=? AND user_id=? AND status='draft'", Number(q.invoice_payload.slice(3)), q.from.id);
    }
    await ctx.telegram.callApi('answerPreCheckoutQuery', { pre_checkout_query_id: q.id, ok, ...(ok ? {} : { error_message: 'Заказ больше не доступен' }) });
  });

  bot.on('successful_payment', async (ctx) => {
    const sp = ctx.message.successful_payment;
    if (sp.invoice_payload.startsWith('ad:')) return adPaid(ctx);
    const rub = Number(sp.invoice_payload.split(':')[1]);
    const uid = ctx.from.id;
    const fresh = await changed(env, 'INSERT OR IGNORE INTO payments(user_id, rub, stars, charge_id, ts) VALUES(?,?,?,?,?)',
      uid, rub, sp.total_amount, sp.telegram_payment_charge_id, now());
    if (!fresh) return;
    await addBalance(env, uid, rub);
    const u = await getUser(env, uid);
    await ctx.reply(`✅ Баланс пополнен на ${rub} ₽.\n💰 Сейчас: ${money(u.balance)} ₽`);
    if (u.ref_by) {
      const bonus = Math.round(rub * REF_PERCENT) / 100;
      await qRun(env, 'UPDATE users SET balance=ROUND(balance+?1, 2), ref_earned=ROUND(ref_earned+?1, 2) WHERE id=?2', bonus, u.ref_by);
      await safeSend(env, u.ref_by, `💸 Ваш друг пополнил баланс — вам +${money(bonus)} ₽ (${REF_PERCENT}%)`);
    }
    for (const a of adminIds(env)) await safeSend(env, a, `💰 Пополнение: ${userLink(u)} — ${rub} ₽ (${sp.total_amount} ⭐)`);
  });

  // ── Промокод, партнёрка, документы ──
  menu('🎟 Промокод', async (ctx) => {
    await setState(env, ctx.from.id, 'promo');
    await ctx.reply('🎟 <b>Промокод</b>\n\nОтправьте промокод одним сообщением 👇', ik([menuBtn()]));
  });
  menu('👥 Партнёрка', async (ctx) => {
    const u = await getUser(env, ctx.from.id);
    await ctx.reply(`👥 <b>Партнёрская программа</b>\n\nПриглашайте друзей и получайте ${REF_PERCENT}% с каждого их пополнения — сразу на баланс 💸\n\n` +
      `🔗 Ваша ссылка:\n<code>https://t.me/${env.BOT_USERNAME || 'your_bot'}?start=ref${u.id}</code>\n\n` +
      `📊 Приглашено: ${u.invited}\n💰 Заработано: ${money(u.ref_earned)} ₽`);
  });
  menu('📄 Документы', (ctx) => ctx.reply('📄 <b>Документы и правовая информация</b>\n\nОзнакомьтесь с условиями использования сервиса и политикой обработки данных.',
    ik([urlBtn('🔒 Политика конфиденциальности', PRIVACY_URL), urlBtn('📜 Пользовательское соглашение', TERMS_URL), cb('💳 Тарифы', 'tariffs'), menuBtn()])));

  // ── Поддержка ──
  menu('🆘 Поддержка', async (ctx) => {
    const b = SUPPORT_REASONS.map((r, i) => cb((i === SUPPORT_REASONS.length - 1 ? '✍️ ' : '') + r, `sup:${i}`));
    b.push(cb('📨 Мои обращения', 'mytickets'), menuBtn());
    await ctx.reply('🆘 <b>Поддержка</b>\n\nВыберите причину обращения 👇', ik(b));
  });
  bot.action(/^sup:(\d+)$/, async (ctx) => {
    const reason = SUPPORT_REASONS[Number(ctx.match[1])];
    if (!reason) return;
    if (reason === SUPPORT_REASONS.at(-1)) {
      await setState(env, ctx.from.id, 'sup_reason');
      await ctx.reply('Напишите причину обращения (кратко):');
    } else {
      await setState(env, ctx.from.id, 'sup_text', { reason, tid: null });
      await ctx.reply(`Причина: <b>${reason}</b>\n\nОпишите проблему одним сообщением:`);
    }
  });
  bot.action('mytickets', async (ctx) => {
    const rows = await qAll(env, 'SELECT * FROM tickets WHERE user_id=? ORDER BY id DESC LIMIT 5', ctx.from.id);
    if (!rows.length) return ctx.reply('У вас пока нет обращений.');
    let text = '📨 <b>Ваши обращения</b>\n\n';
    const b = [];
    for (const t of rows) {
      text += `#${t.id} · ${esc(t.reason)} · ${t.status === 'open' ? '🟢 открыт' : '⚫️ закрыт'}\n`;
      if (t.status === 'open') b.push(cb(`✉️ Дополнить #${t.id}`, `tku:${t.id}`));
    }
    await ctx.reply(text, ik(b));
  });
  bot.action(/^tku:(\d+)$/, async (ctx) => {
    const tid = Number(ctx.match[1]);
    const t = await q1(env, 'SELECT * FROM tickets WHERE id=? AND user_id=?', tid, ctx.from.id);
    if (!t || t.status !== 'open') return ctx.answerCbQuery('Тикет закрыт. Создайте новое обращение.', { show_alert: true });
    await setState(env, ctx.from.id, 'sup_text', { tid, reason: t.reason });
    await ctx.reply(`Напишите сообщение по тикету #${tid}:`);
  });
  const ticketKb = (tid, uid) => ik([cb('✉️ Ответить', `t:reply:${tid}`), cb('✅ Закрыть', `t:close:${tid}`), cb('👤 Профиль', `a:card:${uid}`)], 2, 1);

  // ── Админка ──
  const adminKb = () => ik([cb('📊 Статистика', 'adm:stats'), cb('🔎 Найти пользователя', 'adm:find'), cb('📢 Рассылка', 'adm:bc'),
    cb('🎟 Промокоды', 'adm:promos'), cb('🎫 Тикеты', 'adm:tickets'), cb('🚫 Забаненные', 'adm:banned'),
    cb('🌠 Ивент Звездопад', 'adm:event'), cb('💰 Реклама', 'adm:ads')], 2);
  const adminOnly = (fn) => async (ctx) => { if (isAdmin(env, ctx.from.id)) await fn(ctx); };
  const openAdmin = adminOnly(async (ctx) => { await clearState(env, ctx.from.id); await ctx.reply('🛠 <b>Админ-панель</b>', adminKb()); });
  bot.command('admin', openAdmin);
  bot.hears('🛠 Админ-панель', openAdmin);

  bot.action('adm:stats', adminOnly(async (ctx) => {
    const s = await q1(env, `SELECT (SELECT COUNT(*) FROM users) total, (SELECT COUNT(*) FROM users WHERE expire>?) active,
      (SELECT COUNT(*) FROM users WHERE banned=1) banned, (SELECT COUNT(*) FROM users WHERE key_blocked=1) locked,
      (SELECT COUNT(*) FROM tickets WHERE status='open') tickets`, now());
    const pay = await q1(env, 'SELECT COALESCE(SUM(rub),0) r, COALESCE(SUM(stars),0) s FROM payments');
    const ads = await q1(env, "SELECT COUNT(*) n, COALESCE(SUM(stars),0) s FROM ads WHERE status IN ('moderation','scheduled','running','done')");
    await ctx.reply(`📊 <b>Статистика</b>\n\n👥 Пользователей: ${s.total}\n🟢 С активной подпиской: ${s.active}\n🚫 Забанено: ${s.banned}\n` +
      `🔒 Ссылка заблокирована: ${s.locked}\n🎫 Открытых тикетов: ${s.tickets}\n💰 Пополнений всего: ${money(pay.r)} ₽ (${pay.s} ⭐)\n📢 Реклама: ${ads.n} шт. (${ads.s} ⭐)`);
  }));

  const showCard = async (ctx, uid, edit = false) => {
    const u = await getUser(env, uid);
    if (!u) return ctx.reply('Пользователь не найден.');
    if (edit) return ctx.editMessageText(cardText(u), cardKb(u)).catch(() => {});
    return ctx.reply(cardText(u), cardKb(u));
  };
  bot.action(/^a:(\w+):(\d+)$/, adminOnly(async (ctx) => {
    const act = ctx.match[1], uid = Number(ctx.match[2]);
    const u = await getUser(env, uid);
    if (!u) return ctx.answerCbQuery('Не найден', { show_alert: true });
    if (act === 'card') return showCard(ctx, uid);
    if (act === 'ban') {
      await setField(env, uid, { banned: u.banned ? 0 : 1 });
      if (!u.banned) await safeSend(env, uid, '🚫 Вы заблокированы администратором.');
      return showCard(ctx, uid, true);
    }
    if (act === 'lock') {
      await setField(env, uid, { key_blocked: u.key_blocked ? 0 : 1 });
      await safeSend(env, uid, u.key_blocked ? '🔓 Ваша ссылка снова доступна.' : '🔒 Ваша ссылка заблокирована администратором. Напишите в поддержку.');
      return showCard(ctx, uid, true);
    }
    if (act === 'keyreset') {
      await setField(env, uid, { custom_key: null });
      return showCard(ctx, uid, true);
    }
    const prompts = {
      days: 'Сколько дней добавить? (отрицательное число — убавить)', gb: 'Сколько ГБ добавить? (отрицательное — убавить)',
      dev: 'Новое количество устройств (число):', bal: 'Сумма в ₽ для начисления (отрицательная — списать):',
      key: 'Отправьте ключ пользователя (текстом):', msg: 'Отправьте текст сообщения пользователю:',
    };
    if (!prompts[act]) return;
    await setState(env, ctx.from.id, 'adm_value', { uid, act });
    await ctx.reply(prompts[act]);
  }));
  bot.action('adm:find', adminOnly(async (ctx) => {
    await setState(env, ctx.from.id, 'adm_find');
    await ctx.reply('Отправьте ID или @username пользователя:');
  }));
  bot.action('adm:banned', adminOnly(async (ctx) => {
    const rows = await qAll(env, 'SELECT * FROM users WHERE banned=1 OR key_blocked=1 LIMIT 30');
    if (!rows.length) return ctx.reply('Заблокированных нет.');
    await ctx.reply('🚫 бан · 🔒 ссылка заблокирована',
      ik(rows.map((u) => cb(`${u.banned ? '🚫' : ''}${u.key_blocked ? '🔒' : ''} ${u.first_name || ''} ${u.id}`, `a:card:${u.id}`))));
  }));

  bot.action('adm:promos', adminOnly(async (ctx) => {
    const rows = await qAll(env, 'SELECT * FROM promos ORDER BY uses_left DESC LIMIT 50');
    const list = rows.map((p) => `<code>${esc(p.code)}</code> · ${p.kind} ${money(p.value)} · осталось ${p.uses_left}`).join('\n');
    await ctx.reply('🎟 <b>Промокоды</b>\n\n' + (list || 'Пока нет.'), ik([cb('➕ Создать', 'adm:promo_new')]));
  }));
  bot.action('adm:promo_new', adminOnly(async (ctx) => {
    await setState(env, ctx.from.id, 'adm_promo_new');
    await ctx.reply('Формат: <code>КОД ТИП ЗНАЧЕНИЕ АКТИВАЦИИ</code>\nТипы: <b>rub</b> (на баланс), <b>days</b> (дни), <b>gb</b> (гигабайты)\nПример: <code>SALE50 rub 50 100</code>');
  }));

  bot.action('adm:tickets', adminOnly(async (ctx) => {
    const rows = await qAll(env, "SELECT t.*, u.first_name FROM tickets t JOIN users u ON u.id=t.user_id WHERE t.status='open' ORDER BY t.id DESC LIMIT 30");
    if (!rows.length) return ctx.reply('Открытых тикетов нет 🎉');
    await ctx.reply('🎫 <b>Открытые тикеты</b>', ik(rows.map((t) => cb(`#${t.id} · ${t.reason.slice(0, 25)} · ${t.first_name || ''}`, `t:view:${t.id}`))));
  }));
  bot.action(/^t:(\w+):(\d+)$/, adminOnly(async (ctx) => {
    const act = ctx.match[1], tid = Number(ctx.match[2]);
    const t = await q1(env, 'SELECT * FROM tickets WHERE id=?', tid);
    if (!t) return ctx.answerCbQuery('Не найден', { show_alert: true });
    if (act === 'view') {
      const u = await getUser(env, t.user_id);
      const msgs = (await qAll(env, 'SELECT * FROM ticket_msgs WHERE ticket_id=? ORDER BY id DESC LIMIT 10', tid)).reverse();
      let text = `🎫 <b>Тикет #${tid}</b> · ${t.status === 'open' ? '🟢 открыт' : '⚫️ закрыт'}\nПричина: ${esc(t.reason)}\nОт: ${userLink(u)}\n\n`;
      for (const x of msgs) text += `${x.sender === 'u' ? '👤' : '🛠'} ${esc(x.text.slice(0, 300))}\n\n`;
      await ctx.reply(text, ticketKb(tid, u.id));
    } else if (act === 'reply') {
      if (t.status !== 'open') return ctx.answerCbQuery('Тикет закрыт', { show_alert: true });
      await setState(env, ctx.from.id, 'adm_reply', { tid });
      await ctx.reply(`Напишите ответ по тикету #${tid}:`);
    } else if (act === 'close') {
      await qRun(env, "UPDATE tickets SET status='closed' WHERE id=?", tid);
      await safeSend(env, t.user_id, `✅ Ваше обращение #${tid} закрыто. Если вопрос остался — создайте новое в «🆘 Поддержка».`);
      await ctx.reply(`✅ Тикет #${tid} закрыт`);
    }
  }));

  bot.action('adm:bc', adminOnly(async (ctx) => {
    await ctx.reply('📢 <b>Рассылка</b>\n\nКому отправить?', ik([
      cb(`👥 Всем (${await audienceCount(env, 'all')})`, 'bc:all'),
      cb(`🟢 С подпиской (${await audienceCount(env, 'sub')})`, 'bc:sub'),
      cb(`⚪️ Без подписки (${await audienceCount(env, 'nosub')})`, 'bc:nosub'),
    ]));
  }));
  bot.action(/^bc:(all|sub|nosub)$/, adminOnly(async (ctx) => {
    await setState(env, ctx.from.id, 'adm_bc', { kind: ctx.match[1], mid: null });
    await ctx.reply('Отправьте сообщение для рассылки (текст, фото, видео — уйдёт как есть):');
  }));
  bot.action('bccancel', adminOnly(async (ctx) => {
    await clearState(env, ctx.from.id);
    await ctx.editMessageText('Рассылка отменена.').catch(() => {});
  }));
  bot.action('bcgo', adminOnly(async (ctx) => {
    const d = (await getState(env, ctx.from.id))?.data;
    if (!d?.mid) return ctx.answerCbQuery('Нет сообщения', { show_alert: true });
    await clearState(env, ctx.from.id);
    await createJob(env, { admin_id: ctx.from.id, chat_id: d.chat, msg_id: d.mid }, d.kind);
    await ctx.editMessageText('📤 Рассылка запущена, начнётся в течение минуты…').catch(() => {});
  }));

  // ── Звездопад (упрощённый: результат выдаётся сразу) ──
  const activeEvent = () => q1(env, 'SELECT * FROM events WHERE active=1 AND end_ts>? ORDER BY id DESC LIMIT 1', now());
  menu('🌠 Звездопад', async (ctx) => {
    const ev = await activeEvent();
    if (!ev) return ctx.reply('🌠 <b>Звездопад</b>\n\nСейчас ивента нет. Как только администратор его запустит — здесь можно будет сыграть и выиграть дни VPN. Следите за рассылкой!');
    const used = (await q1(env, 'SELECT plays FROM game_plays WHERE event_id=? AND user_id=?', ev.id, ctx.from.id))?.plays ?? 0;
    const left = Math.max(ev.attempts - used, 0);
    let text = `🌠 <b>Звездопад</b>\n\nВыберите сложность и получите случайную награду: ⭐ 1 звезда = 1 день VPN.\n\n⏳ Ивент до: ${fmtDt(ev.end_ts)}\n🎯 Попыток осталось: <b>${left}</b>`;
    const b = left ? Object.entries(DIFFS).map(([k, d]) => cb(`${d.title} · до +${d.cap} дн.`, `gs:${k}`)) : [];
    if (!left) text += '\n\nПопытки закончились 😔';
    await ctx.reply(text, ik([...b, menuBtn()]));
  });
  bot.action(/^gs:(\w+)$/, async (ctx) => {
    const uid = ctx.from.id, cfg = DIFFS[ctx.match[1]];
    if (!cfg) return;
    const ev = await activeEvent();
    if (!ev) return ctx.answerCbQuery('Ивент уже закончился', { show_alert: true });
    const ok = await changed(env, 'INSERT INTO game_plays(event_id, user_id, plays) VALUES(?,?,1) ON CONFLICT(event_id, user_id) DO UPDATE SET plays=plays+1 WHERE plays<?', ev.id, uid, ev.attempts);
    if (!ok) return ctx.answerCbQuery('Попытки закончились', { show_alert: true });
    const days = Math.floor(Math.random() * (cfg.cap + 1));
    if (days) {
      await addDays(env, uid, days);
      await qRun(env, 'UPDATE events SET days_given=days_given+? WHERE id=?', days, ev.id);
    }
    await ctx.reply(`🌠 <b>Звездопад завершён!</b>\n${cfg.title}\n\n⭐ Поймано: ${days}\n\n` + (days ? `🎁 Награда: <b>+${days} дн.</b>` : '😔 Дни не заработаны.'));
  });
  bot.action('adm:event', adminOnly(async (ctx) => {
    const ev = await activeEvent();
    const b = [];
    let text = '🌠 Ивент «Звездопад» сейчас не запущен.';
    if (ev) {
      const n = (await q1(env, 'SELECT COUNT(*) n FROM game_plays WHERE event_id=?', ev.id)).n;
      text = `🌠 <b>Ивент «Звездопад» активен</b>\n⏳ До: ${fmtDt(ev.end_ts)}\n🎯 Попыток на игрока: ${ev.attempts}\n👥 Участников: ${n}\n🎁 Выдано дней: ${ev.days_given}`;
      b.push(cb('⏹ Остановить', 'ev:stop'));
    }
    b.push(cb('▶️ Запустить новый', 'ev:new'));
    await ctx.reply(text, ik(b));
  }));
  bot.action('ev:stop', adminOnly(async (ctx) => {
    await qRun(env, 'UPDATE events SET active=0 WHERE active=1');
    await ctx.reply('⏹ Ивент остановлен.');
  }));
  bot.action('ev:new', adminOnly((ctx) => ctx.reply('Сколько часов будет идти ивент?', ik([1, 3, 6, 12, 24, 72].map((h) => cb(`${h} ч`, `ev:h:${h}`)), 3))));
  bot.action(/^ev:h:(\d+)$/, adminOnly((ctx) => ctx.reply('Сколько попыток на одного игрока?', ik([1, 2, 3].map((n) => cb(`${n} поп.`, `ev:a:${ctx.match[1]}:${n}`))))));
  bot.action(/^ev:a:(\d+):(\d+)$/, adminOnly(async (ctx) => {
    const h = Number(ctx.match[1]), n = Number(ctx.match[2]), t = now();
    await qRun(env, 'UPDATE events SET active=0 WHERE active=1');
    await qRun(env, 'INSERT INTO events(start_ts, end_ts, attempts, active) VALUES(?,?,?,1)', t, t + h * 3600, n);
    await ctx.reply(`✅ Ивент запущен до ${fmtDt(t + h * 3600)}.\n\nРазослать анонс от имени бота?`, ik([
      cb('📢 Всем', 'ev:an:all'), cb('🟢 С VPN', 'ev:an:sub'), cb('⚪️ Без VPN', 'ev:an:nosub'), cb('Не рассылать', 'ev:an:none')], 2));
  }));
  bot.action(/^ev:an:(all|sub|nosub|none)$/, adminOnly(async (ctx) => {
    const kind = ctx.match[1];
    const ev = await activeEvent();
    if (kind === 'none' || !ev) return ctx.editMessageText('Ок, без рассылки.').catch(() => {});
    const top = Math.max(...Object.values(DIFFS).map((d) => d.cap));
    await ctx.editMessageText(`📤 Анонс отправляется (${AUD_NAMES[kind]})…`);
    await createJob(env, { admin_id: ctx.from.id, text: `🌠 <b>Ивент «Звездопад» запущен!</b>\n\nПолучайте до +${top} дней VPN бесплатно!\n` +
      `⏳ Действует до ${fmtDt(ev.end_ts)}\n🎯 Попыток: ${ev.attempts}\n\nОткройте «🌠 Звездопад» в меню 👇` }, kind);
  }));

  // ── Реклама ──
  const adBtn = (link) => ik([urlBtn('🔗 Перейти', link)]);
  menu('📢 Купить рекламу', async (ctx) => {
    const total = await audienceCount(env, 'all');
    const lines = Object.values(AD_PACKAGES).map((p) => `• ${p.title} — ${p.stars} ⭐`);
    const b = Object.entries(AD_PACKAGES).map(([k, p]) => cb(`${p.title} · ${p.stars} ⭐`, `ad:pkg:${k}`));
    await ctx.reply('📢 <b>Реклама в боте</b>\n\nБот разошлёт ваше объявление (текст, фото или видео + кнопка со ссылкой) пользователям от своего имени.\n' +
      `👥 Сейчас в боте: ${total} чел.\n\n${lines.join('\n')}\n\nВыберите охват, пришлите объявление и ссылку, укажите время запуска (сразу или по МСК) и оплатите в ⭐. ` +
      'Объявление проходит модерацию — если отклонено, ⭐ возвращаются.', ik([...b, menuBtn()]));
  });
  bot.action(/^ad:pkg:(\w+)$/, async (ctx) => {
    const p = AD_PACKAGES[ctx.match[1]];
    if (!p) return;
    const total = await audienceCount(env, 'all');
    if (p.people && p.people > total) return ctx.answerCbQuery(`В боте пока ${total} пользователей — выберите пакет поменьше или «Все пользователи».`, { show_alert: true });
    await clearState(env, ctx.from.id);
    await setState(env, ctx.from.id, 'ad_creative', { pkg: ctx.match[1] });
    await ctx.reply(`Пакет: <b>${p.title}</b> — ${p.stars} ⭐\n\nОтправьте рекламное сообщение (текст, фото или видео с подписью):`);
  });
  const adDraft = async (uid, d, runAt) => {
    const p = AD_PACKAGES[d.pkg];
    const r = await qRun(env, "INSERT INTO ads(user_id, pkg, recipients, stars, chat_id, msg_id, link, run_at, status, created) VALUES(?,?,?,?,?,?,?,?,'draft',?)",
      uid, d.pkg, p.people, p.stars, d.chat, d.mid, d.link, runAt, now());
    const id = r.meta.last_row_id;
    await safeSend(env, uid, '👀 Так увидят вашу рекламу:');
    await env.TELEGRAM.copyMessage(uid, d.chat, d.mid, adBtn(d.link)).catch(() => {});
    await env.TELEGRAM.sendMessage(uid, `📢 <b>Заказ рекламы #${id}</b>\n\nОхват: ${p.title}\n🔗 ${esc(d.link)}\n` +
      `🕒 Запуск: ${runAt ? fmtDt(runAt) : 'сразу после модерации'}\n💰 К оплате: <b>${p.stars} ⭐</b>`,
    { ...ik([cb(`⭐ Оплатить ${p.stars} ⭐`, `ad:pay:${id}`), cb('❌ Отмена', `ad:cancel:${id}`)]), ...NOPREVIEW });
  };
  bot.action(/^ad:(now|later)$/, async (ctx) => {
    const st = await getState(env, ctx.from.id);
    if (!st?.data.link) return ctx.answerCbQuery('Начните заново: «📢 Купить рекламу»', { show_alert: true });
    if (ctx.match[1] === 'now') {
      await clearState(env, ctx.from.id);
      return adDraft(ctx.from.id, st.data, 0);
    }
    await setState(env, ctx.from.id, 'ad_time');
    const t = msk(now() + 86400);
    await ctx.reply('Введите дату и время запуска по МСК в формате <code>ДД.ММ.ГГГГ ЧЧ:ММ</code>\n' +
      `Например: <code>${pad(t.getUTCDate())}.${pad(t.getUTCMonth() + 1)}.${t.getUTCFullYear()} 20:00</code>`);
  });
  bot.action(/^ad:cancel:(\d+)$/, async (ctx) => {
    await qRun(env, "UPDATE ads SET status='cancelled' WHERE id=? AND user_id=? AND status='draft'", Number(ctx.match[1]), ctx.from.id);
    await ctx.editMessageText('Заказ отменён.').catch(() => {});
  });
  bot.action(/^ad:pay:(\d+)$/, async (ctx) => {
    const ad = await q1(env, 'SELECT * FROM ads WHERE id=? AND user_id=?', Number(ctx.match[1]), ctx.from.id);
    if (!ad || ad.status !== 'draft') return ctx.answerCbQuery('Заказ недоступен для оплаты', { show_alert: true });
    const p = AD_PACKAGES[ad.pkg];
    await invoice(ctx, `Реклама: ${p.title}`, 'Рассылка вашего объявления пользователям бота', `ad:${ad.id}`, p.title, ad.stars);
  });
  const adInfo = (ad) => {
    const st = { moderation: '🟡 на модерации', scheduled: '🕒 запланирована', running: '🚀 идёт рассылка', done: '✅ завершена', rejected: '❌ отклонена' }[ad.status] || ad.status;
    return `📢 <b>Реклама #${ad.id}</b> · ${st}\nОхват: ${AD_PACKAGES[ad.pkg].title} · ${ad.stars} ⭐\n🔗 ${esc(ad.link)}\n🕒 Запуск: ${ad.run_at ? fmtDt(ad.run_at) : 'сразу после одобрения'}`;
  };
  const adAdminKb = (ad) => {
    const b = [];
    if (ad.status === 'moderation') b.push(cb('✅ Одобрить', `adr:ok:${ad.id}`));
    if (['moderation', 'scheduled'].includes(ad.status)) b.push(cb('❌ Отклонить + вернуть ⭐', `adr:no:${ad.id}`));
    return ik(b);
  };
  const adPaid = async (ctx) => {
    const sp = ctx.message.successful_payment;
    const id = Number(sp.invoice_payload.split(':')[1]);
    if (!await changed(env, "UPDATE ads SET status='moderation', charge_id=? WHERE id=? AND status IN ('draft','cancelled')", sp.telegram_payment_charge_id, id)) return;
    const ad = await q1(env, 'SELECT * FROM ads WHERE id=?', id);
    await ctx.reply(`✅ Оплачено! Реклама #${id} отправлена на модерацию. Сообщу, как только её проверят.`);
    for (const a of adminIds(env)) {
      await env.TELEGRAM.copyMessage(a, ad.chat_id, ad.msg_id, adBtn(ad.link)).catch(() => {});
      await safeSend(env, a, '💰 <b>Новая реклама на модерацию</b>\n\n' + adInfo(ad), { ...adAdminKb(ad), ...NOPREVIEW });
    }
  };
  bot.action('adm:ads', adminOnly(async (ctx) => {
    const rows = await qAll(env, "SELECT * FROM ads WHERE status IN ('moderation','scheduled','running') ORDER BY id DESC LIMIT 30");
    if (!rows.length) return ctx.reply('Активных рекламных заказов нет.');
    await ctx.reply('💰 <b>Рекламные заказы</b>', ik(rows.map((a) => cb(`#${a.id} · ${a.status} · ${a.stars} ⭐`, `adr:view:${a.id}`))));
  }));
  bot.action(/^adr:(\w+):(\d+)$/, adminOnly(async (ctx) => {
    const act = ctx.match[1];
    const ad = await q1(env, 'SELECT * FROM ads WHERE id=?', Number(ctx.match[2]));
    if (!ad) return ctx.answerCbQuery('Не найдено', { show_alert: true });
    if (act === 'view') {
      await env.TELEGRAM.copyMessage(ctx.from.id, ad.chat_id, ad.msg_id, adBtn(ad.link)).catch(() => {});
      await ctx.reply(adInfo(ad), { ...adAdminKb(ad), ...NOPREVIEW });
    } else if (act === 'ok') {
      const n = now(), runAt = Math.max(ad.run_at, n);
      if (!await changed(env, "UPDATE ads SET status='scheduled', run_at=? WHERE id=? AND status='moderation'", runAt, ad.id)) {
        return ctx.answerCbQuery('Уже обработано', { show_alert: true });
      }
      const when = runAt === n ? 'в ближайшую минуту' : fmtDt(runAt);
      await safeSend(env, ad.user_id, `✅ Реклама #${ad.id} одобрена. Запуск: ${when}.`);
      await ctx.reply(`✅ Реклама #${ad.id} одобрена. Запуск: ${when}.`);
    } else if (act === 'no') {
      if (!await changed(env, "UPDATE ads SET status='rejected' WHERE id=? AND status IN ('moderation','scheduled')", ad.id)) {
        return ctx.answerCbQuery('Уже обработано', { show_alert: true });
      }
      let refunded = true;
      try {
        await ctx.telegram.callApi('refundStarPayment', { user_id: ad.user_id, telegram_payment_charge_id: ad.charge_id });
      } catch (e) { console.error('refund failed', e.message); refunded = false; }
      await safeSend(env, ad.user_id, `❌ Реклама #${ad.id} отклонена модератором.` + (refunded ? ' ⭐ возвращены на ваш счёт.' : ' Напишите в поддержку для возврата.'));
      await ctx.reply(`❌ Реклама #${ad.id} отклонена. ` + (refunded ? 'Звёзды возвращены.' : '⚠️ Возврат не удался — верните вручную.'));
    }
  }));

  // ── Ввод по состояниям (должен быть последним) ──
  bot.on('message', async (ctx) => {
    const uid = ctx.from.id;
    const st = await getState(env, uid);
    if (!st) return;
    if (st.name.startsWith('adm_') && !isAdmin(env, uid)) return clearState(env, uid);
    const m = ctx.message;
    const text = m.text?.trim();
    const anyMessage = ['adm_bc', 'ad_creative'].includes(st.name);
    if (!anyMessage && !text) return ctx.reply('Нужен текст. Попробуйте ещё раз.');

    switch (st.name) {
      case 'topup': {
        const rub = Number(text);
        if (!/^\d+$/.test(text) || rub < MIN_TOPUP || rub > MAX_TOPUP) return ctx.reply(`Введите целое число от ${MIN_TOPUP} до ${MAX_TOPUP}.`);
        await clearState(env, uid);
        return topupInvoice(ctx, rub);
      }
      case 'promo': {
        const code = text.toUpperCase();
        const p = await q1(env, 'SELECT * FROM promos WHERE code=?', code);
        if (!p || p.uses_left <= 0) return ctx.reply('❌ Промокод не найден или закончился.');
        if (!await changed(env, 'INSERT OR IGNORE INTO promo_used(code, user_id) VALUES(?,?)', code, uid)) return ctx.reply('⚠️ Вы уже использовали этот промокод.');
        if (!await changed(env, 'UPDATE promos SET uses_left=uses_left-1 WHERE code=? AND uses_left>0', code)) return ctx.reply('❌ Промокод закончился.');
        let res;
        if (p.kind === 'rub') {
          await addBalance(env, uid, p.value);
          res = `+${money(p.value)} ₽ на баланс`;
        } else if (p.kind === 'days') {
          await qRun(env, 'UPDATE users SET expire=MAX(expire,?)+?, devices=MAX(devices,1) WHERE id=?', now(), Math.floor(p.value * 86400), uid);
          res = `+${money(p.value)} дн. подписки`;
        } else {
          await qRun(env, 'UPDATE users SET gb=gb+? WHERE id=?', p.value, uid);
          res = `+${money(p.value)} ГБ трафика`;
        }
        await clearState(env, uid);
        return ctx.reply(`✅ Промокод активирован: ${res}`);
      }
      case 'sup_reason': {
        await setState(env, uid, 'sup_text', { reason: text.slice(0, 100), tid: null });
        return ctx.reply('Теперь опишите проблему одним сообщением:');
      }
      case 'sup_text': {
        let { tid, reason } = st.data;
        const isNew = !tid;
        if (tid) {
          const t = await q1(env, 'SELECT * FROM tickets WHERE id=?', tid);
          if (!t || t.status !== 'open') { await clearState(env, uid); return ctx.reply('Тикет уже закрыт. Создайте новое обращение.'); }
        } else {
          tid = (await qRun(env, 'INSERT INTO tickets(user_id, reason, created) VALUES(?,?,?)', uid, reason, now())).meta.last_row_id;
        }
        await qRun(env, 'INSERT INTO ticket_msgs(ticket_id, sender, text, ts) VALUES(?,?,?,?)', tid, 'u', text, now());
        await clearState(env, uid);
        await ctx.reply(`✅ Обращение #${tid} ${isNew ? 'создано' : 'дополнено'}. Ответ придёт сюда, в бот.`);
        const u = await getUser(env, uid);
        for (const a of adminIds(env)) {
          await safeSend(env, a, `🎫 <b>Тикет #${tid}</b> ${isNew ? '(новый)' : '(новое сообщение)'}\nПричина: ${esc(reason)}\n` +
            `От: ${userLink(u)} <code>${u.id}</code>\n\n${esc(text.slice(0, 3000))}`, ticketKb(tid, u.id));
        }
        return;
      }
      case 'adm_value': {
        const { uid: target, act } = st.data;
        const num = Number(text.replace(',', '.'));
        if (act !== 'key' && act !== 'msg' && !Number.isFinite(num)) return ctx.reply('Нужно число. Попробуйте ещё раз.');
        if (['days', 'dev'].includes(act) && !Number.isInteger(num)) return ctx.reply('Нужно целое число. Попробуйте ещё раз.');
        if (act === 'days') await qRun(env, 'UPDATE users SET expire=MAX(expire,?)+? WHERE id=?', now(), num * 86400, target);
        else if (act === 'gb') await qRun(env, 'UPDATE users SET gb=MAX(0, gb+?) WHERE id=?', num, target);
        else if (act === 'dev') await setField(env, target, { devices: Math.max(0, num) });
        else if (act === 'bal') await addBalance(env, target, num);
        else if (act === 'key') await setField(env, target, { custom_key: text });
        else if (act === 'msg') {
          const ok = await safeSend(env, target, '✉️ <b>Сообщение от администрации:</b>\n\n' + esc(text));
          await clearState(env, uid);
          return ctx.reply(ok ? '✅ Отправлено' : '⚠️ Не удалось доставить (пользователь заблокировал бота)');
        }
        await clearState(env, uid);
        await ctx.reply('✅ Готово');
        return showCard(ctx, target);
      }
      case 'adm_find': {
        const t = text.replace(/^@/, '');
        const u = /^\d+$/.test(t) ? await getUser(env, Number(t)) : await q1(env, 'SELECT * FROM users WHERE lower(username)=?', t.toLowerCase());
        await clearState(env, uid);
        return u ? showCard(ctx, u.id) : ctx.reply('Пользователь не найден.');
      }
      case 'adm_reply': {
        const { tid } = st.data;
        const t = await q1(env, 'SELECT * FROM tickets WHERE id=?', tid);
        await qRun(env, 'INSERT INTO ticket_msgs(ticket_id, sender, text, ts) VALUES(?,?,?,?)', tid, 'a', text, now());
        const ok = await safeSend(env, t.user_id, `💬 <b>Ответ поддержки по тикету #${tid}:</b>\n\n${esc(text)}`, ik([cb('✉️ Ответить', `tku:${tid}`)]));
        await clearState(env, uid);
        return ctx.reply(ok ? '✅ Ответ отправлен' : '⚠️ Не удалось доставить (пользователь заблокировал бота)');
      }
      case 'adm_promo_new': {
        const parts = text.split(/\s+/);
        const [code, kind, val, uses] = parts;
        if (parts.length !== 4 || !['rub', 'days', 'gb'].includes(kind) || !Number.isFinite(Number(val)) || !Number.isInteger(Number(uses))) {
          return ctx.reply('Неверный формат. Пример: <code>SALE50 rub 50 100</code>');
        }
        await qRun(env, 'INSERT OR REPLACE INTO promos(code, kind, value, uses_left) VALUES(?,?,?,?)', code.toUpperCase(), kind, Number(val), Number(uses));
        await clearState(env, uid);
        return ctx.reply(`✅ Промокод <code>${esc(code.toUpperCase())}</code> создан`);
      }
      case 'adm_bc': {
        await setState(env, uid, 'adm_bc', { mid: m.message_id, chat: m.chat.id });
        return ctx.reply(`Отправить это сообщение ${AUD_NAMES[st.data.kind]} (${await audienceCount(env, st.data.kind)} чел.)?`,
          ik([cb('✅ Отправить', 'bcgo'), cb('❌ Отмена', 'bccancel')]));
      }
      case 'ad_creative': {
        if (!(m.text || m.photo || m.video || m.animation)) return ctx.reply('Нужен текст, фото или видео. Отправьте ещё раз.');
        await setState(env, uid, 'ad_link', { chat: m.chat.id, mid: m.message_id });
        return ctx.reply('Теперь отправьте ссылку для кнопки «🔗 Перейти» (начинается с https://):');
      }
      case 'ad_link': {
        if (!/^https?:\/\/\S+\.\S+$/.test(text) || text.length > 500) return ctx.reply('Нужна корректная ссылка вида https://example.com');
        await setState(env, uid, 'ad_time_or_now', { link: text });
        return ctx.reply('Когда запустить рекламу?', ik([cb('🚀 Запустить сразу (после модерации)', 'ad:now'), cb('🕒 В определённое время (МСК)', 'ad:later')]));
      }
      case 'ad_time': {
        const mt = text.match(/^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})$/);
        let ts = null;
        if (mt) {
          const [, dd, mo, yy, hh, mi] = mt.map(Number);
          const dt = new Date(Date.UTC(yy, mo - 1, dd, hh, mi));
          if (dt.getUTCDate() === dd && dt.getUTCMonth() === mo - 1 && dt.getUTCHours() === hh) ts = dt.getTime() / 1000 - 3 * 3600;
        }
        if (ts === null) return ctx.reply('Неверный формат. Пример: <code>15.01.2027 20:00</code>');
        if (ts < now() + 600) return ctx.reply('Время должно быть минимум через 10 минут от сейчас (МСК).');
        if (ts > now() + 60 * 86400) return ctx.reply('Можно планировать не дальше чем на 60 дней вперёд.');
        await clearState(env, uid);
        return adDraft(uid, st.data, ts);
      }
    }
  });

  return bot;
}

// ════════════ Точка входа ════════════
async function webhookSecret(token) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('webhook:' + token));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const prepare = async (env) => {
  if (!env.BOT_TOKEN) throw new Error('Не задан секрет BOT_TOKEN');
  if (!env.DB) throw new Error('Не подключена база D1 (binding DB)');
  await initDb(env);
  return { ...env, DB: env.DB, TELEGRAM: telegram(env.BOT_TOKEN) };
};

export default {
  async fetch(request, rawEnv) {
    const url = new URL(request.url);
    try {
      const env = await prepare(rawEnv);
      const secret = await webhookSecret(env.BOT_TOKEN);
      if (request.method === 'POST' && url.pathname === '/webhook') {
        if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== secret) return new Response('forbidden', { status: 403 });
        const update = await request.json();
        try { await buildBot(env).handle(update); }
        catch (e) {
          console.error('update failed', e.stack || e.message);
          const from = (update.message || update.callback_query)?.from?.id;
          if (from && isAdmin(env, from)) await safeSend(env, from, `⚠️ Ошибка: ${esc(e.message)}`);
        }
        return new Response('ok');
      }
      if (url.pathname === '/set-webhook') {
        await env.TELEGRAM.callApi('setWebhook', { url: `${url.origin}/webhook`, secret_token: secret,
          allowed_updates: ['message', 'callback_query', 'pre_checkout_query'] });
        const me = await env.TELEGRAM.callApi('getMe');
        const info = await env.TELEGRAM.callApi('getWebhookInfo');
        const admins = adminIds(env);
        return new Response(`OK, webhook установлен\nБот: @${me.username}\nАдрес: ${info.url}\nАдминов: ${admins.length}\n` +
          `Последняя ошибка Telegram: ${info.last_error_message || 'нет'}`, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
      return new Response('VPN bot is running. Open /set-webhook to register.');
    } catch (e) {
      console.error(e.stack || e.message);
      return new Response('Ошибка: ' + (url.pathname === '/set-webhook' || !rawEnv.BOT_TOKEN || !rawEnv.DB ? e.message : 'см. логи'),
        { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
  },

  async scheduled(event, rawEnv, ctx) {
    ctx.waitUntil(prepare(rawEnv).then(runScheduler));
  },
};
