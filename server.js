// ====== Золотая Удача — сервер (Supabase) ======
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json({ limit: '25mb' }));

const PUB = fs.existsSync(path.join(__dirname, 'public'))
  ? path.join(__dirname, 'public')
  : path.join(__dirname, '..', 'public');
app.use(express.static(PUB));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const DA_ACCESS_TOKEN = process.env.DA_ACCESS_TOKEN || '';

const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID || '';
const GROUP_CHAT_ID = process.env.GROUP_CHAT_ID || '';

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// ====== НАСТРОЙКИ ======
const DA_CUTOFF_HOURS = 24;
const DAILY_PROMO_HOUR = 12;
const VERIFIED_POSTS_COUNT = 3; // сколько опубликованных постов дают статус «проверенный»
const REF_BATCH = 5;       // за каждых N приглашённых
const REF_BONUS_SPINS = 2; // сколько взрывов за одну пятёрку

const PACKAGES = [
  { amount: 100,  spins: 1 },
  { amount: 300,  spins: 4 },
  { amount: 1000, spins: 13 }
];

// ====== СИСТЕМА ТИТУЛОВ ======
const TIERS = [
  { name: 'Новичок',  from: 0,      bonus: 0  },
  { name: 'Бронза',   from: 10000,  bonus: 5  },
  { name: 'Серебро',  from: 25000,  bonus: 10 },
  { name: 'Золото',   from: 50000,  bonus: 20 },
  { name: 'Легенда',  from: 100000, bonus: 50 }
];

function tierIndexFor(donated) {
  let idx = 0;
  for (let i = 0; i < TIERS.length; i++) {
    if (donated >= TIERS[i].from) idx = i;
  }
  return idx;
}

async function grantTier(u) {
  const d = Number(u.donated) || 0;
  const newTier = tierIndexFor(d);
  const oldTier = Number(u.tier) || 0;
  if (newTier <= oldTier) return false;

  const t = TIERS[newTier];
  u.tier = newTier;
  u.spins = Number(u.spins) + t.bonus;
  await saveUser(u);

  const text = '🏅 Новый титул: ' + t.name + '! Тебе начислено +' + t.bonus + ' взрывов в подарок! 💣';
  const sentToPlayer = await notifyUser(u, text);
  if (!sentToPlayer || !isAdminUser(u)) {
    notifyAdmin('🏅 ' + playerLine(u) + ' получил титул ' + t.name + ' (' + d.toLocaleString('ru-RU') + ' ₽) — бонус +' + t.bonus + ' взрывов!');
  }
  return true;
}

// ====== СПИСОК НАГРАД ======
const PRIZES = [
  { name: 'Любая наживка 5 шт',   color: '#ffcf40', chance: 6.65 },
  { name: 'Приманки на выбор',    color: '#4caf50', chance: 6.65 },
  { name: '1 бутылка алкоголя',   color: '#ef4444', chance: 6.65 },
  { name: 'Кофе 500',             color: '#d2a24c', chance: 6.65 },
  { name: 'Кофе 1000',            color: '#b78cff', chance: 4.5 },
  { name: 'Золотая монета 1 шт',  color: '#ffa726', chance: 5.0 },
  { name: 'Премиум 3 дня',        color: '#4db8ff', chance: 5 },
  { name: 'Майка 10 шт',          color: '#ff6ec7', chance: 6.65 },
  { name: 'Нос 10 шт',            color: '#9e9e9e', chance: 6.65 },
  { name: 'Бокоплав 10 шт',       color: '#7ec84a', chance: 6.65 },
  { name: 'Медведка 10 шт',       color: '#7ec84a', chance: 6.65 },
  { name: 'Дрейсена 10 шт',       color: '#4db8ff', chance: 6.65 },
  { name: 'Перловица 10 шт',      color: '#b78cff', chance: 6.65 },
  { name: 'Сбитень 10 шт',        color: '#ff7043', chance: 6.65 },
  { name: 'Золотая монетка 2 шт', color: '#ffd54f', chance: 3.0 },
  { name: 'Премиум 7 дней',       color: '#4db8ff', chance: 3 },
  { name: 'Премиум 30 дней',      color: '#4caf50', chance: 0.5 },
  { name: 'Venga II 10k',         color: '#ffd54f', chance: 0.001 }
];

function prizeColor(name) {
  const p = PRIZES.find(x => x.name === name);
  return p ? p.color : '#FFD700';
}

function pickPrize() {
  const total = PRIZES.reduce((s, p) => s + p.chance, 0);
  let r = Math.random() * total;
  for (const p of PRIZES) {
    r -= p.chance;
    if (r <= 0) return p;
  }
  return PRIZES[PRIZES.length - 1];
}

// ====== ХЕЛПЕРЫ ======
function verifyInitData(initData) {
  if (!initData || !BOT_TOKEN) return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    params.delete('hash');
    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => k + '=' + v).join('\n');
    const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    const calc = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');
    if (calc !== hash) return null;
    return JSON.parse(params.get('user') || '{}');
  } catch (e) {
    return null;
  }
}

async function getUser(telegramId) {
  const { data } = await supabase
    .from('users').select('*').eq('telegram_id', String(telegramId)).maybeSingle();
  return data || null;
}

async function ensureUser(tgUser, chatId) {
  const id = String(tgUser.id);
  let u = await getUser(id);
  if (!u) {
    u = {
      telegram_id: id,
      username: tgUser.username || tgUser.first_name || '',
      chat_id: chatId || null,
      game_nick: null,
      spins: 0,
      donated: 0,
      tier: 0,
      goal_bonus: 0,
      invited_by: null,
      invited_count: 0,
      ref_paid: 0,
      created_at: Date.now()
    };
    const { error } = await supabase.from('users').insert(u);
    if (error) console.log('SUPABASE: не создал игрока ' + id + ' -> ' + error.message);
  } else if (chatId && String(u.chat_id || '') !== String(chatId)) {
    u.chat_id = String(chatId);
    await supabase.from('users').update({ chat_id: u.chat_id }).eq('telegram_id', id);
  }
  return u;
}

async function saveUser(u) {
  const { error } = await supabase.from('users').update({
    spins: u.spins,
    donated: u.donated,
    game_nick: u.game_nick,
    username: u.username,
    tier: u.tier || 0,
    goal_bonus: u.goal_bonus || 0,
    invited_by: u.invited_by || null,
    invited_count: Number(u.invited_count) || 0,
    ref_paid: Number(u.ref_paid) || 0
  }).eq('telegram_id', String(u.telegram_id));
  if (error) console.log('SUPABASE: ошибка сохранения игрока ' + u.telegram_id + ' -> ' + error.message);
  return !error;
}

// ===== РЕФЕРАЛКА =====
// Приглашённому ставим invited_by, пригласившему увеличиваем счётчик.
// За каждую полную пятёрку — +REF_BONUS_SPINS взрывов.
async function creditReferral(referrer) {
  referrer.invited_count = Number(referrer.invited_count || 0) + 1;
  const batchesNow = Math.floor(referrer.invited_count / REF_BATCH);
  const batchesBefore = Math.floor((referrer.invited_count - 1) / REF_BATCH);
  let gained = 0;
  if (batchesNow > batchesBefore) {
    gained = REF_BONUS_SPINS;
    referrer.spins = Number(referrer.spins) + gained;
    referrer.ref_paid = Number(referrer.ref_paid || 0) + gained;
  }
  await saveUser(referrer);
  await grantTier(referrer);
  return gained;
}

async function applyReferral(newUser, referrerId, source) {
  try {
    if (!newUser || !referrerId) return false;
    const referrer = await getUser(referrerId);
    if (!referrer || String(referrer.telegram_id) === String(newUser.telegram_id)) return false;

    await supabase.from('users')
      .update({ invited_by: String(referrer.telegram_id) })
      .eq('telegram_id', String(newUser.telegram_id));

    const gained = await creditReferral(referrer);
    const tillNext = REF_BATCH - (referrer.invited_count % REF_BATCH);

    const okInv = await notifyUser(referrer,
      '🤝 По твоей ссылке пришёл новый игрок: @' + (newUser.username || newUser.telegram_id) + '!\n' +
      'Приглашено всего: ' + referrer.invited_count + ' · до следующего бонуса: ' + tillNext + ' чел.' +
      (gained ? '\n🎉 Бонус за ' + REF_BATCH + ' приглашённых: +' + gained + ' взрыва 💣' : ''));
    if (!okInv || !isAdminUser(referrer)) {
      notifyAdmin('🤝 ' + playerLine(referrer) + ' пригласил @' + (newUser.username || newUser.telegram_id) +
        ' (' + source + ')\nВсего приглашено: ' + referrer.invited_count +
        (gained ? ' — бонус +' + gained + ' 💣' : ''));
    }
    return true;
  } catch (e) {
    console.log('Рефералка: ' + e.message);
    return false;
  }
}

function spinsForAmount(amount) {
  let remaining = amount;
  let total = 0;
  const sorted = [...PACKAGES].sort((a, b) => a.amount - b.amount);
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (remaining >= p.amount) {
      total += p.spins;
      remaining -= p.amount;
    }
  }
  return total;
}

function playerLine(u) {
  return '@' + (u.username || u.telegram_id) +
    (u.game_nick ? ' (игровой ник: ' + u.game_nick + ')' : '');
}

function isAdminUser(u) {
  if (!ADMIN_CHAT_ID) return false;
  return String(u.chat_id || '') === String(ADMIN_CHAT_ID) ||
         String(u.telegram_id || '') === String(ADMIN_CHAT_ID);
}

async function sendTelegramMessage(chatId, text, extra) {
  if (!BOT_TOKEN || !chatId) {
    if (!chatId) console.log('TG: не задан chat_id, сообщение не отправлено: ' + text.slice(0, 40));
    return false;
  }
  try {
    const r = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign(
        { chat_id: chatId, text: text, parse_mode: 'HTML' }, extra || {}))
    });
    if (!r.ok) {
      const body = await r.text();
      console.log('TG: ошибка отправки в ' + chatId + ' -> ' + r.status + ' ' + body.slice(0, 200));
    }
    return r.ok;
  } catch (e) {
    console.log('TG: сбой отправки в ' + chatId + ': ' + e.message);
    return false;
  }
}

async function notifyAdmin(text, extra) {
  if (!ADMIN_CHAT_ID) {
    console.log('TG: ADMIN_CHAT_ID не задан — уведомление админу не отправлено: ' + text.slice(0, 60));
    return false;
  }
  return sendTelegramMessage(ADMIN_CHAT_ID, text, extra);
}

async function notifyUser(u, text) {
  const target = u.chat_id || u.telegram_id;
  const ok = await sendTelegramMessage(target, text);
  if (!ok) {
    console.log('TG: не смог отправить личное сообщение игроку ' +
      (u.username || u.telegram_id) + ' — пусть нажмёт Start у бота');
  }
  return ok;
}

function randomPromoCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return 'LUCK-' + s;
}

// ====== THUMBS: хелперы для лёгких превью ======
const PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,/;
const THUMB_MAX_LEN = 150000; // превью держим маленькими (~420px, 20-40 КБ)

function parseJsonArray(str) {
  try { const a = JSON.parse(str || 'null'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}

function cleanThumbs(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter(p => typeof p === 'string' && PHOTO_RE.test(p) && p.length < THUMB_MAX_LEN).slice(0, 5);
}

// ====== КЭШ ЛЁГКИХ СПИСКОВ ======
let LIST_CACHE = { verified: [], banned: [], ts: 0 };

async function getListsWithCache() {
  const now = Date.now();
  if (LIST_CACHE.ts && now - LIST_CACHE.ts < 60000) return LIST_CACHE;
  const verified = await getVerifiedAuthors();
  let banned = [];
  try {
    const { data: bl } = await supabase.from('banned_authors').select('author');
    banned = (bl || []).map(x => x.author);
  } catch (e) {}
  LIST_CACHE = { verified: verified, banned: banned, ts: now };
  return LIST_CACHE;
}

// ====== РЕКОРДЫ РР4 ======
function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function parseTrophy(trophy) {
  if (!trophy) return null;
  const t = String(trophy).replace(/,/g, '.').toLowerCase();
  const m = t.match(/(\d+(?:\.\d+)?)\s*(кг|килограмм\w*|гр|г|грамм\w*)?/);
  if (!m) return null;
  let w = parseFloat(m[1]);
  if (!w || w <= 0) return null;
  const unit = m[2] || '';
  if (/^г/.test(unit)) w = w / 1000;
  else if (!unit && w > 100) w = w / 1000;
  if (w < 0.01 || w > 300) return null;
  let fish = t.replace(m[0], ' ')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ').trim();
  return { fish: fish ? fish.slice(0, 40) : '', weight: Math.round(w * 100) / 100 };
}

function recordGroupText(rec) {
  return '🏆 <b>НОВЫЙ РЕКОРД РР4!</b>\n\n' +
    capitalize(rec.fish) + ' — <b>' + rec.weight_kg + ' кг</b>\n' +
    'Автор: ' + (rec.author || 'Аноним') +
    (rec.water ? '\nВодоём: ' + rec.water : '') +
    '\n\n📋 Все рекорды: https://spinwin-roulette.onrender.com/posts';
}

async function processPostRecord(p) {
  try {
    if (!p || Number(p.status) !== 1 || !p.trophy) return;

    const parsed = parseTrophy(p.trophy);
    let fishName = parsed ? parsed.fish : '';
    if (!fishName && p.fish) fishName = String(p.fish).trim().slice(0, 40);
    if (!fishName || !parsed || !parsed.weight) return;

    const fish = fishName.toLowerCase();
    const { data: existing } = await supabase.from('records')
      .select('*').ilike('fish', fish).maybeSingle();

    if (existing && Number(parsed.weight) <= Number(existing.weight_kg)) return;

    let row;
    if (existing) {
      const { data } = await supabase.from('records').update({
        weight_kg: parsed.weight,
        author: p.author || 'Аноним',
        water: p.water || null,
        post_id: p.id,
        created_at: Date.now()
      }).eq('id', existing.id).select();
      row = data && data[0];
    } else {
      const { data } = await supabase.from('records').insert({
        fish: fish,
        weight_kg: parsed.weight,
        author: p.author || 'Аноним',
        water: p.water || null,
        post_id: p.id,
        created_at: Date.now()
      }).select();
      row = data && data[0];
    }
    if (!row) return;

    console.log('Рекорды: ' + fish + ' ' + parsed.weight + ' кг (' + (p.author || 'Аноним') + ')');
    notifyAdmin('🏆 Новый рекорд: ' + capitalize(fish) + ' — ' + parsed.weight + ' кг, ' +
      (p.author || 'Аноним') + ', ' + (p.water || 'без водоёма') +
      (existing ? '\nПредыдущий рекорд: ' + existing.weight_kg + ' кг (' + (existing.author || '—') + ')' : '') +
      '\n\nОпубликовать анонс в группу?', {
        reply_markup: { inline_keyboard: [[
          { text: '📢 Опубликовать в группу', callback_data: 'rec_ann:' + row.id },
          { text: '✖️ Не надо', callback_data: 'rec_skip:' + row.id }
        ]]}
      });
  } catch (e) {
    console.log('Рекорды: ошибка обработки поста -> ' + e.message);
  }
}

// ====== ПРОВЕРЕННЫЕ АВТОРЫ ======
async function getVerifiedAuthors() {
  try {
    const { data: pub } = await supabase.from('posts').select('author').eq('status', 1);
    const counts = {};
    (pub || []).forEach(p => {
      const a = (p.author || '').trim();
      if (a && a !== 'Аноним') counts[a] = (counts[a] || 0) + 1;
    });
    const { data: bl } = await supabase.from('banned_authors').select('author');
    const bannedSet = new Set((bl || []).map(x => (x.author || '').toLowerCase()));
    return Object.keys(counts).filter(a => counts[a] >= VERIFIED_POSTS_COUNT && !bannedSet.has(a.toLowerCase()));
  } catch (e) {
    return [];
  }
}

// ====== API МИНИ-АППА ======
app.post('/api/me', async (req, res) => {
  const tgUser = verifyInitData(req.body.initData);
  if (!tgUser) return res.json({ ok: false, error: 'auth' });

  let startParam = '';
  try {
    startParam = new URLSearchParams(req.body.initData || '').get('start_param') || '';
  } catch (e) {}

  const existed = await getUser(tgUser.id); // был ли игрок до этого входа
  let u = await ensureUser(tgUser, null);

  // РЕФЕРАЛКА: вход в мини-апп по ссылке ?startapp=ref<id>
  const refM = String(startParam).match(/^ref(\d+)/);
  if (refM && refM[1] && !existed) {
    const fresh = await getUser(tgUser.id);
    if (fresh) {
      await applyReferral(fresh, refM[1], 'мини-апп');
      u = await getUser(tgUser.id) || u;
    }
  }

  if (req.body.gameNick) {
    u.game_nick = String(req.body.gameNick).slice(0, 40);
    await saveUser(u);
  }

  const { count: above } = await supabase
    .from('users').select('telegram_id', { count: 'exact', head: true })
    .gt('donated', Number(u.donated));
  const { count: total } = await supabase
    .from('users').select('telegram_id', { count: 'exact', head: true })
    .gt('donated', 0);

  const invited = Number(u.invited_count) || 0;

  res.json({
    ok: true,
    spins: Number(u.spins),
    donated: Number(u.donated),
    gameNick: u.game_nick,
    tier: TIERS[Number(u.tier) || 0] ? TIERS[Number(u.tier) || 0].name : 'Новичок',
    rank: (above || 0) + 1,
    totalPlayers: total || 0,
    hasChat: Boolean(u.chat_id),
    invited: invited,
    refNext: REF_BATCH - (invited % REF_BATCH),
    refBonus: Number(u.ref_paid) || 0
  });
});

app.post('/api/spin', async (req, res) => {
  const tgUser = verifyInitData(req.body.initData);
  if (!tgUser) return res.json({ ok: false, error: 'auth', message: 'Ошибка авторизации' });
  const u = await ensureUser(tgUser, null);

  if (Number(u.spins) <= 0) {
    return res.json({ ok: false, error: 'no_spins', message: 'Нет взрывов! Задонать и крути 💣' });
  }

  u.spins = Number(u.spins) - 1;
  await saveUser(u);

  const prize = pickPrize();
  console.log('Взрыв: игрок ' + playerLine(u) + ' (' + u.telegram_id + ') -> ' + prize.name);

  const { error: winErr } = await supabase.from('wins').insert({
    telegram_id: String(u.telegram_id),
    username: u.username || '',
    game_nick: u.game_nick || null,
    prize: prize.name,
    ts: Date.now()
  });
  if (winErr) console.log('SUPABASE: не записал выигрыш -> ' + winErr.message);

  const spinText =
    '🎰 ' + playerLine(u) + '\n' +
    'Выпало: «' + prize.name + '»\n' +
    'Круток осталось: ' + u.spins;

  const sentToPlayer = await notifyUser(u, spinText);
  if (!sentToPlayer || !isAdminUser(u)) {
    notifyAdmin(spinText);
  }

  res.json({ ok: true, spinsLeft: u.spins, prize: prize });
});

app.post('/api/redeem-promo', async (req, res) => {
  const tgUser = verifyInitData(req.body.initData);
  if (!tgUser) return res.json({ ok: false, error: 'auth' });
  const u = await ensureUser(tgUser, null);

  const code = String(req.body.code || '').trim().toUpperCase();
  if (!code || code.startsWith('DAY-')) return res.json({ ok: false, error: 'not_found' });

  const { data: promo } = await supabase.from('promos').select('*').eq('code', code).maybeSingle();
  if (!promo) return res.json({ ok: false, error: 'not_found' });
  if (promo.used_by) return res.json({ ok: false, error: 'used' });

  await supabase.from('promos')
    .update({
      used_by: String(u.telegram_id),
      used_username: u.username || u.telegram_id,
      used_game_nick: u.game_nick || null,
      used_at: Date.now()
    })
    .eq('code', code);

  u.spins = Number(u.spins) + (promo.spins || 1);
  await saveUser(u);

  const promoText = '🎟 Промокод ' + code + ' принят: +' + (promo.spins || 1) + ' взрыв!';
  const sentToPlayer = await notifyUser(u, promoText);
  if (!sentToPlayer || !isAdminUser(u)) {
    notifyAdmin('🎟 ' + playerLine(u) + ' активировал промокод ' + code + ' (+' + (promo.spins || 1) + ' взрыв)');
  }
  res.json({ ok: true, spins: u.spins });
});

// ====== АДМИНКА ======
function checkAdmin(req) {
  const key = req.query.key || (req.body && req.body.key) || '';
  return ADMIN_KEY && key === ADMIN_KEY;
}

app.get('/admin', (req, res) => {
  if (!checkAdmin(req)) return res.status(403).send('Неверный ключ админа');
  res.send(getAdminHtml());
});

app.get('/api/admin/data', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });

  const { data: users } = await supabase
    .from('users').select('*').order('donated', { ascending: false });
  const { data: unrecognized } = await supabase
    .from('donations').select('*').eq('recognized', 0)
    .order('ts', { ascending: false }).limit(20);
  const { data: lastDonation } = await supabase
    .from('donations').select('*').order('ts', { ascending: false }).limit(1);
  const { data: wins } = await supabase
    .from('wins').select('*').order('ts', { ascending: false }).limit(50);
  let { data: promos } = await supabase
    .from('promos').select('*').order('code', { ascending: true }).limit(50);
  promos = (promos || []).filter(p => !String(p.code).startsWith('DAY-'));

  const totalDonated = (users || []).reduce((s, u) => s + Number(u.donated || 0), 0);
  const totalSpins = (users || []).reduce((s, u) => s + Number(u.spins || 0), 0);

  const nameById = {};
  (users || []).forEach(x => { nameById[String(x.telegram_id)] = x.username || x.telegram_id; });
  const referrals = (users || []).filter(x => x.invited_by).map(x => ({
    invited: x.username || x.telegram_id,
    by: nameById[String(x.invited_by)] || x.invited_by
  }));

  res.json({
    ok: true,
    users: (users || []).map(u => ({
      telegram_id: u.telegram_id, username: u.username, game_nick: u.game_nick,
      spins: u.spins, donated: u.donated,
      tier: Number(u.tier) || 0, tierName: TIERS[Number(u.tier) || 0] ? TIERS[Number(u.tier) || 0].name : 'Новичок',
      goal_bonus: u.goal_bonus,
      chat_id: u.chat_id, hasChat: Boolean(u.chat_id),
      invited_count: Number(u.invited_count) || 0,
      ref_paid: Number(u.ref_paid) || 0
    })),
    unrecognized: unrecognized || [],
    lastDonation: (lastDonation && lastDonation[0]) || null,
    wins: wins || [],
    promos: promos,
    referrals: referrals,
    totalDonated: totalDonated,
    totalSpins: totalSpins,
    totalWins: (wins || []).length
  });
});

app.post('/api/admin/update-user', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const u = await getUser(req.body.telegramId);
  if (!u) return res.json({ ok: false, error: 'no_user' });

  if (req.body.spins !== undefined && req.body.spins !== '') u.spins = parseInt(req.body.spins, 10) || 0;
  if (req.body.donated !== undefined && req.body.donated !== '') u.donated = parseInt(req.body.donated, 10) || 0;
  if (req.body.gameNick) u.game_nick = String(req.body.gameNick).slice(0, 40);
  await saveUser(u);
  await grantTier(u);
  res.json({ ok: true });
});

app.post('/api/admin/add-spins', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const u = await getUser(req.body.telegramId);
  if (!u) return res.json({ ok: false, error: 'no_user' });
  u.spins = Number(u.spins) + (parseInt(req.body.amount, 10) || 0);
  await saveUser(u);
  res.json({ ok: true, spins: u.spins });
});

app.post('/api/admin/generate-promo', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const spins = parseInt(req.body.spins, 10) || 1;
  const code = randomPromoCode();
  const { error } = await supabase.from('promos').insert({ code: code, spins: spins });
  res.json({ ok: !error, code: code });
});

app.post('/api/admin/create-promo', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const code = String(req.body.code || '').trim().toUpperCase().slice(0, 24);
  if (!code) return res.json({ ok: false });
  const spins = parseInt(req.body.spins, 10) || 1;
  const { error } = await supabase.from('promos').insert({ code: code, spins: spins });
  res.json({ ok: !error, error: error ? 'exists' : undefined, code: code });
});

app.post('/api/admin/delete-promo', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const code = String(req.body.code || '').trim().toUpperCase();
  await supabase.from('promos').delete().eq('code', code);
  res.json({ ok: true });
});

app.post('/api/admin/clear-wins', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const { error } = await supabase.from('wins').delete().neq('id', 0);
  if (error) console.log('SUPABASE: не очистил выигрыши -> ' + error.message);
  res.json({ ok: !error });
});

app.post('/api/admin/resolve-donation', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });

  const { data: d } = await supabase.from('donations')
    .select('*').eq('id', req.body.donationId).maybeSingle();
  if (!d) return res.json({ ok: false, error: 'no_donation' });

  const u = await getUser(req.body.telegramId);
  if (!u) return res.json({ ok: false, error: 'no_user' });

  const spins = spinsForAmount(Number(d.amount));
  u.spins = Number(u.spins) + spins;
  u.donated = Number(u.donated) + Number(d.amount);
  await saveUser(u);
  await grantTier(u);

  await supabase.from('donations')
    .update({ recognized: 1, telegram_id: String(u.telegram_id), spins_added: spins })
    .eq('id', d.id);

  notifyUser(u, '💣 Админ зачислил тебе ' + spins + ' взрывов за донат ' + d.amount + ' ₽!');
  res.json({ ok: true, spins: spins });
});

app.post('/api/admin/delete-donation', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  await supabase.from('donations').update({ recognized: 2 }).eq('id', req.body.donationId);
  res.json({ ok: true });
});

app.post('/api/admin/clear-donations', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  await supabase.from('donations').update({ recognized: 2 }).eq('recognized', 0);
  res.json({ ok: true });
});

app.post('/api/admin/broadcast', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const text = String(req.body.text || '').trim();
  if (!text) return res.json({ ok: false });

  const { data: users } = await supabase
    .from('users').select('chat_id, telegram_id');
  let sent = 0;
  for (const u of (users || [])) {
    const ok = await sendTelegramMessage(u.chat_id || u.telegram_id, text);
    if (ok) sent++;
    await new Promise(r => setTimeout(r, 100));
  }
  res.json({ ok: true, sent: sent });
});

app.get('/api/test-admin', (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  notifyAdmin('🧪 Тест личных уведомлений — если видишь это, всё настроено!');
  res.json({ ok: true, admin: ADMIN_CHAT_ID || '(ADMIN_CHAT_ID не задан)' });
});

// ====== ПОСТЫ РР4: веб-интерфейс и API ======
app.get('/posts', (req, res) => {
  res.sendFile(path.join(PUB, 'posts.html'));
});

const TAGS_LIST = ['Фидер','Спиннинг','Поплавок','Карпфишинг','Зимняя','Троллинг','Донка','Ночная'];

function cleanTags(raw) {
  if (!Array.isArray(raw)) return null;
  const list = raw.map(t => String(t).slice(0, 20)).filter(t => TAGS_LIST.includes(t)).slice(0, 4);
  return list.length ? list.join(', ') : null;
}

const POST_LIST_COLUMNS = 'id,water,author,text,trophy,fish,coords,depth,clip,vid,osnastka,hook,leader,bait,feed,tags,link,status,publish_at,views,created_at,thumbs';

app.get('/api/posts', async (req, res) => {
  const admin = checkAdmin(req);
  const water = String(req.query.water || '').trim();

  let q = supabase.from('posts')
    .select(POST_LIST_COLUMNS)
    .order('created_at', { ascending: false })
    .limit(30);

  if (water) q = q.eq('water', water);
  if (!admin) q = q.or('status.is.null,status.eq.1');
  const { data } = await q;

  const { verified, banned } = await getListsWithCache();

  const noThumbs = (data || []).filter(p => !parseJsonArray(p.thumbs).length).map(p => p.id);
  let withPhotos = new Set();
  if (noThumbs.length) {
    try {
      const { data: ph } = await supabase.from('posts')
        .select('id').in('id', noThumbs).not('photos', 'is', null);
      withPhotos = new Set((ph || []).map(x => x.id));
    } catch (e) {}
  }

  res.json({
    ok: true,
    posts: (data || []).map(p => {
      const thumbs = parseJsonArray(p.thumbs);
      return {
        id: p.id, water: p.water, author: p.author, text: p.text,
        trophy: p.trophy, fish: p.fish, coords: p.coords, depth: p.depth,
        clip: p.clip, vid: p.vid, osnastka: p.osnastka, hook: p.hook,
        leader: p.leader, bait: p.bait, feed: p.feed,
        tags: p.tags, link: p.link, status: p.status,
        publish_at: p.publish_at, views: p.views, created_at: p.created_at,
        thumbs: thumbs.length ? JSON.stringify(thumbs) : null,
        has_photos: thumbs.length > 0 || withPhotos.has(p.id)
      };
    }),
    admin: admin,
    banned: admin ? banned : [],
    verified: verified
  });
});

app.get('/api/posts/detail', async (req, res) => {
  const id = parseInt(req.query.id, 10);
  if (!id) return res.json({ ok: false });
  const { data: p } = await supabase.from('posts').select('*').eq('id', id).maybeSingle();
  if (!p) return res.json({ ok: false });
  const isAdm = checkAdmin(req);
  if (!isAdm && !(Number(p.status) === 1 || p.status === null)) {
    return res.json({ ok: false, error: 'hidden' });
  }
  const out = Object.assign({}, p);
  delete out.edit_token;
  res.json({ ok: true, post: out });
});

app.get('/api/waters', async (req, res) => {
  try {
    const { data } = await supabase
      .from('posts')
      .select('water')
      .or('status.is.null,status.eq.1');
    const counts = {};
    (data || []).forEach(p => {
      const w = String(p.water || '').trim();
      if (w) counts[w] = counts[w] + 1;
    });

    const { data: fresh } = await supabase
      .from('posts')
      .select('water, thumbs')
      .or('status.is.null,status.eq.1')
      .order('created_at', { ascending: false })
      .limit(150);
    const thumbs = {};
    (fresh || []).forEach(p => {
      const w = String(p.water || '').trim();
      if (!w || thumbs[w]) return;
      const arr = parseJsonArray(p.thumbs);
      if (arr.length) thumbs[w] = arr[0];
    });

    res.json({
      ok: true,
      waters: Object.keys(counts)
        .map(w => ({ water: w, count: counts[w], thumb: thumbs[w] || null }))
        .sort((a, b) => b.count - a.count)
    });
  } catch (e) {
    res.json({ ok: true, waters: [] });
  }
});

app.get('/api/posts/records', async (req, res) => {
  const { data } = await supabase
    .from('records').select('*').order('weight_kg', { ascending: false });
  res.json({ ok: true, records: data || [] });
});

app.post('/api/posts/records/update', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const id = parseInt(req.body.id, 10);
  if (!id) return res.json({ ok: false });

  const upd = {};
  if (req.body.fish !== undefined) {
    const fish = String(req.body.fish).trim().toLowerCase().slice(0, 40);
    if (!fish) return res.json({ ok: false, error: 'no_fish' });
    upd.fish = fish;
  }
  if (req.body.weight_kg !== undefined) {
    const w = Math.round(Number(String(req.body.weight_kg).replace(',', '.')) * 100) / 100;
    if (!w || w <= 0 || w > 300) return res.json({ ok: false, error: 'bad_weight' });
    upd.weight_kg = w;
  }
  if (req.body.author !== undefined) upd.author = String(req.body.author).trim().slice(0, 40) || 'Аноним';
  if (req.body.water !== undefined) upd.water = String(req.body.water).trim().slice(0, 60) || null;
  upd.created_at = Date.now();

  const { error } = await supabase.from('records').update(upd).eq('id', id);
  res.json({ ok: !error });
});

app.post('/api/posts/records/delete', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const id = parseInt(req.body.id, 10);
  if (!id) return res.json({ ok: false });
  await supabase.from('records').delete().eq('id', id);
  res.json({ ok: true });
});

app.post('/api/posts/view', async (req, res) => {
  const id = parseInt(req.body.id, 10);
  if (!id) return res.json({ ok: false });
  const { data: p } = await supabase.from('posts').select('views').eq('id', id).maybeSingle();
  if (!p) return res.json({ ok: false });
  await supabase.from('posts').update({ views: (Number(p.views) || 0) + 1 }).eq('id', id);
  res.json({ ok: true });
});

app.post('/api/posts/add', async (req, res) => {
  const water = String(req.body.water || '').trim();
  const text = String(req.body.text || '').trim().slice(0, 1200);
  const author = String(req.body.author || '').trim().slice(0, 40) || 'Аноним';
  const trophy = String(req.body.trophy || '').trim().slice(0, 80) || null;
  const fish = String(req.body.fish || '').trim().slice(0, 60) || null;
  const coords = String(req.body.coords || '').trim().slice(0, 120) || null;
  const depth = String(req.body.depth || '').trim().slice(0, 40) || null;
  const clip = String(req.body.clip || '').trim().slice(0, 40) || null;
  const bait = String(req.body.bait || '').trim().slice(0, 80) || null;
  const feed = String(req.body.feed || '').trim().slice(0, 80) || null;
  const vid = String(req.body.vid || '').trim().slice(0, 60) || null;
  const osnastka = String(req.body.osnastka || '').trim().slice(0, 60) || null;
  const hook = String(req.body.hook || '').trim().slice(0, 80) || null;
  const leader = String(req.body.leader || '').trim().slice(0, 120) || null;
  const tags = cleanTags(req.body.tags);
  const link = String(req.body.link || '').trim();
  let photos = Array.isArray(req.body.photos) ? req.body.photos.slice(0, 5) : [];
  photos = photos.filter(p => PHOTO_RE.test(p) && p.length < 2200000);
  const thumbs = cleanThumbs(req.body.thumbs);

  if (!water) return res.json({ ok: false, error: 'no_water' });
  if (!text && !photos.length) return res.json({ ok: false, error: 'empty' });
  if (link && !/^https?:\/\//.test(link)) return res.json({ ok: false, error: 'bad_link' });

  const { data: bannedRow } = await supabase
    .from('banned_authors').select('author').ilike('author', author).maybeSingle();
  if (bannedRow) return res.json({ ok: false, error: 'banned' });

  const verified = await getVerifiedAuthors();
  const autoPublish = verified.indexOf(author) >= 0;

  const editToken = crypto.randomBytes(12).toString('hex');

  const { data: inserted, error } = await supabase.from('posts').insert({
    water: water, author: author, text: text,
    trophy: trophy,
    photos: photos.length ? JSON.stringify(photos) : null,
    thumbs: thumbs.length ? JSON.stringify(thumbs) : null,
    fish: fish, coords: coords, depth: depth,
    clip: clip, bait: bait, feed: feed,
    vid: vid, osnastka: osnastka, hook: hook, leader: leader,
    tags: tags,
    link: link || null,
    status: autoPublish ? 1 : 0,
    edit_token: editToken,
    created_at: Date.now()
  }).select();

  if (!error) {
    LIST_CACHE.ts = 0;
    const post = inserted && inserted[0];
    if (autoPublish) {
      notifyAdmin('✅ Авто-публикация: ' + author + ' (проверенный автор)\nВодоём: ' + water +
        (fish ? '\nРыба: ' + fish : '') +
        (trophy ? '\nТрофей: ' + trophy : '') +
        (photos.length ? '\nФото: ' + photos.length + ' шт.' : ''));
      if (post) processPostRecord(post);
    } else {
      notifyAdmin('📝 Новый пост на модерацию!\nВодоём: ' + water +
        '\nАвтор: ' + author +
        (fish ? '\nРыба: ' + fish : '') +
        (trophy ? '\nТрофей: ' + trophy : '') +
        (coords ? '\nТочка: ' + coords : '') +
        (tags ? '\nСнасти: ' + tags : '') +
        (photos.length ? '\nФото: ' + photos.length + ' шт.' : '') +
        (text ? '\nТекст: ' + text.slice(0, 100) : ''));
    }
  }
  res.json({ ok: !error, auto: autoPublish,
    id: inserted && inserted[0] ? inserted[0].id : null,
    edit_token: editToken });
});

app.post('/api/posts/edit', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const id = parseInt(req.body.id, 10);
  if (!id) return res.json({ ok: false });

  const upd = {};
  if (req.body.water !== undefined) upd.water = String(req.body.water).trim().slice(0, 60);
  if (req.body.author !== undefined) upd.author = String(req.body.author).trim().slice(0, 40) || 'Аноним';
  if (req.body.trophy !== undefined) upd.trophy = String(req.body.trophy).trim().slice(0, 80) || null;
  if (req.body.fish !== undefined) upd.fish = String(req.body.fish).trim().slice(0, 60) || null;
  if (req.body.coords !== undefined) upd.coords = String(req.body.coords).trim().slice(0, 120) || null;
  if (req.body.depth !== undefined) upd.depth = String(req.body.depth).trim().slice(0, 40) || null;
  if (req.body.clip !== undefined) upd.clip = String(req.body.clip).trim().slice(0, 40) || null;
  if (req.body.bait !== undefined) upd.bait = String(req.body.bait).trim().slice(0, 80) || null;
  if (req.body.feed !== undefined) upd.feed = String(req.body.feed).trim().slice(0, 80) || null;
  if (req.body.vid !== undefined) upd.vid = String(req.body.vid).trim().slice(0, 60) || null;
  if (req.body.osnastka !== undefined) upd.osnastka = String(req.body.osnastka).trim().slice(0, 60) || null;
  if (req.body.hook !== undefined) upd.hook = String(req.body.hook).trim().slice(0, 80) || null;
  if (req.body.leader !== undefined) upd.leader = String(req.body.leader).trim().slice(0, 120) || null;
  if (req.body.text !== undefined) upd.text = String(req.body.text).trim().slice(0, 1200);
  if (req.body.tags !== undefined) upd.tags = cleanTags(req.body.tags);
  if (req.body.link !== undefined) {
    const link = String(req.body.link).trim();
    if (link && !/^https?:\/\//.test(link)) return res.json({ ok: false, error: 'bad_link' });
    upd.link = link || null;
  }
  if (req.body.photos !== undefined) {
    let photos = Array.isArray(req.body.photos) ? req.body.photos.slice(0, 5) : [];
    photos = photos.filter(p => PHOTO_RE.test(p) && p.length < 2200000);
    upd.photos = photos.length ? JSON.stringify(photos) : null;
    const thumbs = cleanThumbs(req.body.thumbs);
    upd.thumbs = thumbs.length ? JSON.stringify(thumbs) : null;
  }
  if (req.body.publishAt !== undefined) {
    const ts = parseInt(req.body.publishAt, 10) || 0;
    if (ts > Date.now()) {
      upd.publish_at = ts;
      upd.status = 3;
    }
  }

  const { error } = await supabase.from('posts').update(upd).eq('id', id);

  if (!error) {
    LIST_CACHE.ts = 0;
    const { data: p } = await supabase.from('posts').select('*').eq('id', id).maybeSingle();
    if (p) processPostRecord(p);
  }
  res.json({ ok: !error });
});

app.post('/api/posts/selfedit', async (req, res) => {
  const id = parseInt(req.body.id, 10);
  const token = String(req.body.token || '').trim();
  if (!id || !token) return res.json({ ok: false, error: 'auth' });
  const { data: p } = await supabase.from('posts')
    .select('id').eq('id', id).eq('edit_token', token).maybeSingle();
  if (!p) return res.json({ ok: false, error: 'auth' });

  const upd = {};
  if (req.body.water !== undefined) upd.water = String(req.body.water).trim().slice(0, 60);
  if (req.body.trophy !== undefined) upd.trophy = String(req.body.trophy).trim().slice(0, 80) || null;
  if (req.body.fish !== undefined) upd.fish = String(req.body.fish).trim().slice(0, 60) || null;
  if (req.body.coords !== undefined) upd.coords = String(req.body.coords).trim().slice(0, 120) || null;
  if (req.body.depth !== undefined) upd.depth = String(req.body.depth).trim().slice(0, 40) || null;
  if (req.body.clip !== undefined) upd.clip = String(req.body.clip).trim().slice(0, 40) || null;
  if (req.body.bait !== undefined) upd.bait = String(req.body.bait).trim().slice(0, 80) || null;
  if (req.body.feed !== undefined) upd.feed = String(req.body.feed).trim().slice(0, 80) || null;
  if (req.body.vid !== undefined) upd.vid = String(req.body.vid).trim().slice(0, 60) || null;
  if (req.body.osnastka !== undefined) upd.osnastka = String(req.body.osnastka).trim().slice(0, 60) || null;
  if (req.body.hook !== undefined) upd.hook = String(req.body.hook).trim().slice(0, 80) || null;
  if (req.body.leader !== undefined) upd.leader = String(req.body.leader).trim().slice(0, 120) || null;
  if (req.body.text !== undefined) upd.text = String(req.body.text).trim().slice(0, 1200);
  if (req.body.tags !== undefined) upd.tags = cleanTags(req.body.tags);
  if (req.body.link !== undefined) {
    const link = String(req.body.link).trim();
    if (link && !/^https?:\/\//.test(link)) return res.json({ ok: false, error: 'bad_link' });
    upd.link = link || null;
  }
  if (req.body.photos !== undefined) {
    let photos = Array.isArray(req.body.photos) ? req.body.photos.slice(0, 5) : [];
    photos = photos.filter(x => PHOTO_RE.test(x) && x.length < 2200000);
    if (!photos.length) return res.json({ ok: false, error: 'empty' });
    upd.photos = JSON.stringify(photos);
    const thumbs = cleanThumbs(req.body.thumbs);
    upd.thumbs = thumbs.length ? JSON.stringify(thumbs) : null;
  }

  const { error } = await supabase.from('posts').update(upd).eq('id', id);
  res.json({ ok: !error });
});

app.post('/api/posts/moderate', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const id = parseInt(req.body.id, 10);
  if (req.body.action === 'approve') {
    await supabase.from('posts').update({ status: 1 }).eq('id', id);
    const { data: p } = await supabase.from('posts').select('*').eq('id', id).maybeSingle();
    if (p) processPostRecord(p);
    LIST_CACHE.ts = 0;
  }
  if (req.body.action === 'hide') await supabase.from('posts').update({ status: 2 }).eq('id', id);
  if (req.body.action === 'restore') await supabase.from('posts').update({ status: 0 }).eq('id', id);
  if (req.body.action === 'delete') await supabase.from('posts').delete().eq('id', id);
  res.json({ ok: true });
});

app.post('/api/posts/bulk', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const action = req.body.action;
  if (action === 'approve_all') {
    const { data: toPub } = await supabase.from('posts').select('id').in('status', [0, 3]);
    await supabase.from('posts').update({ status: 1 }).in('status', [0, 3]);
    for (const row of (toPub || [])) {
      const { data: p } = await supabase.from('posts').select('*').eq('id', row.id).maybeSingle();
      if (p) processPostRecord(p);
    }
    LIST_CACHE.ts = 0;
  }
  if (action === 'delete_pending') await supabase.from('posts').delete().in('status', [0, 3]);
  if (action === 'delete_all') await supabase.from('posts').delete().neq('id', 0);
  res.json({ ok: true });
});

app.post('/api/posts/announce', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const { data: p } = await supabase.from('posts')
    .select('*').eq('id', parseInt(req.body.id, 10)).maybeSingle();
  if (!p) return res.json({ ok: false, error: 'no_post' });
  if (!GROUP_CHAT_ID) return res.json({ ok: false, error: 'no_chat' });

  let msg = '🔥 <b>Новый пост на «Постах РР4»!</b>\n\n🌊 <b>' + p.water + '</b>';
  if (p.fish) msg += '\n🎯 Рыба: ' + p.fish;
  if (p.trophy) msg += '\n🏆 Трофей: ' + p.trophy;
  if (p.coords) msg += '\n📍 Точка: ' + p.coords;
  if (p.tags) msg += '\n🏷 ' + p.tags;
  if (p.text) msg += '\n\n' + p.text.slice(0, 200);
  msg += '\n\n👀 Все посты: https://spinwin-roulette.onrender.com/posts';

  const ok = await sendTelegramMessage(GROUP_CHAT_ID, msg);
  res.json({ ok: ok });
});

app.post('/api/posts/ban', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const author = String(req.body.author || '').trim().slice(0, 40);
  if (!author || author === 'Аноним') return res.json({ ok: false, error: 'bad_author' });
  await supabase.from('banned_authors').upsert({ author: author, created_at: Date.now() });
  await supabase.from('posts').delete().eq('status', 0).ilike('author', author);
  LIST_CACHE.ts = 0;
  res.json({ ok: true });
});

app.post('/api/posts/unban', async (req, res) => {
  if (!checkAdmin(req)) return res.status(403).json({ ok: false });
  const author = String(req.body.author || '').trim();
  await supabase.from('banned_authors').delete().eq('author', author);
  LIST_CACHE.ts = 0;
  res.json({ ok: true });
});

// ====== ОТЛОЖЕННАЯ ПУБЛИКАЦИЯ ======
async function publishScheduledPosts() {
  try {
    const { data: due } = await supabase.from('posts')
      .select('id').eq('status', 3).lte('publish_at', Date.now());
    for (const p of (due || [])) {
      await supabase.from('posts').update({ status: 1 }).eq('id', p.id);
      console.log('Посты РР4: отложенный пост #' + p.id + ' опубликован по расписанию');
      const { data: full } = await supabase.from('posts').select('*').eq('id', p.id).maybeSingle();
      if (full) processPostRecord(full);
      LIST_CACHE.ts = 0;
    }
  } catch (e) { /* повторим на следующем проходе */ }
}
setInterval(publishScheduledPosts, 60 * 1000);
publishScheduledPosts();

// ====== СБОР CHAT_ID ЧЕРЕЗ БОТА ======
let tgOffset = 0;
let getUpdatesBroken = false;

async function handleRecordCallback(cb) {
  try {
    const data = String(cb.data || '');
    if (!data.startsWith('rec_ann:') && !data.startsWith('rec_skip:')) return;
    const recId = parseInt(data.split(':')[1], 10);
    if (!recId) return;

    const { data: rec } = await supabase.from('records').select('*').eq('id', recId).maybeSingle();
    if (!rec) {
      await sendTelegramMessage(cb.message.chat.id, 'Рекорд не найден (уже обновлён?).');
      return;
    }

    if (data.startsWith('rec_ann:')) {
      if (GROUP_CHAT_ID) {
        const ok = await sendTelegramMessage(GROUP_CHAT_ID, recordGroupText(rec));
        await sendTelegramMessage(cb.message.chat.id,
          ok ? '📢 Анонс рекорда отправлен в группу!' : 'Не отправилось — проверь GROUP_CHAT_ID.');
      } else {
        await sendTelegramMessage(cb.message.chat.id, 'Не задан GROUP_CHAT_ID на Render.');
      }
    } else {
      await sendTelegramMessage(cb.message.chat.id, 'Ок, анонс не отправляем 🤫');
    }

    await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/answerCallbackQuery', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callback_query_id: cb.id })
    });
  } catch (e) {
    console.log('TG: ошибка обработки кнопки рекорда -> ' + e.message);
  }
}

async function pollBotUpdates() {
  if (!BOT_TOKEN || getUpdatesBroken) return;
  try {
    const r = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/getUpdates?offset=' + tgOffset + '&timeout=0');
    const j = await r.json();
    if (!j.ok) {
      if (j.error_code === 409 && !getUpdatesBroken) {
        getUpdatesBroken = true;
        console.log('TG: у бота активен webhook — chat_id собираются только через Start игроков');
      }
      return;
    }
    for (const upd of (j.result || [])) {
      if (upd.update_id >= tgOffset) tgOffset = upd.update_id + 1;

      if (upd.callback_query) {
        await handleRecordCallback(upd.callback_query);
        continue;
      }

      const msg = upd.message;
      if (!msg || !msg.chat) continue;

      if (msg.chat.type === 'private' && msg.from) {
        console.log('TG: личное сообщение от "' + (msg.from.username || msg.from.first_name || '?') +
          '", chat_id = ' + msg.chat.id + ' (если это ты — вставь это число в ADMIN_CHAT_ID)');

        const existed = await getUser(msg.from.id); // был ли игрок ДО этого запуска
        await ensureUser(msg.from, String(msg.chat.id));

        // РЕФЕРАЛКА: /start ref<id пригласившего>
        const refMatch = String(msg.text || '').match(/^\/start(?:\s+(?:ref|REF)(\d+))?/);
        if (refMatch && refMatch[1] && !existed) {
          const fresh = await getUser(msg.from.id);
          if (fresh) await applyReferral(fresh, refMatch[1], 'ссылка бота');
        }
      }
    }
  } catch (e) { /* повторим позже */ }
}
setInterval(pollBotUpdates, 15000);
pollBotUpdates();

// ====== ПРОМОКОД ДНЯ ======
async function maybePostDailyPromo() {
  if (!GROUP_CHAT_ID) return;
  try {
    const now = new Date(Date.now() + 3 * 3600 * 1000);
    const dateStr = now.toISOString().slice(0, 10);
    const hour = now.getUTCHours();
    if (hour < DAILY_PROMO_HOUR) return;

    const markerCode = 'DAY-' + dateStr;

    const { data: claimed, error: claimErr } = await supabase
      .from('promos')
      .upsert({ code: markerCode, spins: 0 }, { onConflict: 'code', ignoreDuplicates: true })
      .select();
    if (claimErr) {
      console.log('Промокод дня: ошибка захвата метки -> ' + claimErr.message);
      return;
    }
    if (!claimed || !claimed.length) return; // метка уже занята — промокод сегодня уже выпущен

    const code = randomPromoCode();
    await supabase.from('promos').insert({ code: code, spins: 1 });

    sendTelegramMessage(GROUP_CHAT_ID,
      '🎟 <b>Промокод дня!</b>\nКод: <code>' + code + '</code>\n+1 взрыв тому, кто ПЕРВЫЙ введёт его в игре 💣');
    console.log('Промокод дня опубликован: ' + code);
  } catch (e) {
    console.log('Ошибка промокода дня: ' + e.message);
  }
}
setInterval(maybePostDailyPromo, 10 * 60 * 1000);
maybePostDailyPromo();

// ====== ПОЛУЧЕНИЕ ДОНАТОВ С DONATIONALERTS ======
async function pollDonations() {
  if (!DA_ACCESS_TOKEN) return;
  try {
    const r1 = await fetch('https://www.donationalerts.com/api/v1/alerts/donations?page=1', {
      headers: { Authorization: 'Bearer ' + DA_ACCESS_TOKEN }
    });
    if (!r1.ok) {
      console.log('DA API ответил ' + r1.status + ' — проверь токен DA_ACCESS_TOKEN и скоуп oauth-donation-index');
      return;
    }
    const j1 = await r1.json();
    const batches = [j1.data || []];
    if (j1.meta && j1.meta.last_page > 1) {
      await new Promise(res => setTimeout(res, 1100));
      const r2 = await fetch('https://www.donationalerts.com/api/v1/alerts/donations?page=' + j1.meta.last_page, {
        headers: { Authorization: 'Bearer ' + DA_ACCESS_TOKEN }
      });
      if (r2.ok) {
        const j2 = await r2.json();
        batches.push(j2.data || []);
      }
    }
    const list = batches.flat();

    for (const d of list) {
      if (d.created_at) {
        const created = new Date(d.created_at).getTime();
        if (created && created < Date.now() - DA_CUTOFF_HOURS * 3600 * 1000) continue;
      }

      const { data: existing } = await supabase
        .from('donations').select('id').eq('da_id', String(d.id)).maybeSingle();
      if (existing) continue;

      const amount = parseFloat(d.amount) || 0;
      const message = d.message || '';
      const username = d.username || '';
      console.log('DA: новый донат ' + amount + ' ₽ от ' + (username || '?') + ' — сообщение: "' + message + '"');

      let user = null;
      const nickMatch = message.match(/@([A-Za-z0-9_]{3,32})/);
      if (nickMatch) {
        const found = await supabase.from('users')
          .select('*').ilike('username', nickMatch[1]).maybeSingle();
        user = found.data;
      }
      if (!user && username) {
        const found = await supabase.from('users')
          .select('*').ilike('username', username).maybeSingle();
        user = found.data;
      }

      if (user && amount >= 100) {
        const spins = spinsForAmount(amount);
        user.spins = Number(user.spins) + spins;
        user.donated = Number(user.donated) + amount;
        const saved = await saveUser(user);
        if (!saved) {
          console.log('DA: НЕ удалось сохранить взрывы игроку ' + (user.username || user.telegram_id));
        }
        await grantTier(user);

        const { error: insErr } = await supabase.from('donations').insert({
          da_id: String(d.id), amount: amount, message: message, username: username,
          telegram_id: String(user.telegram_id),
          spins_added: spins, recognized: 1, ts: Date.now()
        });
        if (insErr) console.log('SUPABASE: не записал донат -> ' + insErr.message);
        console.log('DA: зачислено ' + spins + ' взрывов игроку ' + (user.username || user.telegram_id));

        const donText =
          '💰 ' + playerLine(user) + '\n' +
          'Донат: ' + amount + ' ₽\n' +
          'Зачислено круток: ' + spins;

        const sentToPlayer = await notifyUser(user,
          '💥 Спасибо за донат ' + amount + ' ₽! Зачислено ' + spins + ' взрывов.\nОткрой игру и крути! 🎰');
        if (!sentToPlayer || !isAdminUser(user)) {
          notifyAdmin(donText);
        }
      } else {
        const { error: insErr2 } = await supabase.from('donations').insert({
          da_id: String(d.id), amount: amount, message: message, username: username,
          telegram_id: null, spins_added: 0, recognized: 0, ts: Date.now()
        });
        if (insErr2) console.log('SUPABASE: не записал донат -> ' + insErr2.message);
        console.log('DA: донат НЕ распознан (ник не найден или сумма < 100)');
        if (amount >= 100) {
          notifyAdmin('⚠️ Донат ' + amount + ' ₽ не распознан. Сообщение: «' + (message || '—') + '», username: ' + (username || '—') + '. Зачисли вручную в админке.');
        }
      }
    }
  } catch (e) { /* повторим на следующем опросе */ }
}

setInterval(pollDonations, 30000);
pollDonations();

// ====== СТРАНИЦА АДМИНКИ ======
function getAdminHtml() {
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Админка — Золотая Удача</title>
<style>body{font-family:sans-serif;background:#111;color:#eee;padding:16px;max-width:960px;margin:0 auto}
h1{color:#FFD700;font-size:20px}
h2{color:#FFD700;font-size:15px;margin-top:18px}
table{width:100%;border-collapse:collapse;font-size:13px}
td,th{border:1px solid #333;padding:4px 7px;text-align:left}
th{background:#222;color:#FFD700}
button{background:#FFD700;border:none;padding:5px 9px;border-radius:8px;font-weight:bold;cursor:pointer}
button.gray{background:#555;color:#fff}
input,textarea{background:#1a1a1a;color:#eee;border:1px solid #444;border-radius:6px;padding:5px}
.muted{color:#888;font-size:12px}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin:10px 0}
.stat{background:#1a1a1a;border:1px solid rgba(255,215,0,.35);border-radius:10px;padding:7px 13px;min-width:110px}
.stat .num{color:#FFD700;font-size:17px;font-weight:bold}
.stat .lbl{color:#888;font-size:11px}
.progress-wrap{margin:12px 0 4px}
.progress-bar{height:16px;background:rgba(255,255,255,.08);border:1px solid rgba(255,215,0,.4);border-radius:10px;overflow:hidden}
.progress-fill{height:100%;width:0%;background:linear-gradient(90deg,#FF8C00,#FFD700);box-shadow:0 0 10px rgba(255,215,0,.5);transition:width .6s ease}
.progress-label{font-size:12px;color:#b8a878;margin-top:5px}
.mini-wrap{display:flex;align-items:center;gap:6px}
.mini-bar{height:9px;background:rgba(255,255,255,.08);border:1px solid rgba(255,215,0,.35);border-radius:6px;overflow:hidden;width:110px;flex-shrink:0}
.mini-fill{height:100%;width:0%;background:linear-gradient(90deg,#FF8C00,#FFD700);transition:width .4s ease}
.mini-num{font-size:11px;color:#b8a878;white-space:nowrap}
.tier-badge{display:inline-block;padding:2px 7px;border-radius:8px;font-size:11px;font-weight:bold;color:#111;white-space:nowrap}
.prize-badge{display:inline-block;padding:3px 12px;border-radius:9px;color:#111;font-weight:bold;font-size:12px;white-space:nowrap}
.jackpot{animation:glow 1.5s ease-in-out infinite alternate}
@keyframes glow{from{box-shadow:0 0 4px #ffd54f}to{box-shadow:0 0 14px #ffd54f}}
.scroll-box{max-height:200px;overflow-y:auto;border:1px solid #333;border-radius:8px;max-width:460px}
.win-row{display:flex;align-items:center;gap:6px;padding:3px 8px;border-bottom:1px solid #2a2a2a;font-size:11px}
.win-row .when{color:#888;min-width:74px;flex-shrink:0;font-size:10px}
.win-row .who{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
#toast{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);background:#FFD700;color:#000;padding:8px 16px;border-radius:10px;font-weight:bold;display:none;z-index:9}
</style></head><body>
<h1>🛠 Админка — Золотая Удача</h1>

<div class="stats">
  <div class="stat"><div class="num" id="stDonated">0 ₽</div><div class="lbl">всего задонатили</div></div>
  <div class="stat"><div class="num" id="stPlayers">0</div><div class="lbl">игроков</div></div>
  <div class="stat"><div class="num" id="stSpins">0</div><div class="lbl">взрывов у игроков</div></div>
  <div class="stat"><div class="num" id="stWins">0</div><div class="lbl">выигрышей (последние 50)</div></div>
  <div class="stat" id="lastDonationStat" style="display:none; min-width:200px; border-color:rgba(255,140,0,.6)">
    <div class="num" id="ldAmount">0 ₽</div>
    <div class="lbl" id="ldDetails">—</div>
  </div>
</div>

<div class="progress-wrap">
  <div class="progress-bar"><div class="progress-fill" id="progFill"></div></div>
  <div class="progress-label" id="progLabel"></div>
</div>

<h2>🏆 Выигрыши <span class="muted">(лента, свежие сверху)</span></h2>
<div id="wins" class="scroll-box">—</div>
<h2>⚠️ Нераспознанные донаты</h2><div id="unrecognized">—</div>
<h2>👥 Игроки</h2>
<div class="row"><input id="searchQ" placeholder="🔍 поиск по нику" style="width:200px"></div><br>
<div id="users">—</div>
<h2>🎟 Промокоды</h2>
<div class="row">
  <input id="promoCode" placeholder="КОД (или сгенерируй)" style="width:180px">
  <input id="promoSpins" placeholder="взрывов" type="number" value="1" style="width:70px">
  <button onclick="createPromo()">Создать</button>
  <button onclick="generatePromo()">🎲 Сгенерировать</button>
</div><br>
<div id="promos">—</div>
<h2>🤝 Приглашения</h2>
<div id="referrals">—</div>
<h2>📣 Рассылка</h2>
<div class="row" style="flex-direction:column;align-items:stretch;max-width:600px">
  <textarea id="bcText" rows="3" placeholder="Текст сообщения всем игрокам"></textarea>
  <div><button onclick="broadcast()">Отправить всем</button> <span class="muted" id="bcResult"></span></div>
</div>
<div id="toast"></div>
<script>
const KEY = new URLSearchParams(location.search).get('key');
const TIERS = [
  { name: 'Новичок', from: 0 },
  { name: 'Бронза',  from: 10000 },
  { name: 'Серебро', from: 25000 },
  { name: 'Золото',  from: 50000 },
  { name: 'Легенда', from: 100000 }
];
let USERS = [];
function fmt(n){return Number(n).toLocaleString('ru-RU')}
function toast(t){const el=document.getElementById('toast');el.textContent=t;el.style.display='block';setTimeout(function(){el.style.display='none'},4000)}
function timeStr(ts){
  if(!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleDateString('ru-RU', {day:'2-digit',month:'2-digit'}) + ' ' + d.toLocaleTimeString('ru-RU', {hour:'2-digit',minute:'2-digit'});
}
function prizeColorJs(name){
  const MAP = {'Любая наживка 5 шт':'#ffcf40','Приманки на выбор':'#4caf50','1 бутылка алкоголя':'#ef4444','Кофе 500':'#d2a24c','Кофе 1000':'#b78cff','Золотая монета 1 шт':'#ffa726','Премиум 3 дня':'#4db8ff','Майка 10 шт':'#ff6ec7','Нос 10 шт':'#9e9e9e','Бокоплав 10 шт':'#7ec84a','Медведка 10 шт':'#7ec84a','Дрейсена 10 шт':'#4db8ff','Перловица 10 шт':'#b78cff','Сбитень 10 шт':'#ff7043','Золотая монетка 2 шт':'#ffd54f','Премиум 7 дней':'#4db8ff','Премиум 30 дней':'#4caf50','Venga II 10k':'#ffd54f'};
  return MAP[name] || '#FFD700';
}
function tierColor(idx){
  const C = ['#9e9e9e','#cd7f32','#c0c0c0','#ffd54f','#ff8c00'];
  return C[idx] || '#9e9e9e';
}

async function load(){
  const r = await fetch('/api/admin/data?key=' + KEY);
  const j = await r.json();
  if(!j.ok){ document.body.innerHTML = 'Ошибка ключа'; return; }
  USERS = j.users;

  document.getElementById('stDonated').textContent = fmt(j.totalDonated) + ' ₽';
  document.getElementById('stPlayers').textContent = j.users.length;
  document.getElementById('stSpins').textContent = fmt(j.totalSpins);
  document.getElementById('stWins').textContent = j.wins.length;

  const ld = j.lastDonation;
  const ldStat = document.getElementById('lastDonationStat');
  if (ld) {
    ldStat.style.display = 'block';
    document.getElementById('ldAmount').textContent = ld.amount + ' ₽';
    document.getElementById('ldDetails').textContent = 'от ' + (ld.username || '?') + ' → +' + ld.spins_added + ' 💣' + (ld.recognized ? '' : ' (НЕ РАСПОЗНАН)');
    document.getElementById('ldAmount').style.color = ld.recognized ? '#FFD700' : '#ef4444';
  } else {
    ldStat.style.display = 'none';
  }

  const fill = document.getElementById('progFill');
  const label = document.getElementById('progLabel');
  const pct = Math.min(Math.round(j.totalDonated / 10000 * 100), 100);
  fill.style.width = pct + '%';
  label.textContent = 'Общий сбор: ' + fmt(j.totalDonated) + ' ₽ — цель 10 000 ₽ собрана на ' + pct + '%';

  document.getElementById('wins').innerHTML = j.wins.length
    ? '<div style="margin-bottom:6px"><button class="gray" onclick="clearWins()">🧹 Очистить историю выигрышей</button></div>' +
      j.wins.map(w => {
        const isJackpot = w.prize === 'Venga II 10k';
        return '<div class="win-row"><span class="when">' + timeStr(w.ts) + '</span>' +
          '<span class="who">@' + (w.username || w.telegram_id) + (w.game_nick ? ' · ' + w.game_nick : '') + '</span>' +
          '<span class="prize-badge' + (isJackpot ? ' jackpot' : '') + '" style="background:' + prizeColorJs(w.prize) + '">' + w.prize + '</span></div>';
      }).join('')
    : 'Выигрышей пока не было';

  document.getElementById('unrecognized').innerHTML = j.unrecognized.length
    ? '<div class="row" style="margin-bottom:8px"><button class="gray" onclick="clearAll()">🗑 Скрыть все нераспознанные</button></div>' +
      '<table><tr><th>Сумма</th><th>Сообщение</th><th>Кому</th></tr>' +
      j.unrecognized.map(d => '<tr><td>' + d.amount + ' ₽</td><td>' + (d.message || '—') + '</td><td>' +
        '<input id="tg' + d.id + '" placeholder="telegram_id" style="width:110px">' +
        ' <button onclick="resolve(' + d.id + ')">Зачислить</button>' +
        ' <button class="gray" onclick="delDonation(' + d.id + ')">✕</button></td></tr>').join('') + '</table>'
    : 'Нет нераспознанных донатов 👌';

  renderUsers();
  document.getElementById('promos').innerHTML = j.promos.length
    ? '<table><tr><th>Код</th><th>Взрывов</th><th>Использован</th><th></th></tr>' +
      j.promos.map(p => {
        let usedInfo = 'нет';
        if (p.used_by) {
          const displayName = p.used_username ? ('@' + p.used_username) : p.used_by;
          const gameNick = p.used_game_nick ? (' (' + p.used_game_nick + ')') : '';
          usedInfo = 'да (' + displayName + gameNick + ')';
        }
        return '<tr><td style="font-family:monospace">' + p.code + '</td><td>' + p.spins + '</td><td>' +
          usedInfo + '</td><td>' +
          '<button class="gray" onclick="delPromo(\\'' + p.code + '\\')">✕</button></td></tr>';
      }).join('') + '</table>'
    : 'Нет промокодов';

  document.getElementById('referrals').innerHTML = j.referrals.length
    ? '<table><tr><th>Игрок</th><th>Пригласил</th></tr>' +
      j.referrals.map(rr => '<tr><td>@' + rr.invited + '</td><td>@' + rr.by + '</td></tr>').join('') + '</table>'
    : 'Пока никто никого не приглашал';
}

function renderUsers(){
  const q = (document.getElementById('searchQ').value || '').toLowerCase();
  const list = USERS.filter(u =>
    !q || (u.username || '').toLowerCase().indexOf(q) >= 0 ||
    (u.game_nick || '').toLowerCase().indexOf(q) >= 0 ||
    String(u.telegram_id).indexOf(q) >= 0);
  document.getElementById('users').innerHTML = list.length
    ? '<table><tr><th>Ник TG</th><th>Ник в игре</th><th>🔔</th><th>Титул</th><th>Прогресс до след. титула</th><th>Взрывы</th><th>Донат</th><th>Приглашено</th><th>Бонусы</th><th>Корректировка</th></tr>' +
      list.map(u => {
        const d = Number(u.donated) || 0;
        const tIdx = Number(u.tier) || 0;
        const cur = TIERS[tIdx] || TIERS[0];
        const next = TIERS[tIdx + 1] || null;
        let p;
        let lbl;
        if (!next) { p = 100; lbl = 'MAX'; }
        else {
          const span = next.from - cur.from;
          p = Math.min(Math.round((d - cur.from) / span * 100), 100);
          lbl = p + '% · до ' + next.name + ' ' + fmt(Math.max(next.from - d, 0)) + ' ₽';
        }
        const nick = (u.game_nick || '').replace(/"/g, '&quot;');
        return '<tr><td>' + (u.username || u.telegram_id) + '</td><td>' +
          '<input id="gn' + u.telegram_id + '" value="' + nick + '" maxlength="40" style="width:110px" placeholder="—">' +
          '</td><td>' + (u.hasChat ? '🔔' : '🔕') + '</td>' +
          '<td><span class="tier-badge" style="background:' + tierColor(tIdx) + '">' + (u.tierName || cur.name) + '</span></td>' +
          '<td><div class="mini-wrap"><div class="mini-bar"><div class="mini-fill" style="width:' + p + '%"></div></div>' +
          '<span class="mini-num">' + lbl + '</span></div></td>' +
          '<td><input id="sp' + u.telegram_id + '" type="number" value="' + u.spins + '" style="width:55px"></td>' +
          '<td><input id="dn' + u.telegram_id + '" type="number" value="' + u.donated + '" style="width:70px"></td>' +
          '<td>' + (u.invited_count || 0) + ' чел.</td>' +
          '<td>+' + (u.ref_paid || 0) + ' 💣</td>' +
          '<td>' +
          '<button onclick="saveUser(\\'' + u.telegram_id + '\\')">Сохранить</button> ' +
          '<button onclick="addSpins(\\'' + u.telegram_id + '\\')">+1</button></td></tr>';
      }).join('') + '</table>'
    : 'Никого не найдено';
}

async function clearWins(){
  if (!confirm('Удалить ВСЮ историю выигрышей? Действие необратимо.')) return;
  await fetch('/api/admin/clear-wins', { method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ key: KEY }) });
  toast('История выигрышей очищена 🧹');
  load();
}
async function saveUser(id){
  const spins = document.getElementById('sp' + id).value;
  const donated = document.getElementById('dn' + id).value;
  const gameNick = document.getElementById('gn' + id).value;
  await fetch('/api/admin/update-user', { method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ key: KEY, telegramId: id, spins: spins, donated: donated, gameNick: gameNick }) });
  toast('Сохранено ✅');
  load();
}
async function addSpins(id){
  await fetch('/api/admin/add-spins', { method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ key: KEY, telegramId: id, amount: 1 }) });
  load();
}
async function resolve(id){
  const tg = document.getElementById('tg' + id).value;
  await fetch('/api/admin/resolve-donation', { method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ key: KEY, donationId: id, telegramId: tg }) });
  load();
}
async function delDonation(id){
  await fetch('/api/admin/delete-donation', { method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ key: KEY, donationId: id }) });
  toast('Скрыто 🗑');
  load();
}
async function clearAll(){
  if (!confirm('Скрыть ВСЕ нераспознанные донаты? Они больше не будут показываться и напоминать о себе.')) return;
  await fetch('/api/admin/clear-donations', { method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ key: KEY }) });
  toast('Скрыто 🗑');
  load();
}
async function createPromo(){
  const code = document.getElementById('promoCode').value.trim().toUpperCase();
  const spins = document.getElementById('promoSpins').value || 1;
  const r = await fetch('/api/admin/create-promo', { method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ key: KEY, code: code, spins: +spins }) });
  const j = await r.json();
  if (j.ok) {
    toast('Ручной промокод дня: ' + j.code);
    document.getElementById('promoCode').value='';
  }
  else toast('Такой код уже есть');
  load();
}
async function generatePromo(){
  const spins = document.getElementById('promoSpins').value || 1;
  const r = await fetch('/api/admin/generate-promo', { method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ key: KEY, spins: +spins }) });
  const j = await r.json();
  if (j.ok) {
    toast('Ручной промокод дня: ' + j.code);
    navigator.clipboard && navigator.clipboard.writeText(j.code);
  }
  load();
}
async function delPromo(code){
  await fetch('/api/admin/delete-promo', { method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ key: KEY, code: code }) });
  load();
}
async function broadcast(){
  const text = document.getElementById('bcText').value.trim();
  if (!text) return;
  const r = await fetch('/api/admin/broadcast', { method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ key: KEY, text: text }) });
  const j = await r.json();
  document.getElementById('bcResult').textContent = 'Доставлено: ' + j.sent;
}
document.getElementById('searchQ').addEventListener('input', renderUsers);
load();
setInterval(load, 15000);
</script>

<!-- Падающий снег -->
<canvas id="snow" style="position:fixed;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:9999;"></canvas>
<script>
(function () {
  var c = document.getElementById('snow');
  var ctx = c.getContext('2d');
  var flakes = [];
  var isMobile = window.innerWidth < 700;

  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = window.innerWidth * dpr;
    c.height = window.innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  window.addEventListener('resize', resize);

  function count() {
    return isMobile ? 40 : 90;
  }

  function makeFlake(startAnywhere) {
    return {
      x: Math.random() * window.innerWidth,
      y: startAnywhere ? Math.random() * window.innerHeight : -10,
      r: 1 + Math.random() * 2.6,
      speed: 0.4 + Math.random() * 1.1,
      drift: Math.random() * 1.4 - 0.7,
      phase: Math.random() * Math.PI * 2,
      opacity: 0.35 + Math.random() * 0.55
    };
  }

  for (var i = 0; i < count(); i++) flakes.push(makeFlake(true));

  var angle = 0;
  function draw() {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    ctx.fillStyle = '#ffffff';
    angle += 0.004;

    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      f.y += f.speed;
      f.x += Math.sin(angle + f.phase) * 0.35 + f.drift * 0.15;

      ctx.globalAlpha = f.opacity;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();

      if (f.y > window.innerHeight + 10) flakes[i] = makeFlake(false);
      if (f.x > window.innerWidth + 10) f.x = -10;
      if (f.x < -10) f.x = window.innerWidth + 10;
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(draw);
  }
  draw();
})();
</script>
</body></html>`;
}

// ====== СТАРТ ======
app.listen(PORT, () => {
  console.log('Золотая Удача запущена на порту ' + PORT);
});

// ====== БОТ «ПОСТЫ РР4» ======
require('./bot');
