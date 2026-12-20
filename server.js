'use strict';
// بوت عروض الباقات — اورنج / اتصالات / فودافون / WE
// بيعرض الباقات الرسمية بس: اسم، سعر، صلاحية، ولينك صفحة الشركة.
// مش بيطلب رقم موبايل ولا باسورد ولا كود تحقق، ومش بيفعّل أي حاجة.

const http = require('http');
const fs = require('fs');
const path = require('path');

const DATA = JSON.parse(fs.readFileSync(path.join(__dirname, 'data.json'), 'utf8'));
const TOKEN = process.env.BOT_TOKEN || '';
const SECRET = process.env.WEBHOOK_SECRET || 'offershook';
const PORT = parseInt(process.env.PORT || '8080', 10);
const BASE = (process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL || '').replace(/\/$/, '');
const WEBHOOK_PATH = '/tg/' + SECRET;

const started = new Date().toISOString();
const stats = { updates: 0, messages: 0, callbacks: 0, errors: 0, lastUpdateAt: null, webhook: null };
const seen = new Set();
const DRY = process.env.DRY === '1';
const dryLog = [];

// ---------- Telegram API ----------
/* ---- NOVA-style coloured buttons (shared snippet, same in every Hamo bot) ----
   Bot API `style` on an inline button: "success" = green, "danger" = red, "primary" = blue.
   Telegram clients released after 9 Feb 2026 render it; older clients ignore it and show plain buttons.
   Red is kept for real danger only (delete / clear / cancel / blocked or broken); every other row alternates blue and green.
   Adds style only. Every button, row, callback and flow stays exactly as it was. */
var BTN_DANGER_RE = /delete|remove|clear|reset|cancel|stop|block|ban|wipe|danger|broken|unsupported|disabled|\u062d\u0630\u0641|\u0627\u0645\u0633\u062d|\u0645\u0633\u062d|\u0625\u0644\u063a\u0627\u0621|\u0627\u0644\u063a\u0627\u0621|\u0623\u0648\u0642\u0641|\u0625\u064a\u0642\u0627\u0641|\u0627\u064a\u0642\u0627\u0641|\u0628\u0644\u0651\u063a|\u0628\u0644\u0627\u063a|\u062e\u0637\u0631|\u0645\u0634 \u0645\u062f\u0639\u0648\u0645|\u063a\u064a\u0631 \u0645\u062f\u0639\u0648\u0645|\u0645\u062a\u0639\u0637\u0644|\u0645\u0634 \u0634\u063a\u0627\u0644|\u0645\u0634\u0643\u0644\u0629|\u062a\u0639\u0630\u0651\u0631/i;
var BTN_SAFE_CYCLE = ["primary", "success"];
function paintBtnDanger(btn) {
  var hay = String(btn.text || "") + " " + String(btn.callback_data || "") + " " + String(btn.url || "");
  return BTN_DANGER_RE.test(hay);
}
function paintMarkup(markup) {
  if (!markup || !Array.isArray(markup.inline_keyboard)) return markup;
  var rows = [];
  for (var r = 0; r < markup.inline_keyboard.length; r++) {
    var row = markup.inline_keyboard[r];
    var list = Array.isArray(row) ? row : [row];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var btn = list[i];
      if (!btn || typeof btn !== "object" || btn.style !== undefined) { out.push(btn); continue; }
      out.push(Object.assign({}, btn, { style: paintBtnDanger(btn) ? "danger" : BTN_SAFE_CYCLE[r % BTN_SAFE_CYCLE.length] }));
    }
    rows.push(out);
  }
  return Object.assign({}, markup, { inline_keyboard: rows });
}
function paintPayload(payload) {
  if (payload && payload.reply_markup) payload.reply_markup = paintMarkup(payload.reply_markup);
  return payload;
}
async function tg(method, payload) {
  if (DRY) {
    dryLog.push({ method, payload });
    if (dryLog.length > 30) dryLog.shift();
    return { ok: true, dry: true };
  }
  if (!TOKEN) throw new Error('no BOT_TOKEN');
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(paintPayload(payload || {}))
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`${method}: ${j.description || r.status}`);
  return j.result;
}

async function send(chatId, text, keyboard, extra) {
  return tg('sendMessage', Object.assign({
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: keyboard ? { inline_keyboard: keyboard } : undefined
  }, extra || {}));
}

async function edit(chatId, messageId, text, keyboard) {
  try {
    return await tg('editMessageText', {
      chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: keyboard ? { inline_keyboard: keyboard } : undefined
    });
  } catch (e) {
    if (String(e.message).includes('message is not modified')) return null;
    throw e;
  }
}

// ---------- helpers ----------
const money = (n) => (Number.isInteger(n) ? String(n) : String(n)) + ' جنيه';
const carrierById = (id) => DATA.carriers.find((c) => c.id === id);
const catLabel = (c) => (c.categories.internet ? '' : '');
const CAT_EMOJI = { internet: '🌐', minutes: '📞', social: '💬' };

function updatedLine() {
  return `🕒 <b>آخر تحديث للأسعار:</b> ${DATA.updated_label}`;
}

function mainView() {
  const rows = [];
  const cs = DATA.carriers;
  for (let i = 0; i < cs.length; i += 2) {
    rows.push(cs.slice(i, i + 2).map((c) => ({ text: `${c.emoji} ${c.name}`, callback_data: 'c:' + c.id })));
  }
  rows.push([{ text: '🕒 آخر تحديث للأسعار', callback_data: 'u' }]);
  rows.push([{ text: 'ℹ️ البوت ده بيعمل إيه', callback_data: 'a' }]);
  return {
    text:
      'أهلاً بيك 👋\n\n' +
      'البوت ده بيعرض <b>الباقات الرسمية</b> للموبايل من اورنج واتصالات وفودافون وWE: الاسم، السعر، الصلاحية، ولينك صفحة الشركة تشتري منها.\n\n' +
      'إحنا مش بنبيع ومش بنفعّل أي حاجة، و<b>عمرنا ما بنطلب</b> رقم موبايل أو باسورد أو كود تحقق.\n\n' +
      updatedLine() +
      '\n⚠️ الأسعار والشروط ممكن تتغير من الشركة في أي وقت، والشراء من موقع الشركة نفسه.' +
      '\n\nاختار الشركة:',
    keyboard: rows
  };
}

function carrierView(id) {
  const c = carrierById(id);
  if (!c) return mainView();
  const rows = [];
  for (const key of ['internet', 'minutes', 'social']) {
    const cat = c.categories[key];
    if (!cat) continue;
    const n = cat.bundles.length;
    rows.push([{
      text: `${CAT_EMOJI[key]} ${cat.label}${n ? ` (${n})` : ' — قريباً'}`,
      callback_data: 'k:' + c.id + ':' + key
    }]);
  }
  rows.push([{ text: '🌐 صفحة الشركة الرسمية', url: c.site }]);
  rows.push([{ text: '⬅️ رجوع', callback_data: 'm' }]);
  return {
    text: `${c.emoji} <b>${c.name}</b>\n\nاختار القسم اللي يهمك:`,
    keyboard: rows
  };
}

function categoryView(id, key) {
  const c = carrierById(id);
  if (!c || !c.categories[key]) return mainView();
  const cat = c.categories[key];
  if (!cat.bundles.length) {
    return {
      text: `${c.emoji} <b>${c.name}</b> — ${CAT_EMOJI[key]} ${cat.label}\n\n` +
        'مفيش باقات في القسم ده قدرت أتأكد من سعرها من الموقع الرسمي لحد دلوقتي.\n' +
        'أحسن ما أحط رقم مش متأكد منه، سيبته فاضي — هيتضاف أول ما يتأكد.\n\n' + updatedLine(),
      keyboard: [
        [{ text: '🌐 صفحة الشركة الرسمية', url: c.site }],
        [{ text: '⬅️ رجوع', callback_data: 'c:' + c.id }]
      ]
    };
  }
  const rows = cat.bundles.map((b) => [{
    text: `${b.name} — ${money(b.price)} / ${b.validity}`,
    callback_data: 'b:' + c.id + ':' + key + ':' + b.id
  }]);
  rows.push([{ text: '⬅️ رجوع', callback_data: 'c:' + c.id }]);
  return {
    text: `${c.emoji} <b>${c.name}</b> — ${CAT_EMOJI[key]} ${cat.label}\n\n` +
      `اختار الباقة (${cat.bundles.length} باقة):\n` + updatedLine(),
    keyboard: rows
  };
}

function bundleView(id, key, bid) {
  const c = carrierById(id);
  if (!c) return mainView();
  const cat = c.categories[key];
  const b = cat && cat.bundles.find((x) => x.id === bid);
  if (!b) return categoryView(id, key);
  const lines = [
    `${c.emoji} <b>${c.name}</b> — ${cat.label}`,
    '',
    `📦 <b>${b.name}</b>`,
    `💰 السعر: <b>${money(b.price)}</b>`,
    `⏳ الصلاحية: ${b.validity}`,
    b.desc ? `📄 ${b.desc}` : null,
    b.code ? `☎️ كود الاشتراك: <code>${b.code}</code>` : null,
    '',
    '🔗 التفاصيل والشراء من صفحة الشركة نفسها (الزرار تحت) — الأسعار والشروط ممكن تتغير من الشركة في أي وقت.',
    `🕒 السعر ده متقرأ من الموقع الرسمي يوم <b>${DATA.updated_label}</b>.`,
    `🔗 المصدر: ${b.url}`,
    '',
    '⚠️ البوت مش بيفعّل حاجة ومش بيطلب منك رقم ولا باسورد ولا كود تحقق.'
  ].filter(Boolean);
  return {
    text: lines.join('\n'),
    keyboard: [
      [{ text: '🌐 افتح صفحة الشركة', url: b.url }],
      [{ text: '⬅️ رجوع للقائمة', callback_data: 'k:' + c.id + ':' + key }]
    ]
  };
}

function updatedView() {
  return {
    text: `🕒 <b>آخر تحديث للأسعار:</b> ${DATA.updated_label}\n\n${DATA.note}\n\n` +
      DATA.carriers.map((c) => {
        const n = ['internet', 'minutes', 'social']
          .reduce((s, k) => s + (c.categories[k] ? c.categories[k].bundles.length : 0), 0);
        return `${c.emoji} ${c.name}: ${n} باقة`;
      }).join('\n') +
      '\n\nمصادر الأسعار:\n' +
      [...new Set(DATA.carriers.flatMap((c) => ['internet', 'minutes', 'social']
        .flatMap((k) => (c.categories[k] ? c.categories[k].bundles.map((b) => b.url) : []))))]
        .map((u) => '• ' + u).join('\n'),
    keyboard: [[{ text: '⬅️ رجوع', callback_data: 'm' }]]
  };
}

function aboutView() {
  return {
    text:
      'ℹ️ <b>البوت ده بيعمل إيه</b>\n\n' +
      '• بيعرض الباقات الرسمية للشركات الأربعة: الاسم، السعر بالجنيه، الصلاحية، ولينك صفحة الشركة.\n' +
      '• كل سعر مكتوب جنبه تاريخ قراءته من الموقع الرسمي.\n' +
      '• لو سعر باقة مش متأكدين منه، الباقة مش بتتعرض.\n\n' +
      '<b>اللي البوت عمره ما بيعمله:</b>\n' +
      '• مش بيطلب رقم موبايل، ولا باسورد حساب (My Orange أو غيره)، ولا كود تحقق OTP.\n' +
      '• مش بيدخل على حسابك، ومش بيفعّل أي باقة بدالك.\n' +
      '• مش بيوعد بإنترنت مجاني ولا باقات «تم تفعيلها».\n\n' +
      'أي حد يطلب منك رقمك أو الباسورد باسم البوت ده — يبقى مش إحنا. اقفل المحادثة فوراً.',
    keyboard: [[{ text: '⬅️ رجوع', callback_data: 'm' }]]
  };
}

// ---------- update handling ----------
async function handleMessage(msg) {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();
  stats.messages++;
  if (text === '/start' || text === '/menu' || !text) {
    const v = mainView();
    return send(chatId, v.text, v.keyboard);
  }
  if (text === '/help' || text === '/about') {
    const v = aboutView();
    return send(chatId, v.text, v.keyboard);
  }
  if (text === '/prices' || text === '/update') {
    const v = updatedView();
    return send(chatId, v.text, v.keyboard);
  }
  const v = mainView();
  return send(chatId, v.text, v.keyboard);
}

async function handleCallback(cb) {
  stats.callbacks++;
  const chatId = cb.message.chat.id;
  const mid = cb.message.message_id;
  const data = cb.data || '';
  let v;
  if (data === 'm') v = mainView();
  else if (data === 'u') v = updatedView();
  else if (data === 'a') v = aboutView();
  else if (data.startsWith('c:')) v = carrierView(data.split(':')[1]);
  else if (data.startsWith('k:')) v = categoryView(data.split(':')[1], data.split(':')[2]);
  else if (data.startsWith('b:')) {
    const [, cid, key, bid] = data.split(':');
    v = bundleView(cid, key, bid);
  } else v = mainView();
  await tg('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {});
  try {
    await edit(chatId, mid, v.text, v.keyboard);
  } catch (e) {
    await send(chatId, v.text, v.keyboard);
  }
}

async function handleUpdate(u) {
  stats.updates++;
  stats.lastUpdateAt = new Date().toISOString();
  if (u.callback_query) return handleCallback(u.callback_query);
  if (u.message) return handleMessage(u.message);
}

// ---------- http ----------
function json(res, code, obj) {
  const body = JSON.stringify(obj, null, 1);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (req.method === 'GET' && (url === '/' || url === '/health')) {
    return json(res, 200, {
      ok: true, bot: 'عروض الباقات', started, port: PORT,
      webhook_path_set: WEBHOOK_PATH, webhook: stats.webhook,
      prices_updated: DATA.updated_at, stats
    });
  }
  if (req.method === 'GET' && url === '/drylog') {
    return json(res, 200, { dry: DRY, calls: dryLog });
  }
  if (req.method === 'GET' && url === '/selftest') {
    const out = { main: mainView(), carriers: {}, bundles_checked: 0, bundles_total: 0, missing: [] };
    for (const c of DATA.carriers) {
      out.carriers[c.id] = { menu: carrierView(c.id), cats: {} };
      for (const k of ['internet', 'minutes', 'social']) {
        const cv = categoryView(c.id, k);
        out.carriers[c.id].cats[k] = { buttons: cv.keyboard.length, head: cv.text.split('\n')[0] };
        for (const b of (c.categories[k] ? c.categories[k].bundles : [])) {
          out.bundles_total++;
          const bv = bundleView(c.id, k, b.id);
          if (bv.text.includes(b.name) && bv.text.includes(money(b.price)) && b.url && /^https:\/\//.test(b.url)) out.bundles_checked++;
          else out.missing.push(c.id + '/' + k + '/' + b.id);
        }
      }
    }
    return json(res, 200, out);
  }
  if (req.method === 'POST' && url === WEBHOOK_PATH) {
    let body = '';
    req.on('data', (chunk) => { body += chunk; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
      try {
        const u = JSON.parse(body || '{}');
        if (u.update_id && seen.has(u.update_id)) return;
        if (u.update_id) { seen.add(u.update_id); if (seen.size > 500) seen.clear(); }
        await handleUpdate(u);
      } catch (e) {
        stats.errors++;
        console.error('[update-error]', e.message);
      }
    });
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

async function registerWebhook() {
  if (!TOKEN) { stats.webhook = { ok: false, error: 'no BOT_TOKEN' }; return; }
  if (!BASE) { stats.webhook = { ok: false, error: 'no RENDER_EXTERNAL_URL' }; return; }
  const url = BASE + WEBHOOK_PATH;
  try {
    await tg('setWebhook', {
      url,
      secret_token: SECRET,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false
    });
    const info = await tg('getWebhookInfo', {});
    stats.webhook = { ok: true, url: info.url, pending: info.pending_update_count, last_error: info.last_error_message || null };
    console.log('[webhook] set:', url, 'pending:', info.pending_update_count);
  } catch (e) {
    stats.webhook = { ok: false, error: e.message };
    console.error('[webhook-error]', e.message);
  }
}

server.listen(PORT, () => {
  console.log(`offers bot listening on ${PORT}, webhook path ${WEBHOOK_PATH}`);
  registerWebhook();
});
