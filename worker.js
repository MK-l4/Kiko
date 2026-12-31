/**
 * VPN-бот на Node.js (Telegraf) — оплата только Telegram Stars, админ-панель, рассылки,
 * баны, блокировка ссылки, тикеты поддержки, ивент «Звездопад», продажа рекламы.
 *
 * Запуск:
 *   npm install
 *   node vpn_shop_bot.js
 */
'use strict';
const crypto = require('node:crypto');
const { Telegraf } = require('telegraf');
const { message } = require('telegraf/filters');

// ════════════════════════ НАСТРОЙКИ (правьте здесь) ════════════════════════
const BOT_TOKEN = process.env.BOT_TOKEN || '8302181422:AAHRPGPXaec-C2GleY7DOicgvMuxDQ6gPv8';
const BOT_USERNAME = process.env.BOT_USERNAME || 'Release_vpn_bot'; // без @ — ЗАМЕНИТЕ на реальный юзернейм бота
const ADMIN_IDS = (process.env.ADMIN_IDS || '123456789,5366832343').split(',').map((s) => s.trim()).filter(Boolean).map(Number);

// ▼▼▼ ВАШ КЛЮЧ. {uuid} заменится на уникальный UUID пользователя. ▼▼▼
const VPN_KEY_TEMPLATE = 'ВАШ КЛЮЧ 🚀';
// пример: 'vless://{uuid}@example.com:443?security=reality&...#Release'
// ▲▲▲ Если ключ один на всех — просто вставьте его без {uuid}. ▲▲▲

const STAR_RUB = 1.5; // сколько рублей стоит 1 звезда ⭐ (конвертация ₽ → ⭐)
const MIN_TOPUP = 5;
const MAX_TOPUP = 10000;
const TOPUP_PRESETS = [5, 15, 50, 100, 250, 500];
const REF_PERCENT = 5; // % от пополнений друзей на баланс пригласившему
const TRIAL_DAYS = 1, TRIAL_GB = 3, TRIAL_DEVICES = 1;

const TARIFFS = {
  m1: { title: '1 месяц', rub: 5, days: 30, gb: 50, devices: 5 },
  m3: { title: '3 месяца', rub: 15, days: 90, gb: 200, devices: 10 },
};
const SUPPORT_REASONS = ['Не работает VPN', 'Проблема с оплатой', 'Вопрос по тарифу', 'Не приходит ключ', 'Другая причина'];
const PRIVACY_URL = 'https://example.com/privacy';
const TERMS_URL = 'https://example.com/terms';
const DB_PATH = 'vpn_shop.db';

// ── 🌠 Звездопад: сложности ──
// cap — максимум дней за игру; tick — секунд между шагами падения; ticks — число шагов;
// spawn — сколько предметов появляется за шаг (случайно из набора); trap — доля ловушек
const ROWS = 5, COLS = 4;
const DYNAMITE_SHARE = 0.3; // какая часть ловушек — динамит (остальное — мины)
const DIFFS = {
  easy: { title: '🟢 Лёгкая', cap: 1, tick: 1.5, ticks: 20, spawn: [0, 1, 1], trap: 0.15 },
  medium: { title: '🟡 Средняя', cap: 2, tick: 1.3, ticks: 22, spawn: [1, 1, 2], trap: 0.3 },
  hard: { title: '🟠 Сложная', cap: 4, tick: 1.15, ticks: 24, spawn: [1, 2, 2], trap: 0.4 },
  hardcore: { title: '🔴 Хардкор', cap: 5, tick: 1.05, ticks: 26, spawn: [1, 2, 3], trap: 0.5 },
};

// ── 📢 Реклама: пакеты (people=0 → всем пользователям бота), цена в звёздах ──
const AD_PACKAGES = {
  a100: { title: '100 человек', people: 100, stars: 50 },
  a500: { title: '500 человек', people: 500, stars: 200 },
  a1000: { title: '1000 человек', people: 1000, stars: 350 },
  aall: { title: 'Все пользователи', people: 0, stars: 600 },
};
// ═══════════════════════════════════════════════════════════════════════════

const bot = new Telegraf(BOT_TOKEN, { handlerTimeout: 120_000 });

// parse_mode=HTML по умолчанию для всех сообщений бота
const _callApi = bot.telegram.callApi.bind(bot.telegram);
bot.telegram.callApi = (method, payload = {}, ...rest) => {
  if ((method === 'sendMessage' || method === 'editMessageText') && payload.parse_mode === undefined) {
    payload = { ...payload, parse_mode: 'HTML' };
  }
  return _callApi(method, payload, ...rest);
};

// ═══════════════════════════ Утилиты ═══════════════════════════
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const money = (x) => String(Math.round(Number(x) * 100) / 100);
const starsFor = (rub) => Math.max(1, Math.ceil(rub / STAR_RUB - 1e-9));
const price = (rub) => `${money(rub)} ₽ / ${starsFor(rub)} ⭐`;
const pad = (n) => String(n).padStart(2, '0');
const fmtDt = (ts) => {
  const d = new Date((ts + 3 * 3600) * 1000); // МСК = UTC+3
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} МСК`;
};
const devWord = (n) => {
  n = Number(n);
  if (n % 10 === 1 && n % 100 !== 11) return 'устройство';
  if ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)) return 'устройства';
  return 'устройств';
};
const isAdmin = (id) => ADMIN_IDS.includes(id);
const rnd = Math.random;
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const sample = (arr, n) => shuffle([...arr]).slice(0, n);
const choice = (arr) => arr[Math.floor(rnd() * arr.length)];
const retryAfter = (e) => e?.response?.parameters?.retry_after;

async function withRetry(fn) {
  for (let i = 0; i < 2; i++) {
    try { return await fn(); } catch (e) {
      const ra = retryAfter(e);
      if (ra && i === 0) { await sleep(ra * 1000); continue; }
      throw e;
    }
  }
}

// inline-клавиатуры: cb/url — кнопки, ik(buttons, ...layout) — раскладка по рядам
const cb = (text, data) => ({ text, callback_data: data });
const urlBtn = (text, url) => ({ text, url });
function ik(buttons, ...layout) {
  if (!layout.length) layout = [1];
  const rows = [];
  let i = 0, li = 0;
  while (i < buttons.length) {
    const n = layout[Math.min(li, layout.length - 1)];
    rows.push(buttons.slice(i, i + n));
    i += n; li++;
  }
  return { reply_markup: { inline_keyboard: rows } };
}
const menuBtn = () => cb('⬅️ В меню', 'menu');

const mainMenu = (uid) => {
  const t = ['🛒 Купить VPN', '👤 Мой VPN', '🎁 Пробный период', '💳 Пополнить', '🌠 Звездопад',
    '🎟 Промокод', '👥 Партнёрка', '📢 Купить рекламу', '📄 Документы', '🆘 Поддержка'];
  const rows = [];
  for (let i = 0; i < t.length; i += 2) rows.push(t.slice(i, i + 2).map((x) => ({ text: x })));
  if (isAdmin(uid)) rows.push([{ text: '🛠 Админ-панель' }]);
  return { reply_markup: { keyboard: rows, resize_keyboard: true } };
};

const WELCOME = (name) => `👋 Привет, ${esc(name)}!\n\nЭто быстрый и стабильный VPN.\n\n` +
  '🚀 Высокая скорость\n📱 Несколько устройств на одной подписке\n🆘 Поддержка прямо в боте\n\n' +
  'Выберите действие в меню ниже 👇';

// простая FSM (в памяти): состояние + данные на пользователя
const FSM = new Map();
const fsm = (uid) => { if (!FSM.has(uid)) FSM.set(uid, { name: null, data: {} }); return FSM.get(uid); };
const setState = (uid, name, data) => { const s = fsm(uid); s.name = name; if (data) Object.assign(s.data, data); };
const clearState = (uid) => FSM.delete(uid);

async function safeSend(uid, text, extra = {}) {
  try { await bot.telegram.sendMessage(uid, text, extra); return true; } catch { return false; }
}
const NOPREVIEW = { link_preview_options: { is_disabled: true } };

// ═══════════════════════════ База данных ═══════════════════════════
let db;
try {
  const { DatabaseSync } = require('node:sqlite'); // Node 22.5+
  db = new DatabaseSync(DB_PATH);
} catch {
  const Database = require('better-sqlite3'); // запасной вариант
  db = new Database(DB_PATH);
}
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT, first_name TEXT,
  balance REAL DEFAULT 0, ref_by INTEGER, invited INTEGER DEFAULT 0, ref_earned REAL DEFAULT 0,
  trial_used INTEGER DEFAULT 0, expire INTEGER DEFAULT 0, gb REAL DEFAULT 0, devices INTEGER DEFAULT 0,
  uuid TEXT, custom_key TEXT, key_blocked INTEGER DEFAULT 0, banned INTEGER DEFAULT 0, created INTEGER);
CREATE TABLE IF NOT EXISTS promos(code TEXT PRIMARY KEY, kind TEXT, value REAL, uses_left INTEGER);
CREATE TABLE IF NOT EXISTS promo_used(code TEXT, user_id INTEGER, PRIMARY KEY(code, user_id));
CREATE TABLE IF NOT EXISTS payments(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER,
  rub INTEGER, stars INTEGER, charge_id TEXT, ts INTEGER);
CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER,
  reason TEXT, status TEXT DEFAULT 'open', created INTEGER);
CREATE TABLE IF NOT EXISTS ticket_msgs(id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER,
  sender TEXT, text TEXT, ts INTEGER);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, start_ts INTEGER, end_ts INTEGER,
  attempts INTEGER, active INTEGER DEFAULT 1, days_given INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS game_plays(event_id INTEGER, user_id INTEGER, plays INTEGER DEFAULT 0,
  PRIMARY KEY(event_id, user_id));
CREATE TABLE IF NOT EXISTS ads(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, pkg TEXT, recipients INTEGER,
  stars INTEGER, chat_id INTEGER, msg_id INTEGER, link TEXT, run_at INTEGER DEFAULT 0, status TEXT,
  charge_id TEXT, sent INTEGER DEFAULT 0, failed INTEGER DEFAULT 0, created INTEGER);
CREATE TABLE IF NOT EXISTS ad_deliveries(ad_id INTEGER, user_id INTEGER, PRIMARY KEY(ad_id, user_id));
`);

const get = (sql, ...a) => db.prepare(sql).get(...a);
const all = (sql, ...a) => db.prepare(sql).all(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const getUser = (uid) => get('SELECT * FROM users WHERE id=?', uid);
const setField = (uid, obj) => {
  const keys = Object.keys(obj);
  run(`UPDATE users SET ${keys.map((k) => `${k}=?`).join(', ')} WHERE id=?`, ...keys.map((k) => obj[k]), uid);
};

// ═══════════════════════════ Хук панели ═══════════════════════════
/**
 * ХУК ДЛЯ ВАШЕЙ VPN-ПАНЕЛИ. Вызывается после любого изменения дней / ГБ / устройств /
 * блокировки ссылки / бана. Добавьте сюда запрос к API панели (Marzban, 3x-ui, Remnawave…),
 * чтобы реально применить лимиты. Поля: u.expire, u.gb, u.devices, u.key_blocked, u.banned.
 * Если ссылка заблокирована или пользователь забанен — отключите его в панели.
 */
async function syncPanel(uid) {
  const u = getUser(uid);
  console.log(`sync_panel uid=${uid} expire=${u.expire} gb=${u.gb} dev=${u.devices} locked=${u.key_blocked} banned=${u.banned}`);
}

// ═══════════════════════════ Логика пользователей ═══════════════════════════
const isActive = (u) => u.expire > now();
const userKey = (u) => u.custom_key || VPN_KEY_TEMPLATE.replaceAll('{uuid}', u.uuid);
const userLink = (u) => `<a href="tg://user?id=${u.id}">${esc(u.first_name || 'user')}</a>` + (u.username ? ` @${esc(u.username)}` : '');

function applyPlan(uid, days, gb, devices) {
  const u = getUser(uid);
  const n = now();
  if (u.expire > n) setField(uid, { expire: u.expire + days * 86400, gb: u.gb + gb, devices: Math.max(u.devices, devices) });
  else setField(uid, { expire: n + days * 86400, gb, devices });
}

function addDays(uid, days) {
  const u = getUser(uid);
  const n = now();
  if (u.expire > n) setField(uid, { expire: u.expire + days * 86400 });
  else setField(uid, { expire: n + days * 86400, gb: Math.max(u.gb, TRIAL_GB), devices: Math.max(u.devices, TRIAL_DEVICES) });
}

function cardText(u, header = '👤 <b>Карточка пользователя</b>') {
  const n = now();
  let sub;
  if (!u.expire) sub = 'нет';
  else if (u.expire > n) sub = `активна до ${fmtDt(u.expire)}`;
  else sub = `истекла ${fmtDt(u.expire)}`;
  let key = u.custom_key ? 'кастомный' : 'общий шаблон';
  if (u.key_blocked) key += ' · 🔒 ЗАБЛОКИРОВАН';
  return `${header}\n\n🆔 <code>${u.id}</code>\n${userLink(u)}\n` +
    `💰 Баланс: ${money(u.balance)} ₽\n📅 Подписка: ${sub}\n` +
    `📦 Трафик: ${money(u.gb)} ГБ\n📱 Устройств: ${u.devices}\n🔑 Ключ: ${key}\n` +
    `👥 Приглашено: ${u.invited} (заработано ${money(u.ref_earned)} ₽)` +
    (u.ref_by ? `\n🔗 Пригласил: <code>${u.ref_by}</code>` : '') +
    `\n🕒 Регистрация: ${fmtDt(u.created)}` +
    (u.banned ? '\n\n🚫 <b>ЗАБЛОКИРОВАН В БОТЕ</b>' : '');
}

function cardKb(u) {
  const id = u.id;
  const b = [
    cb('➕ Дни', `a:days:${id}`), cb('➕ ГБ', `a:gb:${id}`),
    cb('📱 Устройства', `a:dev:${id}`), cb('💰 Баланс', `a:bal:${id}`),
    cb('🔑 Выдать ключ', `a:key:${id}`),
  ];
  if (u.custom_key) b.push(cb('♻️ Сбросить ключ', `a:keyreset:${id}`));
  b.push(cb(u.key_blocked ? '🔓 Разблокировать ссылку' : '🔒 Заблокировать ссылку', `a:lock:${id}`));
  b.push(cb(u.banned ? '✅ Разбанить' : '🚫 Заблокировать в боте', `a:ban:${id}`));
  b.push(cb('✉️ Написать', `a:msg:${id}`));
  return ik(b, 2, 2, 2, 1, 1, 1);
}

async function register(tg, ref) {
  const u = getUser(tg.id);
  const username = tg.username ?? null, first = tg.first_name ?? null;
  if (u) {
    if (u.username !== username || u.first_name !== first) setField(tg.id, { username, first_name: first });
    return;
  }
  let refBy = null;
  if (ref && ref !== tg.id && getUser(ref)) {
    refBy = ref;
    run('UPDATE users SET invited=invited+1 WHERE id=?', ref);
  }
  run('INSERT INTO users(id, username, first_name, ref_by, uuid, created) VALUES(?,?,?,?,?,?)',
    tg.id, username, first, refBy, crypto.randomUUID(), now());
  const nu = getUser(tg.id);
  for (const a of ADMIN_IDS) await safeSend(a, cardText(nu, '🆕 <b>Новый пользователь</b>'), cardKb(nu));
}

// ═══════════════════════════ Middleware ═══════════════════════════
// автоматический answerCbQuery, если хендлер сам не ответил
bot.use(async (ctx, next) => {
  if (!ctx.callbackQuery) return next();
  const orig = ctx.answerCbQuery.bind(ctx);
  let answered = false;
  ctx.answerCbQuery = (...a) => { answered = true; return orig(...a).catch(() => {}); };
  await next();
  if (!answered) await orig().catch(() => {});
});

// регистрация + проверка бана
bot.use(async (ctx, next) => {
  if ((!ctx.message && !ctx.callbackQuery) || !ctx.from || ctx.from.is_bot) return next();
  let ref = null;
  const t = ctx.message?.text;
  if (t && t.startsWith('/start ')) {
    const arg = t.split(/\s+/)[1];
    if (/^ref\d+$/.test(arg)) ref = Number(arg.slice(3));
  }
  await register(ctx.from, ref);
  const u = getUser(ctx.from.id);
  const paying = ctx.message && ctx.message.successful_payment;
  if (u.banned && !isAdmin(ctx.from.id) && !paying) {
    if (ctx.message) await ctx.reply('🚫 Вы заблокированы в этом боте.');
    else await ctx.answerCbQuery('🚫 Вы заблокированы', { show_alert: true });
    return;
  }
  return next();
});

const adminOnly = (fn) => (ctx, next) => (isAdmin(ctx.from?.id) ? fn(ctx) : next && next());

// ═══════════════════════════ Меню ═══════════════════════════
bot.start(async (ctx) => {
  clearState(ctx.from.id);
  await ctx.reply(WELCOME(ctx.from.first_name), mainMenu(ctx.from.id));
});

bot.action('menu', async (ctx) => {
  clearState(ctx.from.id);
  await ctx.deleteMessage().catch(() => {});
  await ctx.reply(WELCOME(ctx.from.first_name), mainMenu(ctx.from.id));
});

// ═══════════════════════════ Купить VPN ═══════════════════════════
function tariffsText() {
  const lines = ['🛒 <b>Выберите тариф</b>\n'];
  for (const t of Object.values(TARIFFS)) {
    lines.push(`◻️ <b>${t.title}</b> — ${price(t.rub)}\n    ${t.gb} ГБ трафика · ${t.devices} ${devWord(t.devices)}`);
  }
  lines.push('\nНажмите на тариф для оплаты с баланса 👇');
  return lines.join('\n');
}
const tariffsKb = () => ik([
  ...Object.entries(TARIFFS).map(([k, t]) => cb(`${t.title} · ${t.rub} ₽`, `buy:${k}`)), menuBtn(),
]);

bot.hears('🛒 Купить VPN', async (ctx) => { clearState(ctx.from.id); await ctx.reply(tariffsText(), tariffsKb()); });
bot.action('tariffs', async (ctx) => { await ctx.reply(tariffsText(), tariffsKb()); });

bot.action(/^buy:(\w+)$/, async (ctx) => {
  const t = TARIFFS[ctx.match[1]];
  if (!t) return;
  let u = getUser(ctx.from.id);
  if (u.balance + 1e-9 < t.rub) {
    const need = Math.ceil(t.rub - u.balance);
    await ctx.reply(`Недостаточно средств. Тариф «${t.title}» — ${price(t.rub)}.\nВаш баланс: ${money(u.balance)} ₽.`,
      ik([cb(`⭐ Пополнить на ${need} ₽ (${starsFor(need)} ⭐)`, `topup:${Math.max(need, MIN_TOPUP)}`),
        cb('💳 Другая сумма', 'topup_custom'), menuBtn()]));
    return;
  }
  setField(u.id, { balance: Math.round((u.balance - t.rub) * 100) / 100 });
  applyPlan(u.id, t.days, t.gb, t.devices);
  await syncPanel(u.id);
  u = getUser(u.id);
  await ctx.reply(`✅ Тариф «${t.title}» активирован!\n⏳ До: <b>${fmtDt(u.expire)}</b>\nКлюч — в разделе «👤 Мой VPN».`);
});

// ═══════════════════════════ Мой VPN / пробный период ═══════════════════════════
bot.hears('👤 Мой VPN', async (ctx) => {
  clearState(ctx.from.id);
  const u = getUser(ctx.from.id);
  let text = `👤 <b>Мой VPN</b>\n\n💰 Баланс: ${money(u.balance)} ₽\n\n`;
  if (!u.expire) text += '⚪️ Подписки пока нет. Купите тариф или активируйте пробный период.';
  else if (!isActive(u)) text += `🔴 Истекла\n⏳ До: ${fmtDt(u.expire)}`;
  else if (u.key_blocked) text += '🔒 <b>Ваша ссылка заблокирована администратором.</b>\nЕсли это ошибка — напишите в «🆘 Поддержка».';
  else {
    text += `🟢 Активна\n⏳ До: ${fmtDt(u.expire)}\n📦 Трафик: ${money(u.gb)} ГБ\n📱 Устройств: ${u.devices}\n\n` +
      `🔑 Ваш ключ (нажмите, чтобы скопировать):\n<code>${esc(userKey(u))}</code>`;
  }
  await ctx.reply(text, ik([cb('🔄 Продлить', 'tariffs'), menuBtn()]));
});

bot.hears('🎁 Пробный период', async (ctx) => {
  clearState(ctx.from.id);
  let u = getUser(ctx.from.id);
  if (u.trial_used) return ctx.reply('⚠️ Пробный период уже был использован.');
  setField(u.id, { trial_used: 1 });
  applyPlan(u.id, TRIAL_DAYS, TRIAL_GB, TRIAL_DEVICES);
  await syncPanel(u.id);
  u = getUser(u.id);
  await ctx.reply(`🎁 Пробный период активирован!\n⏳ До: <b>${fmtDt(u.expire)}</b>\n` +
    `📦 ${TRIAL_GB} ГБ · 📱 ${TRIAL_DEVICES} ${devWord(TRIAL_DEVICES)}\n\nКлюч — в разделе «👤 Мой VPN».`);
});

// ═══════════════════════════ Пополнение (Telegram Stars) ═══════════════════════════
bot.hears('💳 Пополнить', async (ctx) => {
  clearState(ctx.from.id);
  const u = getUser(ctx.from.id);
  const b = TOPUP_PRESETS.map((a) => cb(`${a} ₽ · ${starsFor(a)} ⭐`, `topup:${a}`));
  b.push(cb('✏️ Своя сумма', 'topup_custom'), menuBtn());
  await ctx.reply(`⭐ <b>Пополнение баланса</b>\n\n💰 Баланс: ${money(u.balance)} ₽\n` +
    `Курс: 1 ⭐ = ${money(STAR_RUB)} ₽\nОплата только Telegram Stars.\n` +
    `Сумма: от ${MIN_TOPUP} до ${MAX_TOPUP} ₽.\n\nВыберите сумму 👇`, ik(b, 2, 2, 2, 1, 1));
});

bot.action('topup_custom', async (ctx) => {
  setState(ctx.from.id, 'topup');
  await ctx.reply(`Введите сумму в рублях (${MIN_TOPUP}–${MAX_TOPUP}):`);
});

async function sendInvoice(uid, rub) {
  const stars = starsFor(rub);
  await bot.telegram.sendInvoice(uid, {
    title: `Пополнение на ${rub} ₽`,
    description: `Пополнение баланса на ${rub} ₽ (${stars} ⭐)`,
    payload: `topup:${rub}`,
    provider_token: '',
    currency: 'XTR',
    prices: [{ label: `${rub} ₽`, amount: stars }],
  });
}

bot.action(/^topup:(\d+)$/, async (ctx) => { await sendInvoice(ctx.from.id, Number(ctx.match[1])); });
bot.on('pre_checkout_query', (ctx) => ctx.answerPreCheckoutQuery(true));

bot.on(message('successful_payment'), async (ctx) => {
  const sp = ctx.message.successful_payment;
  if (sp.invoice_payload.startsWith('ad:')) return adPaid(ctx);
  const rub = Number(sp.invoice_payload.split(':')[1]);
  const u = getUser(ctx.from.id);
  setField(u.id, { balance: Math.round((u.balance + rub) * 100) / 100 });
  run('INSERT INTO payments(user_id, rub, stars, charge_id, ts) VALUES(?,?,?,?,?)',
    u.id, rub, sp.total_amount, sp.telegram_payment_charge_id, now());
  await ctx.reply(`✅ Баланс пополнен на ${rub} ₽.\n💰 Сейчас: ${money(getUser(u.id).balance)} ₽`);
  if (u.ref_by) {
    const bonus = Math.round(rub * REF_PERCENT) / 100;
    const r = getUser(u.ref_by);
    setField(r.id, { balance: Math.round((r.balance + bonus) * 100) / 100, ref_earned: Math.round((r.ref_earned + bonus) * 100) / 100 });
    await safeSend(r.id, `💸 Ваш друг пополнил баланс — вам +${money(bonus)} ₽ (${REF_PERCENT}%)`);
  }
  for (const a of ADMIN_IDS) await safeSend(a, `💰 Пополнение: ${userLink(u)} — ${rub} ₽ (${sp.total_amount} ⭐)`);
});

// ═══════════════════════════ Промокод / Партнёрка / Документы ═══════════════════════════
bot.hears('🎟 Промокод', async (ctx) => {
  setState(ctx.from.id, 'promo');
  await ctx.reply('🎟 <b>Промокод</b>\n\nОтправьте промокод одним сообщением 👇', ik([menuBtn()]));
});

bot.hears('👥 Партнёрка', async (ctx) => {
  clearState(ctx.from.id);
  const u = getUser(ctx.from.id);
  await ctx.reply(`👥 <b>Партнёрская программа</b>\n\nПриглашайте друзей и получайте ${REF_PERCENT}% ` +
    `с каждого их пополнения — сразу на баланс 💸\n\n🔗 Ваша ссылка:\n` +
    `<code>https://t.me/${BOT_USERNAME}?start=ref${u.id}</code>\n\n` +
    `📊 Приглашено: ${u.invited}\n💰 Заработано: ${money(u.ref_earned)} ₽`);
});

bot.hears('📄 Документы', async (ctx) => {
  clearState(ctx.from.id);
  await ctx.reply('📄 <b>Документы и правовая информация</b>\n\nОзнакомьтесь с условиями использования ' +
    'сервиса и политикой обработки данных.',
  ik([urlBtn('🔒 Политика конфиденциальности', PRIVACY_URL), urlBtn('📜 Пользовательское соглашение', TERMS_URL),
    cb('💳 Тарифы', 'tariffs'), menuBtn()]));
});

// ═══════════════════════════ Поддержка (тикеты) ═══════════════════════════
bot.hears('🆘 Поддержка', async (ctx) => {
  clearState(ctx.from.id);
  const b = SUPPORT_REASONS.map((r, i) => cb((i === SUPPORT_REASONS.length - 1 ? '✍️ ' : '') + r, `sup:${i}`));
  b.push(cb('📨 Мои обращения', 'mytickets'), menuBtn());
  await ctx.reply('🆘 <b>Поддержка</b>\n\nВыберите причину обращения 👇', ik(b));
});

bot.action(/^sup:(\d+)$/, async (ctx) => {
  const i = Number(ctx.match[1]);
  if (i === SUPPORT_REASONS.length - 1) {
    setState(ctx.from.id, 'sup_reason');
    await ctx.reply('Напишите причину обращения (кратко):');
  } else {
    setState(ctx.from.id, 'sup_text', { reason: SUPPORT_REASONS[i], tid: null });
    await ctx.reply(`Причина: <b>${SUPPORT_REASONS[i]}</b>\n\nОпишите проблему одним сообщением:`);
  }
});

bot.action('mytickets', async (ctx) => {
  const rows = all('SELECT * FROM tickets WHERE user_id=? ORDER BY id DESC LIMIT 5', ctx.from.id);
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
  const t = get('SELECT * FROM tickets WHERE id=? AND user_id=?', tid, ctx.from.id);
  if (!t || t.status !== 'open') return ctx.answerCbQuery('Тикет закрыт. Создайте новое обращение.', { show_alert: true });
  setState(ctx.from.id, 'sup_text', { tid, reason: t.reason });
  await ctx.reply(`Напишите сообщение по тикету #${tid}:`);
});

const ticketKb = (tid, uid) => ik([cb('✉️ Ответить', `t:reply:${tid}`), cb('✅ Закрыть', `t:close:${tid}`),
  cb('👤 Профиль', `a:card:${uid}`)], 2, 1);

async function notifyTicket(tid, text, isNew) {
  const t = get('SELECT * FROM tickets WHERE id=?', tid);
  const u = getUser(t.user_id);
  const msg = `🎫 <b>Тикет #${tid}</b> ${isNew ? '(новый)' : '(новое сообщение)'}\n` +
    `Причина: ${esc(t.reason)}\nОт: ${userLink(u)} <code>${u.id}</code>\n\n${esc(text)}`;
  for (const a of ADMIN_IDS) await safeSend(a, msg, ticketKb(tid, u.id));
}

// ═══════════════════════════ Админ-панель ═══════════════════════════
const adminKb = () => ik([
  cb('📊 Статистика', 'adm:stats'), cb('🔎 Найти пользователя', 'adm:find'), cb('📢 Рассылка', 'adm:bc'),
  cb('🎟 Промокоды', 'adm:promos'), cb('🎫 Тикеты', 'adm:tickets'), cb('🚫 Забаненные', 'adm:banned'),
  cb('🌠 Ивент Звездопад', 'adm:event'), cb('💰 Реклама', 'adm:ads'),
], 2);

const openAdmin = adminOnly(async (ctx) => { clearState(ctx.from.id); await ctx.reply('🛠 <b>Админ-панель</b>', adminKb()); });
bot.command('admin', openAdmin);
bot.hears('🛠 Админ-панель', openAdmin);

bot.action('adm:stats', adminOnly(async (ctx) => {
  const n = now();
  const c = (sql, ...a) => get(sql, ...a).n;
  const pay = get('SELECT COALESCE(SUM(rub),0) r, COALESCE(SUM(stars),0) s FROM payments');
  const adr = get("SELECT COUNT(*) n, COALESCE(SUM(stars),0) s FROM ads WHERE status IN ('moderation','scheduled','running','done')");
  await ctx.reply(`📊 <b>Статистика</b>\n\n👥 Пользователей: ${c('SELECT COUNT(*) n FROM users')}\n` +
    `🟢 С активной подпиской: ${c('SELECT COUNT(*) n FROM users WHERE expire>?', n)}\n` +
    `🚫 Забанено: ${c('SELECT COUNT(*) n FROM users WHERE banned=1')}\n` +
    `🔒 Ссылка заблокирована: ${c('SELECT COUNT(*) n FROM users WHERE key_blocked=1')}\n` +
    `🎫 Открытых тикетов: ${c("SELECT COUNT(*) n FROM tickets WHERE status='open'")}\n` +
    `💰 Пополнений всего: ${pay.r} ₽ (${pay.s} ⭐)\n📢 Реклама: ${adr.n} шт. (${adr.s} ⭐)`);
}));

// ── карточка пользователя ──
async function showCard(ctx, uid, edit = false) {
  const u = getUser(uid);
  if (!u) return ctx.reply('Пользователь не найден.');
  if (edit) {
    try { return await ctx.editMessageText(cardText(u), cardKb(u)); } catch { return; }
  }
  return ctx.reply(cardText(u), cardKb(u));
}

bot.action(/^a:(\w+):(\d+)$/, adminOnly(async (ctx) => {
  const act = ctx.match[1], uid = Number(ctx.match[2]);
  const u = getUser(uid);
  if (!u) return ctx.answerCbQuery('Не найден', { show_alert: true });
  if (act === 'card') return showCard(ctx, uid);
  if (act === 'ban') {
    setField(uid, { banned: u.banned ? 0 : 1 });
    await syncPanel(uid);
    if (!u.banned) await safeSend(uid, '🚫 Вы заблокированы администратором.');
    return showCard(ctx, uid, true);
  }
  if (act === 'lock') {
    setField(uid, { key_blocked: u.key_blocked ? 0 : 1 });
    await syncPanel(uid);
    await safeSend(uid, u.key_blocked ? '🔓 Ваша ссылка снова доступна.'
      : '🔒 Ваша ссылка заблокирована администратором. Напишите в поддержку.');
    return showCard(ctx, uid, true);
  }
  if (act === 'keyreset') {
    setField(uid, { custom_key: null });
    await syncPanel(uid);
    return showCard(ctx, uid, true);
  }
  const prompts = {
    days: 'Сколько дней добавить? (отрицательное число — убавить)',
    gb: 'Сколько ГБ добавить? (отрицательное — убавить)',
    dev: 'Новое количество устройств (число):',
    bal: 'Сумма в ₽ для начисления (отрицательная — списать):',
    key: 'Отправьте ключ пользователя (текстом):',
    msg: 'Отправьте текст сообщения пользователю:',
  };
  if (!prompts[act]) return;
  setState(ctx.from.id, 'adm_value', { uid, act });
  await ctx.reply(prompts[act]);
}));

bot.action('adm:find', adminOnly(async (ctx) => {
  setState(ctx.from.id, 'adm_find');
  await ctx.reply('Отправьте ID или @username пользователя:');
}));

bot.action('adm:banned', adminOnly(async (ctx) => {
  const rows = all('SELECT * FROM users WHERE banned=1 OR key_blocked=1 LIMIT 30');
  if (!rows.length) return ctx.reply('Заблокированных нет.');
  const b = rows.map((u) => cb(`${(u.banned ? '🚫' : '') + (u.key_blocked ? '🔒' : '')} ${u.first_name || ''} ${u.id}`, `a:card:${u.id}`));
  await ctx.reply('🚫 бан · 🔒 ссылка заблокирована', ik(b));
}));

// ── промокоды ──
bot.action('adm:promos', adminOnly(async (ctx) => {
  const rows = all('SELECT * FROM promos');
  const text = '🎟 <b>Промокоды</b>\n\n' + (rows.map((p) =>
    `<code>${esc(p.code)}</code> · ${p.kind} ${money(p.value)} · осталось ${p.uses_left}`).join('\n') || 'Пока нет.');
  await ctx.reply(text, ik([cb('➕ Создать', 'adm:promo_new')]));
}));

bot.action('adm:promo_new', adminOnly(async (ctx) => {
  setState(ctx.from.id, 'adm_promo_new');
  await ctx.reply('Формат: <code>КОД ТИП ЗНАЧЕНИЕ АКТИВАЦИИ</code>\n' +
    'Типы: <b>rub</b> (на баланс), <b>days</b> (дни), <b>gb</b> (гигабайты)\nПример: <code>SALE50 rub 50 100</code>');
}));

// ── тикеты (админ) ──
function ticketHistory(tid) {
  const t = get('SELECT * FROM tickets WHERE id=?', tid);
  const u = getUser(t.user_id);
  const msgs = all('SELECT * FROM ticket_msgs WHERE ticket_id=? ORDER BY id DESC LIMIT 10', tid).reverse();
  let text = `🎫 <b>Тикет #${tid}</b> · ${t.status === 'open' ? '🟢 открыт' : '⚫️ закрыт'}\nПричина: ${esc(t.reason)}\nОт: ${userLink(u)}\n\n`;
  for (const x of msgs) text += `${x.sender === 'u' ? '👤' : '🛠'} ${esc(x.text)}\n\n`;
  return { text, extra: ticketKb(tid, u.id) };
}

bot.action('adm:tickets', adminOnly(async (ctx) => {
  const rows = all("SELECT t.*, u.first_name FROM tickets t JOIN users u ON u.id=t.user_id WHERE t.status='open' ORDER BY t.id DESC LIMIT 30");
  if (!rows.length) return ctx.reply('Открытых тикетов нет 🎉');
  await ctx.reply('🎫 <b>Открытые тикеты</b>',
    ik(rows.map((t) => cb(`#${t.id} · ${t.reason.slice(0, 25)} · ${t.first_name || ''}`, `t:view:${t.id}`))));
}));

bot.action(/^t:(\w+):(\d+)$/, adminOnly(async (ctx) => {
  const act = ctx.match[1], tid = Number(ctx.match[2]);
  const t = get('SELECT * FROM tickets WHERE id=?', tid);
  if (!t) return ctx.answerCbQuery('Не найден', { show_alert: true });
  if (act === 'view') {
    const h = ticketHistory(tid);
    await ctx.reply(h.text, h.extra);
  } else if (act === 'reply') {
    if (t.status !== 'open') return ctx.answerCbQuery('Тикет закрыт', { show_alert: true });
    setState(ctx.from.id, 'adm_reply', { tid });
    await ctx.reply(`Напишите ответ по тикету #${tid}:`);
  } else if (act === 'close') {
    run("UPDATE tickets SET status='closed' WHERE id=?", tid);
    await safeSend(t.user_id, `✅ Ваше обращение #${tid} закрыто. Если вопрос остался — создайте новое в «🆘 Поддержка».`);
    await ctx.reply(`✅ Тикет #${tid} закрыт`);
  }
}));

// ── рассылка ──
function audience(kind) {
  const n = now();
  let rows;
  if (kind === 'sub') rows = all('SELECT id FROM users WHERE banned=0 AND expire>?', n);
  else if (kind === 'nosub') rows = all('SELECT id FROM users WHERE banned=0 AND expire<=?', n);
  else rows = all('SELECT id FROM users WHERE banned=0');
  return rows.map((r) => r.id);
}
const AUD_NAMES = { all: 'всем', sub: 'с подпиской', nosub: 'без подписки' };

bot.action('adm:bc', adminOnly(async (ctx) => {
  await ctx.reply('📢 <b>Рассылка</b>\n\nКому отправить?', ik([
    cb(`👥 Всем (${audience('all').length})`, 'bc:all'),
    cb(`🟢 С подпиской (${audience('sub').length})`, 'bc:sub'),
    cb(`⚪️ Без подписки (${audience('nosub').length})`, 'bc:nosub'),
  ]));
}));

bot.action(/^bc:(all|sub|nosub)$/, adminOnly(async (ctx) => {
  setState(ctx.from.id, 'adm_bc', { kind: ctx.match[1], mid: null });
  await ctx.reply('Отправьте сообщение для рассылки (текст, фото, видео — уйдёт как есть):');
}));

bot.action('bccancel', adminOnly(async (ctx) => {
  clearState(ctx.from.id);
  await ctx.editMessageText('Рассылка отменена.').catch(() => {});
}));

bot.action('bcgo', adminOnly(async (ctx) => {
  const d = fsm(ctx.from.id).data;
  clearState(ctx.from.id);
  if (!d.mid) return ctx.answerCbQuery('Нет сообщения', { show_alert: true });
  await ctx.editMessageText('📤 Рассылка запущена…').catch(() => {});
  runBroadcast(ctx.from.id, d.chat, d.mid, d.kind).catch(console.error);
}));

async function runBroadcast(adminId, chat, mid, kind, text = null) {
  let ok = 0, fail = 0;
  for (const uid of audience(kind)) {
    try {
      await withRetry(() => (text ? bot.telegram.sendMessage(uid, text) : bot.telegram.copyMessage(uid, chat, mid)));
      ok++;
    } catch { fail++; }
    await sleep(50);
  }
  await safeSend(adminId, `✅ Рассылка завершена\nДоставлено: ${ok}\nНе доставлено: ${fail}`);
}

// ═══════════════════════════ 🌠 ЗВЕЗДОПАД (ивент) ═══════════════════════════
const GAMES = new Map();

function newGame(uid, chatId, msgId, diff, eventId) {
  const g = {
    uid, chatId, msgId, diff, eventId,
    grid: Array.from({ length: ROWS }, () => Array(COLS).fill(null)),
    stars: 0, hits: 0, boom: false, stopped: false,
    ticksLeft: DIFFS[diff].ticks, _t: null, _res: null,
  };
  g.wait = (ms) => new Promise((res) => { g._res = res; g._t = setTimeout(res, ms); });
  g.halt = () => { g.stopped = true; clearTimeout(g._t); if (g._res) g._res(); };
  g.step = () => { // всё падает на ряд вниз, сверху появляются новые предметы
    const cfg = DIFFS[g.diff];
    g.grid = [Array(COLS).fill(null), ...g.grid.slice(0, -1)];
    const n = choice(cfg.spawn);
    for (const col of sample([...Array(COLS).keys()], n)) {
      if (rnd() < cfg.trap) g.grid[0][col] = rnd() < DYNAMITE_SHARE ? '🧨' : '💣';
      else g.grid[0][col] = '⭐';
    }
  };
  return g;
}

function renderGame(g) {
  const cfg = DIFFS[g.diff];
  const text = `🌠 <b>Звездопад</b> · ${cfg.title}\n⭐ Поймано: <b>${g.stars}</b> · 💣 Мин: ${g.hits} · ⏱ ${g.ticksLeft}\n` +
    `🎁 Награда сейчас: +${Math.min(g.stars, cfg.cap)} дн. (макс. ${cfg.cap})`;
  const b = [];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) b.push(cb(g.grid[r][c] || '▫️', `g:${r}:${c}`));
  return { text, extra: ik(b, COLS) };
}

const activeEvent = () => get('SELECT * FROM events WHERE active=1 AND end_ts>? ORDER BY id DESC LIMIT 1', now());
const playsUsed = (eid, uid) => get('SELECT plays FROM game_plays WHERE event_id=? AND user_id=?', eid, uid)?.plays ?? 0;

bot.hears('🌠 Звездопад', async (ctx) => {
  clearState(ctx.from.id);
  const ev = activeEvent();
  if (!ev) {
    return ctx.reply('🌠 <b>Звездопад</b>\n\nСейчас ивента нет. Как только администратор его запустит — здесь можно будет ' +
      'сыграть и выиграть дни VPN. Следите за рассылкой!');
  }
  if (GAMES.has(ctx.from.id)) return ctx.reply('Игра уже идёт — доиграйте текущую 🌠');
  const left = ev.attempts - playsUsed(ev.id, ctx.from.id);
  let text = '🌠 <b>Звездопад</b>\n\nЛовите падающие ⭐ — нажимайте на них!\n' +
    '⭐ 1 звезда = 1 день VPN (не больше лимита сложности)\n💣 Мина: −1 ⭐\n' +
    '🧨 Динамит: взрыв — игра окончена, награда сгорает наполовину\n\n' +
    `⏳ Ивент до: ${fmtDt(ev.end_ts)}\n🎯 Попыток осталось: <b>${Math.max(left, 0)}</b>`;
  const b = [];
  if (left > 0) for (const [k, d] of Object.entries(DIFFS)) b.push(cb(`${d.title} · до +${d.cap} дн.`, `gs:${k}`));
  else text += '\n\nПопытки закончились 😔';
  b.push(menuBtn());
  await ctx.reply(text, ik(b));
});

bot.action(/^gs:(\w+)$/, async (ctx) => {
  const uid = ctx.from.id, key = ctx.match[1];
  if (!DIFFS[key]) return;
  const ev = activeEvent();
  if (!ev) return ctx.answerCbQuery('Ивент уже закончился', { show_alert: true });
  if (GAMES.has(uid)) return ctx.answerCbQuery('Игра уже идёт');
  if (playsUsed(ev.id, uid) >= ev.attempts) return ctx.answerCbQuery('Попытки закончились', { show_alert: true });
  run('INSERT INTO game_plays(event_id, user_id, plays) VALUES(?,?,1) ON CONFLICT(event_id, user_id) DO UPDATE SET plays=plays+1', ev.id, uid);
  const g = newGame(uid, ctx.chat.id, ctx.callbackQuery.message.message_id, key, ev.id);
  GAMES.set(uid, g);
  const r = renderGame(g);
  await ctx.editMessageText(r.text, r.extra);
  gameLoop(g).catch(console.error);
  await ctx.answerCbQuery('Поехали! 🌠');
});

bot.action(/^g:(\d+):(\d+)$/, async (ctx) => {
  const g = GAMES.get(ctx.from.id);
  if (!g || g.msgId !== ctx.callbackQuery.message.message_id) return ctx.answerCbQuery('Игра окончена');
  const r = Number(ctx.match[1]), c = Number(ctx.match[2]);
  const item = g.grid[r]?.[c];
  if (!item) return;
  g.grid[r][c] = null;
  if (item === '⭐') { g.stars++; await ctx.answerCbQuery('⭐ +1'); }
  else if (item === '💣') { g.stars = Math.max(0, g.stars - 1); g.hits++; await ctx.answerCbQuery('💣 Мина! −1 ⭐'); }
  else { g.boom = true; g.halt(); await ctx.answerCbQuery('🧨 БУМ!'); }
});

async function gameLoop(g) {
  const cfg = DIFFS[g.diff];
  try {
    while (g.ticksLeft > 0 && !g.stopped) {
      await g.wait(cfg.tick * 1000);
      if (g.stopped) break;
      g.ticksLeft--;
      g.step();
      const r = renderGame(g);
      try {
        await bot.telegram.editMessageText(g.chatId, g.msgId, undefined, r.text, r.extra);
      } catch (e) {
        const ra = retryAfter(e);
        if (ra) await sleep(ra * 1000);
      }
    }
  } catch (e) { console.error('game loop', e); }
  await gameFinish(g);
}

async function gameFinish(g) {
  GAMES.delete(g.uid);
  const cfg = DIFFS[g.diff];
  const final = g.boom ? Math.floor(g.stars / 2) : g.stars;
  const days = Math.min(final, cfg.cap);
  if (days > 0) {
    addDays(g.uid, days);
    run('UPDATE events SET days_given=days_given+? WHERE id=?', days, g.eventId);
    await syncPanel(g.uid);
  }
  let text = g.boom ? '💥 <b>Динамит! Игра окончена.</b>\n' : '🌠 <b>Звездопад завершён!</b>\n';
  text += `${cfg.title}\n\n⭐ Поймано: ${g.stars}${g.boom ? ` → ${final} (взрыв ÷2)` : ''}\n💣 Мин: ${g.hits}\n\n`;
  text += days ? `🎁 Награда: <b>+${days} дн.</b> к подписке${days === cfg.cap ? ' (максимум для сложности)' : ''}`
    : '😔 Дни не заработаны. Повезёт в следующий раз!';
  try {
    await bot.telegram.editMessageText(g.chatId, g.msgId, undefined, text, { reply_markup: { inline_keyboard: [] } });
  } catch { await safeSend(g.uid, text); }
}

// ── запуск ивента админом ──
bot.action('adm:event', adminOnly(async (ctx) => {
  const ev = activeEvent();
  const b = [];
  let text;
  if (ev) {
    const n = get('SELECT COUNT(*) n FROM game_plays WHERE event_id=?', ev.id).n;
    text = `🌠 <b>Ивент «Звездопад» активен</b>\n⏳ До: ${fmtDt(ev.end_ts)}\n🎯 Попыток на игрока: ${ev.attempts}\n` +
      `👥 Участников: ${n}\n🎁 Выдано дней: ${ev.days_given}`;
    b.push(cb('⏹ Остановить', 'ev:stop'));
  } else text = '🌠 Ивент «Звездопад» сейчас не запущен.';
  b.push(cb('▶️ Запустить новый', 'ev:new'));
  await ctx.reply(text, ik(b));
}));

bot.action('ev:stop', adminOnly(async (ctx) => {
  run('UPDATE events SET active=0 WHERE active=1');
  await ctx.reply('⏹ Ивент остановлен (текущие игры доиграются).');
}));

bot.action('ev:new', adminOnly(async (ctx) => {
  await ctx.reply('Сколько часов будет идти ивент?', ik([1, 3, 6, 12, 24, 72].map((h) => cb(`${h} ч`, `ev:h:${h}`)), 3));
}));

bot.action(/^ev:h:(\d+)$/, adminOnly(async (ctx) => {
  const h = ctx.match[1];
  await ctx.reply('Сколько попыток на одного игрока?', ik([1, 2, 3].map((n) => cb(`${n} поп.`, `ev:a:${h}:${n}`))));
}));

bot.action(/^ev:a:(\d+):(\d+)$/, adminOnly(async (ctx) => {
  const h = Number(ctx.match[1]), n = Number(ctx.match[2]);
  const t = now();
  run('UPDATE events SET active=0 WHERE active=1');
  run('INSERT INTO events(start_ts, end_ts, attempts, active) VALUES(?,?,?,1)', t, t + h * 3600, n);
  await ctx.reply(`✅ Ивент запущен до ${fmtDt(t + h * 3600)}.\n\nРазослать анонс от имени бота?`, ik([
    cb('📢 Всем', 'ev:an:all'), cb('🟢 С VPN', 'ev:an:sub'), cb('⚪️ Без VPN', 'ev:an:nosub'), cb('Не рассылать', 'ev:an:none'),
  ], 2));
}));

bot.action(/^ev:an:(\w+)$/, adminOnly(async (ctx) => {
  const kind = ctx.match[1];
  const ev = activeEvent();
  if (kind === 'none' || !ev) return ctx.editMessageText('Ок, без рассылки.').catch(() => {});
  const top = Math.max(...Object.values(DIFFS).map((d) => d.cap));
  const text = `🌠 <b>Ивент «Звездопад» запущен!</b>\n\nЛовите падающие ⭐ и получайте до +${top} дней VPN бесплатно!\n` +
    `⏳ Действует до ${fmtDt(ev.end_ts)}\n🎯 Попыток: ${ev.attempts}\n\nОткройте «🌠 Звездопад» в меню 👇`;
  await ctx.editMessageText(`📤 Анонс отправляется (${AUD_NAMES[kind]})…`).catch(() => {});
  runBroadcast(ctx.from.id, null, null, kind, text).catch(console.error);
}));

// ═══════════════════════════ 📢 РЕКЛАМА ═══════════════════════════
const adBtn = (link) => ik([urlBtn('🔗 Перейти', link)]);

bot.hears('📢 Купить рекламу', async (ctx) => {
  clearState(ctx.from.id);
  const total = audience('all').length;
  const lines = Object.values(AD_PACKAGES).map((p) => `• ${p.title} — ${p.stars} ⭐`);
  const b = Object.entries(AD_PACKAGES).map(([k, p]) => cb(`${p.title} · ${p.stars} ⭐`, `ad:pkg:${k}`));
  b.push(menuBtn());
  await ctx.reply('📢 <b>Реклама в боте</b>\n\nБот разошлёт ваше объявление (текст, фото или видео + кнопка со ссылкой) ' +
    `пользователям от своего имени.\n👥 Сейчас в боте: ${total} чел.\n\n${lines.join('\n')}\n\n` +
    'Выберите охват, пришлите объявление и ссылку, укажите время запуска (сразу или по МСК) и оплатите в ⭐. ' +
    'Объявление проходит модерацию — если отклонено, ⭐ возвращаются.', ik(b));
});

bot.action(/^ad:pkg:(\w+)$/, async (ctx) => {
  const p = AD_PACKAGES[ctx.match[1]];
  if (!p) return;
  const total = audience('all').length;
  if (p.people && p.people > total) {
    return ctx.answerCbQuery(`В боте пока ${total} пользователей — выберите пакет поменьше или «Все пользователи».`, { show_alert: true });
  }
  clearState(ctx.from.id);
  setState(ctx.from.id, 'ad_creative', { pkg: ctx.match[1] });
  await ctx.reply(`Пакет: <b>${p.title}</b> — ${p.stars} ⭐\n\nОтправьте рекламное сообщение (текст, фото или видео с подписью):`);
});

bot.action('ad:now', async (ctx) => {
  const d = fsm(ctx.from.id).data;
  if (!d.link) return ctx.answerCbQuery('Начните заново: «📢 Купить рекламу»', { show_alert: true });
  clearState(ctx.from.id);
  await adDraft(ctx.from.id, d, 0);
});

bot.action('ad:later', async (ctx) => {
  const d = fsm(ctx.from.id).data;
  if (!d.link) return ctx.answerCbQuery('Начните заново: «📢 Купить рекламу»', { show_alert: true });
  setState(ctx.from.id, 'ad_time');
  const t = new Date((now() + 3 * 3600) * 1000);
  await ctx.reply('Введите дату и время запуска по МСК в формате <code>ДД.ММ.ГГГГ ЧЧ:ММ</code>\n' +
    `Например: <code>${pad(t.getUTCDate())}.${pad(t.getUTCMonth() + 1)}.${t.getUTCFullYear()} 20:00</code>`);
});

async function adDraft(uid, d, runAt) {
  const p = AD_PACKAGES[d.pkg];
  const r = run("INSERT INTO ads(user_id, pkg, recipients, stars, chat_id, msg_id, link, run_at, status, created) VALUES(?,?,?,?,?,?,?,?,'draft',?)",
    uid, d.pkg, p.people, p.stars, d.chat, d.mid, d.link, runAt, now());
  const adId = Number(r.lastInsertRowid);
  await safeSend(uid, '👀 Так увидят вашу рекламу:');
  await bot.telegram.copyMessage(uid, d.chat, d.mid, adBtn(d.link)).catch(() => {});
  const when = runAt ? fmtDt(runAt) : 'сразу после модерации';
  await bot.telegram.sendMessage(uid, `📢 <b>Заказ рекламы #${adId}</b>\n\nОхват: ${p.title}\n🔗 ${esc(d.link)}\n` +
    `🕒 Запуск: ${when}\n💰 К оплате: <b>${p.stars} ⭐</b>`,
  { ...ik([cb(`⭐ Оплатить ${p.stars} ⭐`, `ad:pay:${adId}`), cb('❌ Отмена', `ad:cancel:${adId}`)]), ...NOPREVIEW });
}

bot.action(/^ad:cancel:(\d+)$/, async (ctx) => {
  run("UPDATE ads SET status='cancelled' WHERE id=? AND user_id=? AND status='draft'", Number(ctx.match[1]), ctx.from.id);
  await ctx.editMessageText('Заказ отменён.').catch(() => {});
});

bot.action(/^ad:pay:(\d+)$/, async (ctx) => {
  const ad = get('SELECT * FROM ads WHERE id=? AND user_id=?', Number(ctx.match[1]), ctx.from.id);
  if (!ad || ad.status !== 'draft') return ctx.answerCbQuery('Заказ недоступен для оплаты', { show_alert: true });
  const p = AD_PACKAGES[ad.pkg];
  await bot.telegram.sendInvoice(ctx.from.id, {
    title: `Реклама: ${p.title}`, description: 'Рассылка вашего объявления пользователям бота',
    payload: `ad:${ad.id}`, provider_token: '', currency: 'XTR', prices: [{ label: p.title, amount: ad.stars }],
  });
});

function adInfo(ad) {
  const u = getUser(ad.user_id);
  const p = AD_PACKAGES[ad.pkg];
  const st = { moderation: '🟡 на модерации', scheduled: '🕒 запланирована', running: '🚀 идёт рассылка',
    done: '✅ завершена', rejected: '❌ отклонена' }[ad.status] || ad.status;
  return `📢 <b>Реклама #${ad.id}</b> · ${st}\nОт: ${userLink(u)} <code>${u.id}</code>\n` +
    `Охват: ${p.title} · ${ad.stars} ⭐\n🔗 ${esc(ad.link)}\n🕒 Запуск: ${ad.run_at ? fmtDt(ad.run_at) : 'сразу после одобрения'}`;
}

function adAdminKb(ad) {
  const b = [];
  if (ad.status === 'moderation') b.push(cb('✅ Одобрить', `adr:ok:${ad.id}`));
  if (['moderation', 'scheduled'].includes(ad.status)) b.push(cb('❌ Отклонить + вернуть ⭐', `adr:no:${ad.id}`));
  return ik(b);
}

async function adPaid(ctx) {
  const sp = ctx.message.successful_payment;
  const adId = Number(sp.invoice_payload.split(':')[1]);
  run("UPDATE ads SET status='moderation', charge_id=? WHERE id=?", sp.telegram_payment_charge_id, adId);
  const ad = get('SELECT * FROM ads WHERE id=?', adId);
  await ctx.reply(`✅ Оплачено! Реклама #${adId} отправлена на модерацию. Сообщу, как только её проверят.`);
  for (const a of ADMIN_IDS) {
    await bot.telegram.copyMessage(a, ad.chat_id, ad.msg_id, adBtn(ad.link)).catch(() => {});
    await safeSend(a, '💰 <b>Новая реклама на модерацию</b>\n\n' + adInfo(ad), { ...adAdminKb(ad), ...NOPREVIEW });
  }
}

bot.action('adm:ads', adminOnly(async (ctx) => {
  const rows = all("SELECT * FROM ads WHERE status IN ('moderation','scheduled','running') ORDER BY id DESC LIMIT 30");
  if (!rows.length) return ctx.reply('Активных рекламных заказов нет.');
  await ctx.reply('💰 <b>Рекламные заказы</b>', ik(rows.map((a) => cb(`#${a.id} · ${a.status} · ${a.stars} ⭐`, `adr:view:${a.id}`))));
}));

bot.action(/^adr:(\w+):(\d+)$/, adminOnly(async (ctx) => {
  const act = ctx.match[1];
  const ad = get('SELECT * FROM ads WHERE id=?', Number(ctx.match[2]));
  if (!ad) return ctx.answerCbQuery('Не найдено', { show_alert: true });
  if (act === 'view') {
    await bot.telegram.copyMessage(ctx.from.id, ad.chat_id, ad.msg_id, adBtn(ad.link)).catch(() => {});
    await ctx.reply(adInfo(ad), { ...adAdminKb(ad), ...NOPREVIEW });
  } else if (act === 'ok') {
    if (ad.status !== 'moderation') return ctx.answerCbQuery('Уже обработано', { show_alert: true });
    const n = now();
    const runAt = ad.run_at > n ? ad.run_at : n;
    run("UPDATE ads SET status='scheduled', run_at=? WHERE id=?", runAt, ad.id); // запустит планировщик
    const when = runAt === n ? 'в ближайшую минуту' : fmtDt(runAt);
    await safeSend(ad.user_id, `✅ Реклама #${ad.id} одобрена. Запуск: ${when}.`);
    await ctx.reply(`✅ Реклама #${ad.id} одобрена. Запуск: ${when}.`);
  } else if (act === 'no') {
    if (!['moderation', 'scheduled'].includes(ad.status)) return ctx.answerCbQuery('Уже обработано', { show_alert: true });
    let refunded = true;
    try {
      await bot.telegram.callApi('refundStarPayment', { user_id: ad.user_id, telegram_payment_charge_id: ad.charge_id });
    } catch (e) { console.error('refund failed', e); refunded = false; }
    run("UPDATE ads SET status='rejected' WHERE id=?", ad.id);
    await safeSend(ad.user_id, `❌ Реклама #${ad.id} отклонена модератором.` +
      (refunded ? ' ⭐ возвращены на ваш счёт.' : ' Напишите в поддержку для возврата.'));
    await ctx.reply(`❌ Реклама #${ad.id} отклонена. ` + (refunded ? 'Звёзды возвращены.' : '⚠️ Возврат не удался — верните вручную.'));
  }
}));

function startAdScheduler() {
  run("UPDATE ads SET status='scheduled', run_at=? WHERE status='running'", now()); // возобновить прерванные
  setInterval(() => {
    try {
      for (const ad of all("SELECT id FROM ads WHERE status='scheduled' AND run_at<=?", now())) {
        run("UPDATE ads SET status='running' WHERE id=?", ad.id);
        runAd(ad.id).catch(console.error);
      }
    } catch (e) { console.error('ad scheduler', e); }
  }, 15_000);
}

async function runAd(adId) {
  const ad = get('SELECT * FROM ads WHERE id=?', adId);
  const done = new Set(all('SELECT user_id FROM ad_deliveries WHERE ad_id=?', adId).map((r) => r.user_id));
  let pool = audience('all').filter((id) => !done.has(id) && id !== ad.user_id);
  const target = ad.recipients || (pool.length + done.size);
  pool = shuffle(pool).slice(0, Math.max(0, target - done.size));
  const kb = adBtn(ad.link);
  let ok = 0, fail = 0;
  for (const uid of pool) {
    try {
      await withRetry(() => bot.telegram.copyMessage(uid, ad.chat_id, ad.msg_id, kb));
      run('INSERT OR IGNORE INTO ad_deliveries VALUES(?,?)', adId, uid);
      ok++;
    } catch { fail++; }
    await sleep(50);
  }
  const sent = done.size + ok;
  run("UPDATE ads SET status='done', sent=?, failed=? WHERE id=?", sent, fail, adId);
  await safeSend(ad.user_id, `📢 Ваша реклама #${adId} разослана!\n✅ Доставлено: ${sent}`);
  for (const a of ADMIN_IDS) await safeSend(a, `📢 Реклама #${adId} завершена: доставлено ${sent}, ошибок ${fail}`);
}

// ═══════════════════════════ Обработка состояний (FSM) ═══════════════════════════
bot.on('message', async (ctx) => {
  const uid = ctx.from.id;
  const st = FSM.get(uid);
  if (!st || !st.name) return;
  const m = ctx.message;
  const text = m.text?.trim();
  const needText = () => ctx.reply('Нужен текст. Попробуйте ещё раз.');

  switch (st.name) {
    case 'topup': {
      if (!text || !/^\d+$/.test(text) || Number(text) < MIN_TOPUP || Number(text) > MAX_TOPUP) {
        return ctx.reply(`Введите целое число от ${MIN_TOPUP} до ${MAX_TOPUP}.`);
      }
      clearState(uid);
      return sendInvoice(uid, Number(text));
    }

    case 'promo': {
      if (!text) return needText();
      const code = text.toUpperCase();
      const p = get('SELECT * FROM promos WHERE code=?', code);
      if (!p || p.uses_left <= 0) return ctx.reply('❌ Промокод не найден или закончился.');
      if (get('SELECT 1 x FROM promo_used WHERE code=? AND user_id=?', code, uid)) return ctx.reply('⚠️ Вы уже использовали этот промокод.');
      run('INSERT INTO promo_used VALUES(?,?)', code, uid);
      run('UPDATE promos SET uses_left=uses_left-1 WHERE code=?', code);
      const u = getUser(uid);
      let res;
      if (p.kind === 'rub') {
        setField(uid, { balance: Math.round((u.balance + p.value) * 100) / 100 });
        res = `+${money(p.value)} ₽ на баланс`;
      } else if (p.kind === 'days') {
        const base = Math.max(now(), u.expire);
        setField(uid, { expire: base + Math.floor(p.value * 86400), devices: Math.max(u.devices, 1) });
        res = `+${money(p.value)} дн. подписки`;
      } else {
        setField(uid, { gb: u.gb + p.value });
        res = `+${money(p.value)} ГБ трафика`;
      }
      await syncPanel(uid);
      clearState(uid);
      return ctx.reply(`✅ Промокод активирован: ${res}`);
    }

    case 'sup_reason': {
      if (!text) return needText();
      setState(uid, 'sup_text', { reason: text.slice(0, 100), tid: null });
      return ctx.reply('Теперь опишите проблему одним сообщением:');
    }

    case 'sup_text': {
      if (!text) return needText();
      const d = st.data;
      let tid = d.tid, isNew = false;
      if (tid) {
        const t = get('SELECT * FROM tickets WHERE id=?', tid);
        if (!t || t.status !== 'open') { clearState(uid); return ctx.reply('Тикет уже закрыт. Создайте новое обращение.'); }
      } else {
        tid = Number(run('INSERT INTO tickets(user_id, reason, created) VALUES(?,?,?)', uid, d.reason, now()).lastInsertRowid);
        isNew = true;
      }
      run('INSERT INTO ticket_msgs(ticket_id, sender, text, ts) VALUES(?,?,?,?)', tid, 'u', text, now());
      clearState(uid);
      await ctx.reply(`✅ Обращение #${tid} ${isNew ? 'создано' : 'дополнено'}. Ответ придёт сюда, в бот.`);
      return notifyTicket(tid, text, isNew);
    }

    // ───── админские состояния ─────
    case 'adm_value': {
      if (!isAdmin(uid)) return;
      if (!text) return needText();
      const { uid: tuid, act } = st.data;
      const u = getUser(tuid);
      const num = Number(text.replace(',', '.'));
      if (act !== 'key' && act !== 'msg' && !Number.isFinite(num)) return ctx.reply('Нужно число. Попробуйте ещё раз.');
      if (['days', 'dev'].includes(act) && !Number.isInteger(num)) return ctx.reply('Нужно целое число. Попробуйте ещё раз.');
      if (act === 'days') setField(tuid, { expire: Math.max(now(), u.expire) + num * 86400 });
      else if (act === 'gb') setField(tuid, { gb: Math.max(0, u.gb + num) });
      else if (act === 'dev') setField(tuid, { devices: Math.max(0, num) });
      else if (act === 'bal') setField(tuid, { balance: Math.round((u.balance + num) * 100) / 100 });
      else if (act === 'key') setField(tuid, { custom_key: text });
      else if (act === 'msg') {
        const ok = await safeSend(tuid, '✉️ <b>Сообщение от администрации:</b>\n\n' + esc(text));
        clearState(uid);
        return ctx.reply(ok ? '✅ Отправлено' : '⚠️ Не удалось доставить (пользователь заблокировал бота)');
      }
      clearState(uid);
      await syncPanel(tuid);
      await ctx.reply('✅ Готово');
      return showCard(ctx, tuid);
    }

    case 'adm_find': {
      if (!isAdmin(uid)) return;
      if (!text) return needText();
      const t = text.replace(/^@/, '');
      const u = /^\d+$/.test(t) ? getUser(Number(t)) : get('SELECT * FROM users WHERE lower(username)=?', t.toLowerCase());
      clearState(uid);
      if (!u) return ctx.reply('Пользователь не найден.');
      return showCard(ctx, u.id);
    }

    case 'adm_reply': {
      if (!isAdmin(uid)) return;
      if (!text) return needText();
      const tid = st.data.tid;
      const t = get('SELECT * FROM tickets WHERE id=?', tid);
      run('INSERT INTO ticket_msgs(ticket_id, sender, text, ts) VALUES(?,?,?,?)', tid, 'a', text, now());
      const ok = await safeSend(t.user_id, `💬 <b>Ответ поддержки по тикету #${tid}:</b>\n\n${esc(text)}`,
        ik([cb('✉️ Ответить', `tku:${tid}`)]));
      clearState(uid);
      return ctx.reply(ok ? '✅ Ответ отправлен' : '⚠️ Не удалось доставить (пользователь заблокировал бота)');
    }

    case 'adm_promo_new': {
      if (!isAdmin(uid)) return;
      if (!text) return needText();
      const parts = text.split(/\s+/);
      const [code, kind, val, uses] = parts;
      if (parts.length !== 4 || !['rub', 'days', 'gb'].includes(kind) || !Number.isFinite(Number(val)) || !Number.isInteger(Number(uses))) {
        return ctx.reply('Неверный формат. Пример: <code>SALE50 rub 50 100</code>');
      }
      run('INSERT OR REPLACE INTO promos VALUES(?,?,?,?)', code.toUpperCase(), kind, Number(val), Number(uses));
      clearState(uid);
      return ctx.reply(`✅ Промокод <code>${esc(code.toUpperCase())}</code> создан`);
    }

    case 'adm_bc': {
      if (!isAdmin(uid)) return;
      st.data.mid = m.message_id;
      st.data.chat = m.chat.id;
      return ctx.reply(`Отправить это сообщение ${AUD_NAMES[st.data.kind]} (${audience(st.data.kind).length} чел.)?`,
        ik([cb('✅ Отправить', 'bcgo'), cb('❌ Отмена', 'bccancel')]));
    }

    // ───── покупка рекламы ─────
    case 'ad_creative': {
      if (!(m.text || m.photo || m.video || m.animation)) return ctx.reply('Нужен текст, фото или видео. Отправьте ещё раз.');
      st.data.chat = m.chat.id;
      st.data.mid = m.message_id;
      st.name = 'ad_link';
      return ctx.reply('Теперь отправьте ссылку для кнопки «🔗 Перейти» (начинается с https://):');
    }

    case 'ad_link': {
      if (!text) return needText();
      if (!/^https?:\/\//.test(text) || /\s/.test(text) || text.length > 500) return ctx.reply('Нужна корректная ссылка вида https://example.com');
      st.data.link = text;
      st.name = null;
      return ctx.reply('Когда запустить рекламу?', ik([
        cb('🚀 Запустить сразу (после модерации)', 'ad:now'), cb('🕒 В определённое время (МСК)', 'ad:later'),
      ]));
    }

    case 'ad_time': {
      if (!text) return needText();
      const mt = text.match(/^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})$/);
      let ts = null;
      if (mt) {
        const [, dd, mo, yy, hh, mi] = mt.map(Number);
        const dt = new Date(Date.UTC(yy, mo - 1, dd, hh, mi));
        if (dt.getUTCDate() === dd && dt.getUTCMonth() === mo - 1 && dt.getUTCHours() === hh) ts = dt.getTime() / 1000 - 3 * 3600;
      }
      if (ts === null) return ctx.reply('Неверный формат. Пример: <code>31.12.2026 20:00</code>');
      const n = now();
      if (ts < n + 600) return ctx.reply('Время должно быть минимум через 10 минут от сейчас (МСК).');
      if (ts > n + 60 * 86400) return ctx.reply('Можно планировать не дальше чем на 60 дней вперёд.');
      const d = st.data;
      clearState(uid);
      return adDraft(uid, d, ts);
    }
  }
});

// ═══════════════════════════ Запуск ═══════════════════════════
bot.catch((err, ctx) => console.error(`Ошибка в обработчике (${ctx.updateType}):`, err));

(async () => {
  if (BOT_TOKEN.startsWith('ВСТАВЬТЕ')) { console.error('Задайте BOT_TOKEN (переменная окружения или константа в коде)'); process.exit(1); }
  await bot.telegram.deleteWebhook({ drop_pending_updates: true });
  startAdScheduler();
  bot.launch().catch((e) => { console.error(e); process.exit(1); });
  console.log('Бот запущен');
})();

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
