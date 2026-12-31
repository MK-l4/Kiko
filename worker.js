import { Telegraf } from 'telegraf';

// ════════════════════════ НАСТРОЙКИ ════════════════════════
// Все настройки читаются из env (wrangler.toml / secrets)
// ВАЖНО: BOT_TOKEN задайте через `wrangler secret put BOT_TOKEN`
// ADMIN_IDS и BOT_USERNAME можно задать в [vars] wrangler.toml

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

const ROWS = 5, COLS = 4, DYNAMITE_SHARE = 0.3;
const DIFFS = {
  easy: { title: '🟢 Лёгкая', cap: 1, tick: 1.5, ticks: 20, spawn: [0, 1, 1], trap: 0.15 },
  medium: { title: '🟡 Средняя', cap: 2, tick: 1.3, ticks: 22, spawn: [1, 1, 2], trap: 0.3 },
  hard: { title: '🟠 Сложная', cap: 4, tick: 1.15, ticks: 24, spawn: [1, 2, 2], trap: 0.4 },
  hardcore: { title: '🔴 Хардкор', cap: 5, tick: 1.05, ticks: 26, spawn: [1, 2, 3], trap: 0.5 },
};
const AD_PACKAGES = {
  a100: { title: '100 человек', people: 100, stars: 50 },
  a500: { title: '500 человек', people: 500, stars: 200 },
  a1000: { title: '1000 человек', people: 1000, stars: 350 },
  aall: { title: 'Все пользователи', people: 0, stars: 600 },
};

// ═══════════════════════ Утилиты ═══════════════════════
const now = () => Math.floor(Date.now() / 1000);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const money = (x) => String(Math.round(Number(x) * 100) / 100);
const starsFor = (rub) => Math.max(1, Math.ceil(rub / STAR_RUB - 1e-9));
const price = (rub) => `${money(rub)} ₽ / ${starsFor(rub)} ⭐`;
const pad = (n) => String(n).padStart(2, '0');
const fmtDt = (ts) => {
  const d = new Date((ts + 3 * 3600) * 1000);
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} МСК`;
};
const devWord = (n) => {
  n = Number(n);
  if (n % 10 === 1 && n % 100 !== 11) return 'устройство';
  if ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)) return 'устройства';
  return 'устройств';
};
const rnd = Math.random;
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const sample = (arr, n) => shuffle([...arr]).slice(0, n);
const choice = (arr) => arr[Math.floor(rnd() * arr.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
const NOPREVIEW = { link_preview_options: { is_disabled: true } };

// ═══════════════════════ Работа с D1 (обёртки) ═══════════════════════
// env.DB — привязка D1. Все функции async.
const q1 = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const qAll = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).all().then(r => r.results || []);
const qRun = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();

const getUser = (env, uid) => q1(env, 'SELECT * FROM users WHERE id=?', uid);
async function setField(env, uid, obj) {
  const keys = Object.keys(obj);
  const sql = `UPDATE users SET ${keys.map(k => `${k}=?`).join(', ')} WHERE id=?`;
  await qRun(env, sql, ...keys.map(k => obj[k]), uid);
}

// ═══════════════════════ FSM (состояние в D1) ═══════════════════════
async function getState(env, uid) {
  const row = await q1(env, 'SELECT name, data FROM user_states WHERE uid=?', uid);
  if (!row) return null;
  return { name: row.name, data: row.data ? JSON.parse(row.data) : {} };
}
async function setState(env, uid, name, data) {
  const cur = await getState(env, uid);
  const nd = data ? { ...(cur?.data || {}), ...data } : (cur?.data || {});
  await qRun(env,
    `INSERT INTO user_states(uid, name, data) VALUES(?,?,?)
     ON CONFLICT(uid) DO UPDATE SET name=excluded.name, data=excluded.data`,
    uid, name, JSON.stringify(nd));
}
async function clearState(env, uid) {
  await qRun(env, 'DELETE FROM user_states WHERE uid=?', uid);
}

// ═══════════════════════ Клавиатуры ═══════════════════════
function mainMenu(uid, isAdmin) {
  const t = ['🛒 Купить VPN', '👤 Мой VPN', '🎁 Пробный период', '💳 Пополнить', '🌠 Звездопад',
    '🎟 Промокод', '👥 Партнёрка', '📢 Купить рекламу', '📄 Документы', '🆘 Поддержка'];
  const rows = [];
  for (let i = 0; i < t.length; i += 2) rows.push(t.slice(i, i + 2).map((x) => ({ text: x })));
  if (isAdmin) rows.push([{ text: '🛠 Админ-панель' }]);
  return { reply_markup: { keyboard: rows, resize_keyboard: true } };
}
const WELCOME = (name) => `👋 Привет, ${esc(name)}!\n\nЭто быстрый и стабильный VPN.\n\n` +
  '🚀 Высокая скорость\n📱 Несколько устройств на одной подписке\n🆘 Поддержка прямо в боте\n\n' +
  'Выберите действие в меню ниже 👇';

// ═══════════════════════ Логика пользователей ═══════════════════════
const isActive = (u) => u.expire > now();
const userKey = (env, u) => u.custom_key || (env.VPN_KEY_TEMPLATE || 'ВСТАВЬТЕ_КЛЮЧ').replaceAll('{uuid}', u.uuid);
const userLink = (u) => `<a href="tg://user?id=${u.id}">${esc(u.first_name || 'user')}</a>` + (u.username ? ` @${esc(u.username)}` : '');

async function applyPlan(env, uid, days, gb, devices) {
  const u = await getUser(env, uid);
  const n = now();
  if (u.expire > n) await setField(env, uid, { expire: u.expire + days * 86400, gb: u.gb + gb, devices: Math.max(u.devices, devices) });
  else await setField(env, uid, { expire: n + days * 86400, gb, devices });
}
async function addDays(env, uid, days) {
  const u = await getUser(env, uid);
  const n = now();
  if (u.expire > n) await setField(env, uid, { expire: u.expire + days * 86400 });
  else await setField(env, uid, { expire: n + days * 86400, gb: Math.max(u.gb, TRIAL_GB), devices: Math.max(u.devices, TRIAL_DEVICES) });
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

async function register(env, tg, ref) {
  const u = await getUser(env, tg.id);
  const username = tg.username ?? null, first = tg.first_name ?? null;
  if (u) {
    if (u.username !== username || u.first_name !== first) await setField(env, tg.id, { username, first_name: first });
    return;
  }
  let refBy = null;
  if (ref && ref !== tg.id && await getUser(env, ref)) {
    refBy = ref;
    await qRun(env, 'UPDATE users SET invited=invited+1 WHERE id=?', ref);
  }
  await qRun(env, 'INSERT INTO users(id, username, first_name, ref_by, uuid, created) VALUES(?,?,?,?,?,?)',
    tg.id, username, first, refBy, crypto.randomUUID(), now());
  const nu = await getUser(env, tg.id);
  for (const a of adminIds(env)) {
    const adm = await getUser(env, a);
    if (adm) await env.TELEGRAM.sendMessage(a, cardText(nu, '🆕 <b>Новый пользователь</b>'), { parse_mode: 'HTML', ...cardKb(nu) }).catch(() => {});
  }
}

// ═══════════════════════ Хелперы для env ═══════════════════════
const adminIds = (env) => String(env.ADMIN_IDS || '').split(',').map(s => s.trim()).filter(Boolean).map(Number);
const isAdmin = (env, id) => adminIds(env).includes(id);
const botUsername = (env) => env.BOT_USERNAME || 'your_bot';

async function safeSend(env, uid, text, extra = {}) {
  try { await env.TELEGRAM.sendMessage(uid, text, { parse_mode: 'HTML', ...extra }); return true; }
  catch { return false; }
}

// ═══════════════════════ Основная логика бота ═══════════════════════
// Мы создаём Telegraf-инстанс на каждый запрос, но это дёшево —
// Telegraf не хранит соединение для webhook.
function buildBot(env) {
  const bot = new Telegraf(env.BOT_TOKEN, { telegram: { apiRoot: 'https://api.telegram.org' } });
  // не передаём custom telegram, используем встроенный — но для отправки сообщений
  // мы будем использовать env.TELEGRAM (см. ниже), либо bot.telegram.

  // ── middleware: регистрация + бан ──
  bot.use(async (ctx, next) => {
    if ((!ctx.message && !ctx.callbackQuery) || !ctx.from || ctx.from.is_bot) return next();
    let ref = null;
    const t = ctx.message?.text;
    if (t && t.startsWith('/start ')) {
      const arg = t.split(/\s+/)[1];
      if (/^ref\d+$/.test(arg)) ref = Number(arg.slice(3));
    }
    await register(env, ctx.from, ref);
    const u = await getUser(env, ctx.from.id);
    if (u.banned && !isAdmin(env, ctx.from.id) && !(ctx.message && ctx.message.successful_payment)) {
      if (ctx.message) await ctx.reply('🚫 Вы заблокированы в этом боте.');
      else await ctx.answerCbQuery('🚫 Вы заблокированы', { show_alert: true });
      return;
    }
    return next();
  });

  // ── /start ──
  bot.start(async (ctx) => {
    await clearState(env, ctx.from.id);
    await ctx.reply(WELCOME(ctx.from.first_name), mainMenu(ctx.from.id, isAdmin(env, ctx.from.id)));
  });

  bot.action('menu', async (ctx) => {
    await clearState(env, ctx.from.id);
    await ctx.deleteMessage().catch(() => {});
    await ctx.reply(WELCOME(ctx.from.first_name), mainMenu(ctx.from.id, isAdmin(env, ctx.from.id)));
  });

  // ── Купить VPN ──
  const tariffsText = () => {
    const lines = ['🛒 <b>Выберите тариф</b>\n'];
    for (const t of Object.values(TARIFFS)) {
      lines.push(`◻️ <b>${t.title}</b> — ${price(t.rub)}\n    ${t.gb} ГБ трафика · ${t.devices} ${devWord(t.devices)}`);
    }
    lines.push('\nНажмите на тариф для оплаты с баланса 👇');
    return lines.join('\n');
  };
  const tariffsKb = () => ik([
    ...Object.entries(TARIFFS).map(([k, t]) => cb(`${t.title} · ${t.rub} ₽`, `buy:${k}`)), menuBtn(),
  ]);

  bot.hears('🛒 Купить VPN', async (ctx) => { await clearState(env, ctx.from.id); await ctx.reply(tariffsText(), tariffsKb()); });
  bot.action('tariffs', async (ctx) => { await ctx.reply(tariffsText(), tariffsKb()); });

  bot.action(/^buy:(\w+)$/, async (ctx) => {
    const t = TARIFFS[ctx.match[1]];
    if (!t) return;
    let u = await getUser(env, ctx.from.id);
    if (u.balance + 1e-9 < t.rub) {
      const need = Math.ceil(t.rub - u.balance);
      await ctx.reply(`Недостаточно средств. Тариф «${t.title}» — ${price(t.rub)}.\nВаш баланс: ${money(u.balance)} ₽.`,
        ik([cb(`⭐ Пополнить на ${need} ₽ (${starsFor(need)} ⭐)`, `topup:${Math.max(need, MIN_TOPUP)}`),
          cb('💳 Другая сумма', 'topup_custom'), menuBtn()]));
      return;
    }
    await setField(env, u.id, { balance: Math.round((u.balance - t.rub) * 100) / 100 });
    await applyPlan(env, u.id, t.days, t.gb, t.devices);
    u = await getUser(env, u.id);
    await ctx.reply(`✅ Тариф «${t.title}» активирован!\n⏳ До: <b>${fmtDt(u.expire)}</b>\nКлюч — в разделе «👤 Мой VPN».`);
  });

  // ── Мой VPN ──
  bot.hears('👤 Мой VPN', async (ctx) => {
    await clearState(env, ctx.from.id);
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

  // ── Пробный период ──
  bot.hears('🎁 Пробный период', async (ctx) => {
    await clearState(env, ctx.from.id);
    let u = await getUser(env, ctx.from.id);
    if (u.trial_used) return ctx.reply('⚠️ Пробный период уже был использован.');
    await setField(env, u.id, { trial_used: 1 });
    await applyPlan(env, u.id, TRIAL_DAYS, TRIAL_GB, TRIAL_DEVICES);
    u = await getUser(env, u.id);
    await ctx.reply(`🎁 Пробный период активирован!\n⏳ До: <b>${fmtDt(u.expire)}</b>\n` +
      `📦 ${TRIAL_GB} ГБ · 📱 ${TRIAL_DEVICES} ${devWord(TRIAL_DEVICES)}\n\nКлюч — в разделе «👤 Мой VPN».`);
  });

  // ── Пополнение ──
  bot.hears('💳 Пополнить', async (ctx) => {
    await clearState(env, ctx.from.id);
    const u = await getUser(env, ctx.from.id);
    const b = TOPUP_PRESETS.map((a) => cb(`${a} ₽ · ${starsFor(a)} ⭐`, `topup:${a}`));
    b.push(cb('✏️ Своя сумма', 'topup_custom'), menuBtn());
    await ctx.reply(`⭐ <b>Пополнение баланса</b>\n\n💰 Баланс: ${money(u.balance)} ₽\n` +
      `Курс: 1 ⭐ = ${money(STAR_RUB)} ₽\nОплата только Telegram Stars.\n` +
      `Сумма: от ${MIN_TOPUP} до ${MAX_TOPUP} ₽.\n\nВыберите сумму 👇`, ik(b, 2, 2, 2, 1, 1));
  });

  bot.action('topup_custom', async (ctx) => {
    await setState(env, ctx.from.id, 'topup');
    await ctx.reply(`Введите сумму в рублях (${MIN_TOPUP}–${MAX_TOPUP}):`);
  });

  const sendInvoice = async (ctx, rub) => {
    const stars = starsFor(rub);
    await ctx.telegram.sendInvoice(ctx.from.id, {
      title: `Пополнение на ${rub} ₽`,
      description: `Пополнение баланса на ${rub} ₽ (${stars} ⭐)`,
      payload: `topup:${rub}`,
      provider_token: '',
      currency: 'XTR',
      prices: [{ label: `${rub} ₽`, amount: stars }],
    });
  };
  bot.action(/^topup:(\d+)$/, async (ctx) => { await sendInvoice(ctx, Number(ctx.match[1])); });
  bot.on('pre_checkout_query', (ctx) => ctx.answerPreCheckoutQuery(true));

  bot.on('successful_payment', async (ctx) => {
    const sp = ctx.message.successful_payment;
    if (sp.invoice_payload.startsWith('ad:')) return adPaid(env, ctx);
    const rub = Number(sp.invoice_payload.split(':')[1]);
    const u = await getUser(env, ctx.from.id);
    await setField(env, u.id, { balance: Math.round((u.balance + rub) * 100) / 100 });
    await qRun(env, 'INSERT INTO payments(user_id, rub, stars, charge_id, ts) VALUES(?,?,?,?,?)',
      u.id, rub, sp.total_amount, sp.telegram_payment_charge_id, now());
    await ctx.reply(`✅ Баланс пополнен на ${rub} ₽.\n💰 Сейчас: ${money((await getUser(env, u.id)).balance)} ₽`);
    if (u.ref_by) {
      const bonus = Math.round(rub * REF_PERCENT) / 100;
      const r = await getUser(env, u.ref_by);
      await setField(env, r.id, { balance: Math.round((r.balance + bonus) * 100) / 100, ref_earned: Math.round((r.ref_earned + bonus) * 100) / 100 });
      await safeSend(env, r.id, `💸 Ваш друг пополнил баланс — вам +${money(bonus)} ₽ (${REF_PERCENT}%)`);
    }
    for (const a of adminIds(env)) await safeSend(env, a, `💰 Пополнение: ${userLink(u)} — ${rub} ₽ (${sp.total_amount} ⭐)`);
  });

  // ── Промокод ──
  bot.hears('🎟 Промокод', async (ctx) => {
    await setState(env, ctx.from.id, 'promo');
    await ctx.reply('🎟 <b>Промокод</b>\n\nОтправьте промокод одним сообщением 👇', ik([menuBtn()]));
  });

  // ── Партнёрка ──
  bot.hears('👥 Партнёрка', async (ctx) => {
    await clearState(env, ctx.from.id);
    const u = await getUser(env, ctx.from.id);
    await ctx.reply(`👥 <b>Партнёрская программа</b>\n\nПриглашайте друзей и получайте ${REF_PERCENT}% ` +
      `с каждого их пополнения — сразу на баланс 💸\n\n🔗 Ваша ссылка:\n` +
      `<code>https://t.me/${botUsername(env)}?start=ref${u.id}</code>\n\n` +
      `📊 Приглашено: ${u.invited}\n💰 Заработано: ${money(u.ref_earned)} ₽`);
  });

  // ── Документы ──
  bot.hears('📄 Документы', async (ctx) => {
    await clearState(env, ctx.from.id);
    await ctx.reply('📄 <b>Документы и правовая информация</b>\n\nОзнакомьтесь с условиями использования ' +
      'сервиса и политикой обработки данных.',
    ik([urlBtn('🔒 Политика конфиденциальности', PRIVACY_URL), urlBtn('📜 Пользовательское соглашение', TERMS_URL),
      cb('💳 Тарифы', 'tariffs'), menuBtn()]));
  });

  // ── Поддержка ──
  bot.hears('🆘 Поддержка', async (ctx) => {
    await clearState(env, ctx.from.id);
    const b = SUPPORT_REASONS.map((r, i) => cb((i === SUPPORT_REASONS.length - 1 ? '✍️ ' : '') + r, `sup:${i}`));
    b.push(cb('📨 Мои обращения', 'mytickets'), menuBtn());
    await ctx.reply('🆘 <b>Поддержка</b>\n\nВыберите причину обращения 👇', ik(b));
  });

  bot.action(/^sup:(\d+)$/, async (ctx) => {
    const i = Number(ctx.match[1]);
    if (i === SUPPORT_REASONS.length - 1) {
      await setState(env, ctx.from.id, 'sup_reason');
      await ctx.reply('Напишите причину обращения (кратко):');
    } else {
      await setState(env, ctx.from.id, 'sup_text', { reason: SUPPORT_REASONS[i], tid: null });
      await ctx.reply(`Причина: <b>${SUPPORT_REASONS[i]}</b>\n\nОпишите проблему одним сообщением:`);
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

  const ticketKb = (tid, uid) => ik([cb('✉️ Ответить', `t:reply:${tid}`), cb('✅ Закрыть', `t:close:${tid}`),
    cb('👤 Профиль', `a:card:${uid}`)], 2, 1);

  const notifyTicket = async (tid, text, isNew) => {
    const t = await q1(env, 'SELECT * FROM tickets WHERE id=?', tid);
    const u = await getUser(env, t.user_id);
    const msg = `🎫 <b>Тикет #${tid}</b> ${isNew ? '(новый)' : '(новое сообщение)'}\n` +
      `Причина: ${esc(t.reason)}\nОт: ${userLink(u)} <code>${u.id}</code>\n\n${esc(text)}`;
    for (const a of adminIds(env)) await safeSend(env, a, msg, ticketKb(tid, u.id));
  };

  // ── Админ-панель ──
  const adminKb = () => ik([
    cb('📊 Статистика', 'adm:stats'), cb('🔎 Найти пользователя', 'adm:find'), cb('📢 Рассылка', 'adm:bc'),
    cb('🎟 Промокоды', 'adm:promos'), cb('🎫 Тикеты', 'adm:tickets'), cb('🚫 Забаненные', 'adm:banned'),
    cb('🌠 Ивент Звездопад', 'adm:event'), cb('💰 Реклама', 'adm:ads'),
  ], 2);

  const adminOnly = (fn) => (ctx, next) => isAdmin(env, ctx.from?.id) ? fn(ctx) : (next && next());
  const openAdmin = adminOnly(async (ctx) => { await clearState(env, ctx.from.id); await ctx.reply('🛠 <b>Админ-панель</b>', adminKb()); });
  bot.command('admin', openAdmin);
  bot.hears('🛠 Админ-панель', openAdmin);

  bot.action('adm:stats', adminOnly(async (ctx) => {
    const n = now();
    const c = async (sql, ...a) => (await q1(env, sql, ...a)).n;
    const pay = await q1(env, 'SELECT COALESCE(SUM(rub),0) r, COALESCE(SUM(stars),0) s FROM payments');
    const adr = await q1(env, "SELECT COUNT(*) n, COALESCE(SUM(stars),0) s FROM ads WHERE status IN ('moderation','scheduled','running','done')");
    await ctx.reply(`📊 <b>Статистика</b>\n\n👥 Пользователей: ${await c('SELECT COUNT(*) n FROM users')}\n` +
      `🟢 С активной подпиской: ${await c('SELECT COUNT(*) n FROM users WHERE expire>?', n)}\n` +
      `🚫 Забанено: ${await c('SELECT COUNT(*) n FROM users WHERE banned=1')}\n` +
      `🔒 Ссылка заблокирована: ${await c('SELECT COUNT(*) n FROM users WHERE key_blocked=1')}\n` +
      `🎫 Открытых тикетов: ${await c("SELECT COUNT(*) n FROM tickets WHERE status='open'")}\n` +
      `💰 Пополнений всего: ${pay.r} ₽ (${pay.s} ⭐)\n📢 Реклама: ${adr.n} шт. (${adr.s} ⭐)`);
  }));

  const showCard = async (ctx, uid, edit = false) => {
    const u = await getUser(env, uid);
    if (!u) return ctx.reply('Пользователь не найден.');
    if (edit) {
      try { return await ctx.editMessageText(cardText(u), cardKb(u)); } catch { return; }
    }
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
      await safeSend(env, uid, u.key_blocked ? '🔓 Ваша ссылка снова доступна.'
        : '🔒 Ваша ссылка заблокирована администратором. Напишите в поддержку.');
      return showCard(ctx, uid, true);
    }
    if (act === 'keyreset') {
      await setField(env, uid, { custom_key: null });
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
    const b = rows.map((u) => cb(`${(u.banned ? '🚫' : '') + (u.key_blocked ? '🔒' : '')} ${u.first_name || ''} ${u.id}`, `a:card:${u.id}`));
    await ctx.reply('🚫 бан · 🔒 ссылка заблокирована', ik(b));
  }));

  // ── промокоды ──
  bot.action('adm:promos', adminOnly(async (ctx) => {
    const rows = await qAll(env, 'SELECT * FROM promos');
    const text = '🎟 <b>Промокоды</b>\n\n' + (rows.map((p) =>
      `<code>${esc(p.code)}</code> · ${p.kind} ${money(p.value)} · осталось ${p.uses_left}`).join('\n') || 'Пока нет.');
    await ctx.reply(text, ik([cb('➕ Создать', 'adm:promo_new')]));
  }));

  bot.action('adm:promo_new', adminOnly(async (ctx) => {
    await setState(env, ctx.from.id, 'adm_promo_new');
    await ctx.reply('Формат: <code>КОД ТИП ЗНАЧЕНИЕ АКТИВАЦИИ</code>\n' +
      'Типы: <b>rub</b> (на баланс), <b>days</b> (дни), <b>gb</b> (гигабайты)\nПример: <code>SALE50 rub 50 100</code>');
  }));

  // ── тикеты ──
  const ticketHistory = async (tid) => {
    const t = await q1(env, 'SELECT * FROM tickets WHERE id=?', tid);
    const u = await getUser(env, t.user_id);
    const msgs = (await qAll(env, 'SELECT * FROM ticket_msgs WHERE ticket_id=? ORDER BY id DESC LIMIT 10', tid)).reverse();
    let text = `🎫 <b>Тикет #${tid}</b> · ${t.status === 'open' ? '🟢 открыт' : '⚫️ закрыт'}\nПричина: ${esc(t.reason)}\nОт: ${userLink(u)}\n\n`;
    for (const x of msgs) text += `${x.sender === 'u' ? '👤' : '🛠'} ${esc(x.text)}\n\n`;
    return { text, extra: ticketKb(tid, u.id) };
  };

  bot.action('adm:tickets', adminOnly(async (ctx) => {
    const rows = await qAll(env, "SELECT t.*, u.first_name FROM tickets t JOIN users u ON u.id=t.user_id WHERE t.status='open' ORDER BY t.id DESC LIMIT 30");
    if (!rows.length) return ctx.reply('Открытых тикетов нет 🎉');
    await ctx.reply('🎫 <b>Открытые тикеты</b>',
      ik(rows.map((t) => cb(`#${t.id} · ${t.reason.slice(0, 25)} · ${t.first_name || ''}`, `t:view:${t.id}`))));
  }));

  bot.action(/^t:(\w+):(\d+)$/, adminOnly(async (ctx) => {
    const act = ctx.match[1], tid = Number(ctx.match[2]);
    const t = await q1(env, 'SELECT * FROM tickets WHERE id=?', tid);
    if (!t) return ctx.answerCbQuery('Не найден', { show_alert: true });
    if (act === 'view') {
      const h = await ticketHistory(tid);
      await ctx.reply(h.text, h.extra);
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

  // ── рассылка ──
  const audience = async (kind) => {
    const n = now();
    let rows;
    if (kind === 'sub') rows = await qAll(env, 'SELECT id FROM users WHERE banned=0 AND expire>?', n);
    else if (kind === 'nosub') rows = await qAll(env, 'SELECT id FROM users WHERE banned=0 AND expire<=?', n);
    else rows = await qAll(env, 'SELECT id FROM users WHERE banned=0');
    return rows.map((r) => r.id);
  };
  const AUD_NAMES = { all: 'всем', sub: 'с подпиской', nosub: 'без подписки' };

  bot.action('adm:bc', adminOnly(async (ctx) => {
    const all_ = (await audience('all')).length;
    const sub = (await audience('sub')).length;
    const nosub = (await audience('nosub')).length;
    await ctx.reply('📢 <b>Рассылка</b>\n\nКому отправить?', ik([
      cb(`👥 Всем (${all_})`, 'bc:all'),
      cb(`🟢 С подпиской (${sub})`, 'bc:sub'),
      cb(`⚪️ Без подписки (${nosub})`, 'bc:nosub'),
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
    const st = await getState(env, ctx.from.id);
    const d = st?.data || {};
    await clearState(env, ctx.from.id);
    if (!d.mid) return ctx.answerCbQuery('Нет сообщения', { show_alert: true });
    await ctx.editMessageText('📤 Рассылка запущена…').catch(() => {});
    ctx.waitUntil(runBroadcast(env, ctx.from.id, d.chat, d.mid, d.kind).catch(console.error));
  }));

  const runBroadcast = async (env, adminId, chat, mid, kind, text = null) => {
    let ok = 0, fail = 0;
    for (const uid of await audience(kind)) {
      try {
        if (text) await env.TELEGRAM.sendMessage(uid, text, { parse_mode: 'HTML' });
        else await env.TELEGRAM.copyMessage(uid, chat, mid);
        ok++;
      } catch { fail++; }
      await sleep(50);
    }
    await safeSend(env, adminId, `✅ Рассылка завершена\nДоставлено: ${ok}\nНе доставлено: ${fail}`);
  };

  // ── Звездопад (упрощённо — без игрового цикла в реальном времени, т.к. Workers stateless) ──
  // ВАЖНО: полноценный «Звездопад» с таймерами требует Durable Objects.
  // Здесь оставлена логика запуска ивента и выдачи награды, но сам игровой цикл
  // нужно переписать под Durable Objects или внешний планировщик.
  const activeEvent = () => q1(env, 'SELECT * FROM events WHERE active=1 AND end_ts>? ORDER BY id DESC LIMIT 1', now());
  const playsUsed = async (eid, uid) => (await q1(env, 'SELECT plays FROM game_plays WHERE event_id=? AND user_id=?', eid, uid))?.plays ?? 0;

  bot.hears('🌠 Звездопад', async (ctx) => {
    await clearState(env, ctx.from.id);
    const ev = await activeEvent();
    if (!ev) {
      return ctx.reply('🌠 <b>Звездопад</b>\n\nСейчас ивента нет. Как только администратор его запустит — здесь можно будет ' +
        'сыграть и выиграть дни VPN. Следите за рассылкой!');
    }
    const left = ev.attempts - await playsUsed(ev.id, ctx.from.id);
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

  // Упрощённый запуск игры: сразу выдаём результат (без интерактива),
  // т.к. интерактивный игровой цикл в stateless Workers не работает.
  // Полноценно — через Durable Objects.
  bot.action(/^gs:(\w+)$/, async (ctx) => {
    const uid = ctx.from.id, key = ctx.match[1];
    if (!DIFFS[key]) return;
    const ev = await activeEvent();
    if (!ev) return ctx.answerCbQuery('Ивент уже закончился', { show_alert: true });
    if (await playsUsed(ev.id, uid) >= ev.attempts) return ctx.answerCbQuery('Попытки закончились', { show_alert: true });
    await qRun(env, 'INSERT INTO game_plays(event_id, user_id, plays) VALUES(?,?,1) ON CONFLICT(event_id, user_id) DO UPDATE SET plays=plays+1', ev.id, uid);
    const cfg = DIFFS[key];
    // Имитация: случайное число звёзд
    const stars = Math.floor(Math.random() * (cfg.cap + 1));
    const days = Math.min(stars, cfg.cap);
    if (days > 0) {
      await addDays(env, uid, days);
      await qRun(env, 'UPDATE events SET days_given=days_given+? WHERE id=?', days, ev.id);
    }
    await ctx.answerCbQuery('Игра завершена');
    await ctx.reply(`🌠 <b>Звездопад завершён!</b>\n${cfg.title}\n\n⭐ Поймано: ${stars}\n\n` +
      (days ? `🎁 Награда: <b>+${days} дн.</b>` : '😔 Дни не заработаны.'));
  });

  // ── запуск ивента админом ──
  bot.action('adm:event', adminOnly(async (ctx) => {
    const ev = await activeEvent();
    const b = [];
    let text;
    if (ev) {
      const n = (await q1(env, 'SELECT COUNT(*) n FROM game_plays WHERE event_id=?', ev.id)).n;
      text = `🌠 <b>Ивент «Звездопад» активен</b>\n⏳ До: ${fmtDt(ev.end_ts)}\n🎯 Попыток на игрока: ${ev.attempts}\n` +
        `👥 Участников: ${n}\n🎁 Выдано дней: ${ev.days_given}`;
      b.push(cb('⏹ Остановить', 'ev:stop'));
    } else text = '🌠 Ивент «Звездопад» сейчас не запущен.';
    b.push(cb('▶️ Запустить новый', 'ev:new'));
    await ctx.reply(text, ik(b));
  }));

  bot.action('ev:stop', adminOnly(async (ctx) => {
    await qRun(env, 'UPDATE events SET active=0 WHERE active=1');
    await ctx.reply('⏹ Ивент остановлен.');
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
    await qRun(env, 'UPDATE events SET active=0 WHERE active=1');
    await qRun(env, 'INSERT INTO events(start_ts, end_ts, attempts, active) VALUES(?,?,?,1)', t, t + h * 3600, n);
    await ctx.reply(`✅ Ивент запущен до ${fmtDt(t + h * 3600)}.\n\nРазослать анонс от имени бота?`, ik([
      cb('📢 Всем', 'ev:an:all'), cb('🟢 С VPN', 'ev:an:sub'), cb('⚪️ Без VPN', 'ev:an:nosub'), cb('Не рассылать', 'ev:an:none'),
    ], 2));
  }));

  bot.action(/^ev:an:(\w+)$/, adminOnly(async (ctx) => {
    const kind = ctx.match[1];
    const ev = await activeEvent();
    if (kind === 'none' || !ev) return ctx.editMessageText('Ок, без рассылки.').catch(() => {});
    const top = Math.max(...Object.values(DIFFS).map((d) => d.cap));
    const text = `🌠 <b>Ивент «Звездопад» запущен!</b>\n\nЛовите падающие ⭐ и получайте до +${top} дней VPN бесплатно!\n` +
      `⏳ Действует до ${fmtDt(ev.end_ts)}\n🎯 Попыток: ${ev.attempts}\n\nОткройте «🌠 Звездопад» в меню 👇`;
    await ctx.editMessageText(`📤 Анонс отправляется (${AUD_NAMES[kind]})…`).catch(() => {});
    ctx.waitUntil(runBroadcast(env, ctx.from.id, null, null, kind, text).catch(console.error));
  }));

  // ── Реклама ──
  const adBtn = (link) => ik([urlBtn('🔗 Перейти', link)]);
  bot.hears('📢 Купить рекламу', async (ctx) => {
    await clearState(env, ctx.from.id);
    const total = (await audience('all')).length;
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
    const total = (await audience('all')).length;
    if (p.people && p.people > total) {
      return ctx.answerCbQuery(`В боте пока ${total} пользователей — выберите пакет поменьше или «Все пользователи».`, { show_alert: true });
    }
    await clearState(env, ctx.from.id);
    await setState(env, ctx.from.id, 'ad_creative', { pkg: ctx.match[1] });
    await ctx.reply(`Пакет: <b>${p.title}</b> — ${p.stars} ⭐\n\nОтправьте рекламное сообщение (текст, фото или видео с подписью):`);
  });

  bot.action('ad:now', async (ctx) => {
    const st = await getState(env, ctx.from.id);
    const d = st?.data || {};
    if (!d.link) return ctx.answerCbQuery('Начните заново: «📢 Купить рекламу»', { show_alert: true });
    await clearState(env, ctx.from.id);
    await adDraft(env, ctx, ctx.from.id, d, 0);
  });

  bot.action('ad:later', async (ctx) => {
    const st = await getState(env, ctx.from.id);
    const d = st?.data || {};
    if (!d.link) return ctx.answerCbQuery('Начните заново: «📢 Купить рекламу»', { show_alert: true });
    await setState(env, ctx.from.id, 'ad_time');
    const t = new Date((now() + 3 * 3600) * 1000);
    await ctx.reply('Введите дату и время запуска по МСК в формате <code>ДД.ММ.ГГГГ ЧЧ:ММ</code>\n' +
      `Например: <code>${pad(t.getUTCDate())}.${pad(t.getUTCMonth() + 1)}.${t.getUTCFullYear()} 20:00</code>`);
  });

  const adDraft = async (env, ctx, uid, d, runAt) => {
    const p = AD_PACKAGES[d.pkg];
    const r = await qRun(env, "INSERT INTO ads(user_id, pkg, recipients, stars, chat_id, msg_id, link, run_at, status, created) VALUES(?,?,?,?,?,?,?,?,'draft',?)",
      uid, d.pkg, p.people, p.stars, d.chat, d.mid, d.link, runAt, now());
    const adId = r.meta?.last_row_id || r.lastInsertRowid;
    await safeSend(env, uid, '👀 Так увидят вашу рекламу:');
    await env.TELEGRAM.copyMessage(uid, d.chat, d.mid, adBtn(d.link)).catch(() => {});
    const when = runAt ? fmtDt(runAt) : 'сразу после модерации';
    await env.TELEGRAM.sendMessage(uid, `📢 <b>Заказ рекламы #${adId}</b>\n\nОхват: ${p.title}\n🔗 ${esc(d.link)}\n` +
      `🕒 Запуск: ${when}\n💰 К оплате: <b>${p.stars} ⭐</b>`,
    { parse_mode: 'HTML', ...ik([cb(`⭐ Оплатить ${p.stars} ⭐`, `ad:pay:${adId}`), cb('❌ Отмена', `ad:cancel:${adId}`)]), ...NOPREVIEW });
  };

  bot.action(/^ad:cancel:(\d+)$/, async (ctx) => {
    await qRun(env, "UPDATE ads SET status='cancelled' WHERE id=? AND user_id=? AND status='draft'", Number(ctx.match[1]), ctx.from.id);
    await ctx.editMessageText('Заказ отменён.').catch(() => {});
  });

  bot.action(/^ad:pay:(\d+)$/, async (ctx) => {
    const ad = await q1(env, 'SELECT * FROM ads WHERE id=? AND user_id=?', Number(ctx.match[1]), ctx.from.id);
    if (!ad || ad.status !== 'draft') return ctx.answerCbQuery('Заказ недоступен для оплаты', { show_alert: true });
    const p = AD_PACKAGES[ad.pkg];
    await ctx.telegram.sendInvoice(ctx.from.id, {
      title: `Реклама: ${p.title}`, description: 'Рассылка вашего объявления пользователям бота',
      payload: `ad:${ad.id}`, provider_token: '', currency: 'XTR', prices: [{ label: p.title, amount: ad.stars }],
    });
  });

  const adInfo = (ad) => {
    const p = AD_PACKAGES[ad.pkg];
    const st = { moderation: '🟡 на модерации', scheduled: '🕒 запланирована', running: '🚀 идёт рассылка',
      done: '✅ завершена', rejected: '❌ отклонена' }[ad.status] || ad.status;
    return `📢 <b>Реклама #${ad.id}</b> · ${st}\nОхват: ${p.title} · ${ad.stars} ⭐\n🔗 ${esc(ad.link)}\n` +
      `🕒 Запуск: ${ad.run_at ? fmtDt(ad.run_at) : 'сразу после одобрения'}`;
  };
  const adAdminKb = (ad) => {
    const b = [];
    if (ad.status === 'moderation') b.push(cb('✅ Одобрить', `adr:ok:${ad.id}`));
    if (['moderation', 'scheduled'].includes(ad.status)) b.push(cb('❌ Отклонить + вернуть ⭐', `adr:no:${ad.id}`));
    return ik(b);
  };

  const adPaid = async (env, ctx) => {
    const sp = ctx.message.successful_payment;
    const adId = Number(sp.invoice_payload.split(':')[1]);
    await qRun(env, "UPDATE ads SET status='moderation', charge_id=? WHERE id=?", sp.telegram_payment_charge_id, adId);
    const ad = await q1(env, 'SELECT * FROM ads WHERE id=?', adId);
    await ctx.reply(`✅ Оплачено! Реклама #${adId} отправлена на модерацию. Сообщу, как только её проверят.`);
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
      if (ad.status !== 'moderation') return ctx.answerCbQuery('Уже обработано', { show_alert: true });
      const n = now();
      const runAt = ad.run_at > n ? ad.run_at : n;
      await qRun(env, "UPDATE ads SET status='scheduled', run_at=? WHERE id=?", runAt, ad.id);
      const when = runAt === n ? 'в ближайшую минуту' : fmtDt(runAt);
      await safeSend(env, ad.user_id, `✅ Реклама #${ad.id} одобрена. Запуск: ${when}.`);
      await ctx.reply(`✅ Реклама #${ad.id} одобрена. Запуск: ${when}.`);
    } else if (act === 'no') {
      if (!['moderation', 'scheduled'].includes(ad.status)) return ctx.answerCbQuery('Уже обработано', { show_alert: true });
      let refunded = true;
      try {
        await ctx.telegram.callApi('refundStarPayment', { user_id: ad.user_id, telegram_payment_charge_id: ad.charge_id });
      } catch (e) { console.error('refund failed', e); refunded = false; }
      await qRun(env, "UPDATE ads SET status='rejected' WHERE id=?", ad.id);
      await safeSend(env, ad.user_id, `❌ Реклама #${ad.id} отклонена модератором.` +
        (refunded ? ' ⭐ возвращены на ваш счёт.' : ' Напишите в поддержку для возврата.'));
      await ctx.reply(`❌ Реклама #${ad.id} отклонена. ` + (refunded ? 'Звёзды возвращены.' : '⚠️ Возврат не удался — верните вручную.'));
    }
  }));

  // ── Обработка состояний FSM ──
  bot.on('message', async (ctx) => {
    const uid = ctx.from.id;
    const st = await getState(env, uid);
    if (!st || !st.name) return;
    const m = ctx.message;
    const text = m.text?.trim();
    const needText = () => ctx.reply('Нужен текст. Попробуйте ещё раз.');

    switch (st.name) {
      case 'topup': {
        if (!text || !/^\d+$/.test(text) || Number(text) < MIN_TOPUP || Number(text) > MAX_TOPUP) {
          return ctx.reply(`Введите целое число от ${MIN_TOPUP} до ${MAX_TOPUP}.`);
        }
        await clearState(env, uid);
        return sendInvoice(ctx, Number(text));
      }
      case 'promo': {
        if (!text) return needText();
        const code = text.toUpperCase();
        const p = await q1(env, 'SELECT * FROM promos WHERE code=?', code);
        if (!p || p.uses_left <= 0) return ctx.reply('❌ Промокод не найден или закончился.');
        if (await q1(env, 'SELECT 1 x FROM promo_used WHERE code=? AND user_id=?', code, uid)) return ctx.reply('⚠️ Вы уже использовали этот промокод.');
        await qRun(env, 'INSERT INTO promo_used VALUES(?,?)', code, uid);
        await qRun(env, 'UPDATE promos SET uses_left=uses_left-1 WHERE code=?', code);
        const u = await getUser(env, uid);
        let res;
        if (p.kind === 'rub') {
          await setField(env, uid, { balance: Math.round((u.balance + p.value) * 100) / 100 });
          res = `+${money(p.value)} ₽ на баланс`;
        } else if (p.kind === 'days') {
          const base = Math.max(now(), u.expire);
          await setField(env, uid, { expire: base + Math.floor(p.value * 86400), devices: Math.max(u.devices, 1) });
          res = `+${money(p.value)} дн. подписки`;
        } else {
          await setField(env, uid, { gb: u.gb + p.value });
          res = `+${money(p.value)} ГБ трафика`;
        }
        await clearState(env, uid);
        return ctx.reply(`✅ Промокод активирован: ${res}`);
      }
      case 'sup_reason': {
        if (!text) return needText();
        await setState(env, uid, 'sup_text', { reason: text.slice(0, 100), tid: null });
        return ctx.reply('Теперь опишите проблему одним сообщением:');
      }
      case 'sup_text': {
        if (!text) return needText();
        const d = st.data;
        let tid = d.tid, isNew = false;
        if (tid) {
          const t = await q1(env, 'SELECT * FROM tickets WHERE id=?', tid);
          if (!t || t.status !== 'open') { await clearState(env, uid); return ctx.reply('Тикет уже закрыт. Создайте новое обращение.'); }
        } else {
          const r = await qRun(env, 'INSERT INTO tickets(user_id, reason, created) VALUES(?,?,?)', uid, d.reason, now());
          tid = r.meta?.last_row_id || r.lastInsertRowid;
          isNew = true;
        }
        await qRun(env, 'INSERT INTO ticket_msgs(ticket_id, sender, text, ts) VALUES(?,?,?,?)', tid, 'u', text, now());
        await clearState(env, uid);
        await ctx.reply(`✅ Обращение #${tid} ${isNew ? 'создано' : 'дополнено'}. Ответ придёт сюда, в бот.`);
        return notifyTicket(tid, text, isNew);
      }
      case 'adm_value': {
        if (!isAdmin(env, uid)) return;
        if (!text) return needText();
        const { uid: tuid, act } = st.data;
        const u = await getUser(env, tuid);
        const num = Number(text.replace(',', '.'));
        if (act !== 'key' && act !== 'msg' && !Number.isFinite(num)) return ctx.reply('Нужно число. Попробуйте ещё раз.');
        if (['days', 'dev'].includes(act) && !Number.isInteger(num)) return ctx.reply('Нужно целое число. Попробуйте ещё раз.');
        if (act === 'days') await setField(env, tuid, { expire: Math.max(now(), u.expire) + num * 86400 });
        else if (act === 'gb') await setField(env, tuid, { gb: Math.max(0, u.gb + num) });
        else if (act === 'dev') await setField(env, tuid, { devices: Math.max(0, num) });
        else if (act === 'bal') await setField(env, tuid, { balance: Math.round((u.balance + num) * 100) / 100 });
        else if (act === 'key') await setField(env, tuid, { custom_key: text });
        else if (act === 'msg') {
          const ok = await safeSend(env, tuid, '✉️ <b>Сообщение от администрации:</b>\n\n' + esc(text));
          await clearState(env, uid);
          return ctx.reply(ok ? '✅ Отправлено' : '⚠️ Не удалось доставить (пользователь заблокировал бота)');
        }
        await clearState(env, uid);
        await ctx.reply('✅ Готово');
        return showCard(ctx, tuid);
      }
      case 'adm_find': {
        if (!isAdmin(env, uid)) return;
        if (!text) return needText();
        const t = text.replace(/^@/, '');
        const u = /^\d+$/.test(t) ? await getUser(env, Number(t)) : await q1(env, 'SELECT * FROM users WHERE lower(username)=?', t.toLowerCase());
        await clearState(env, uid);
        if (!u) return ctx.reply('Пользователь не найден.');
        return showCard(ctx, u.id);
      }
      case 'adm_reply': {
        if (!isAdmin(env, uid)) return;
        if (!text) return needText();
        const tid = st.data.tid;
        const t = await q1(env, 'SELECT * FROM tickets WHERE id=?', tid);
        await qRun(env, 'INSERT INTO ticket_msgs(ticket_id, sender, text, ts) VALUES(?,?,?,?)', tid, 'a', text, now());
        const ok = await safeSend(env, t.user_id, `💬 <b>Ответ поддержки по тикету #${tid}:</b>\n\n${esc(text)}`,
          ik([cb('✉️ Ответить', `tku:${tid}`)]));
        await clearState(env, uid);
        return ctx.reply(ok ? '✅ Ответ отправлен' : '⚠️ Не удалось доставить (пользователь заблокировал бота)');
      }
      case 'adm_promo_new': {
        if (!isAdmin(env, uid)) return;
        if (!text) return needText();
        const parts = text.split(/\s+/);
        const [code, kind, val, uses] = parts;
        if (parts.length !== 4 || !['rub', 'days', 'gb'].includes(kind) || !Number.isFinite(Number(val)) || !Number.isInteger(Number(uses))) {
          return ctx.reply('Неверный формат. Пример: <code>SALE50 rub 50 100</code>');
        }
        await qRun(env, 'INSERT OR REPLACE INTO promos VALUES(?,?,?,?)', code.toUpperCase(), kind, Number(val), Number(uses));
        await clearState(env, uid);
        return ctx.reply(`✅ Промокод <code>${esc(code.toUpperCase())}</code> создан`);
      }
      case 'adm_bc': {
        if (!isAdmin(env, uid)) return;
        st.data.mid = m.message_id;
        st.data.chat = m.chat.id;
        await setState(env, uid, 'adm_bc', { mid: m.message_id, chat: m.chat.id });
        return ctx.reply(`Отправить это сообщение ${AUD_NAMES[st.data.kind]} (${(await audience(st.data.kind)).length} чел.)?`,
          ik([cb('✅ Отправить', 'bcgo'), cb('❌ Отмена', 'bccancel')]));
      }
      case 'ad_creative': {
        if (!(m.text || m.photo || m.video || m.animation)) return ctx.reply('Нужен текст, фото или видео. Отправьте ещё раз.');
        await setState(env, uid, 'ad_link', { chat: m.chat.id, mid: m.message_id });
        return ctx.reply('Теперь отправьте ссылку для кнопки «🔗 Перейти» (начинается с https://):');
      }
      case 'ad_link': {
        if (!text) return needText();
        if (!/^https?:\/\//.test(text) || /\s/.test(text) || text.length > 500) return ctx.reply('Нужна корректная ссылка вида https://example.com');
        await setState(env, uid, 'ad_time_or_now', { link: text });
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
        await clearState(env, uid);
        return adDraft(env, ctx, uid, d, ts);
      }
    }
  });

  return bot;
}

// ═══════════════════════ Scheduled handler (Cron) ═══════════════════════
// Запускает отложенные рекламные рассылки раз в минуту.
async function runScheduler(env) {
  const due = await qAll(env, "SELECT id FROM ads WHERE status='scheduled' AND run_at<=?", now());
  for (const ad of due) {
    await qRun(env, "UPDATE ads SET status='running' WHERE id=?", ad.id);
    // запускаем рассылку асинхронно, без ожидания
    ctx.waitUntil?.(runAd(env, ad.id).catch(console.error));
  }
}

async function runAd(env, adId) {
  const ad = await q1(env, 'SELECT * FROM ads WHERE id=?', adId);
  const doneRows = await qAll(env, 'SELECT user_id FROM ad_deliveries WHERE ad_id=?', adId);
  const done = new Set(doneRows.map((r) => r.user_id));
  let pool = (await qAll(env, 'SELECT id FROM users WHERE banned=0')).map(r => r.id)
    .filter((id) => !done.has(id) && id !== ad.user_id);
  const target = ad.recipients || (pool.length + done.size);
  pool = shuffle(pool).slice(0, Math.max(0, target - done.size));
  const kb = ik([urlBtn('🔗 Перейти', ad.link)]);
  let ok = 0, fail = 0;
  for (const uid of pool) {
    try {
      await env.TELEGRAM.copyMessage(uid, ad.chat_id, ad.msg_id, kb);
      await qRun(env, 'INSERT OR IGNORE INTO ad_deliveries VALUES(?,?)', adId, uid);
      ok++;
    } catch { fail++; }
    await sleep(50);
  }
  const sent = done.size + ok;
  await qRun(env, "UPDATE ads SET status='done', sent=?, failed=? WHERE id=?", sent, fail, adId);
  await safeSend(env, ad.user_id, `📢 Ваша реклама #${adId} разослана!\n✅ Доставлено: ${sent}`);
  for (const a of adminIds(env)) await safeSend(env, a, `📢 Реклама #${adId} завершена: доставлено ${sent}, ошибок ${fail}`);
}

// ═══════════════════════ Worker entrypoint ═══════════════════════
export default {
  async fetch(request, env, ctx) {
    // Инициализируем Telegraf-инстанс на запрос
    // (Telegraf не хранит соединение в webhook-режиме)
    // Передаём env.TELEGRAM как telegram-клиент, если он есть;
    // иначе используем bot.telegram (он сам сходит на api.telegram.org).
    // Для простоты используем встроенный telegram-клиент Telegraf.
    // ВАЖНО: для отправки сообщений вне контекста (в scheduler) мы используем env.TELEGRAM.
    // Здесь он нам не нужен, т.к. ctx.telegram работает.
    // Однако, для runBroadcast и runAd мы вызываем env.TELEGRAM — убедитесь,
    // что в env.TELEGRAM передан клиент с методом sendMessage/copyMessage.
    // Проще всего:
    if (!env.TELEGRAM) {
      // ленивая инициализация Telegraf-клиента
      const tmp = new Telegraf(env.BOT_TOKEN);
      env.TELEGRAM = tmp.telegram;
    }

    const bot = buildBot(env);
    const url = new URL(request.url);

    if (request.method === 'POST') {
      const update = await request.json();
      await bot.handleUpdate(update);
      return new Response('ok');
    }

    // GET /set-webhook — установить webhook
    if (url.pathname === '/set-webhook') {
      const webhookUrl = `${url.origin}/webhook`;
      await bot.telegram.setWebhook(webhookUrl);
      return new Response(`Webhook set to ${webhookUrl}`);
    }

    // GET / — справка
    return new Response('VPN bot is running. POST updates here. GET /set-webhook to register.');
  },

  async scheduled(event, env, ctx) {
    await runScheduler(env);
  },
};
