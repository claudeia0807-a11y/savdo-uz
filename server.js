// Savdo uz — Telegram orqali tasdiqlash serveri (qoʻshimcha paketlarsiz, Node 18+)
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const TOKEN = process.env.BOT_TOKEN, BOT = process.env.BOT_USERNAME || "savdouz_market_bot";
const PORT = process.env.PORT || 3000;
if (!TOKEN) { console.error("BOT_TOKEN oʻrnatilmagan"); process.exit(1); }
const API = `https://api.telegram.org/bot${TOKEN}`;
const tg = (m, body) => fetch(`${API}/${m}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json());

const sessions = new Map(); // sid -> {phone, code, exp, tries, chatId, ok}
setInterval(() => { for (const [k, v] of sessions) if (v.exp < Date.now()) sessions.delete(k); }, 60000);
const last9 = s => String(s).replace(/\D/g, "").slice(-9);

// ---- Telegram bot (long polling) ----
async function poll(offset = 0) {
  try {
    const r = await tg("getUpdates", { offset, timeout: 30, allowed_updates: ["message"] });
    for (const u of r.result || []) { offset = u.update_id + 1; await handle(u.message).catch(console.error); }
  } catch (e) { await new Promise(r => setTimeout(r, 3000)); }
  poll(offset);
}
async function handle(m) {
  if (!m) return;
  const chat = m.chat.id;
  if (m.text && m.text.startsWith("/start")) {
    const sid = m.text.split(" ")[1];
    const s = sessions.get(sid);
    if (!s || s.exp < Date.now()) return tg("sendMessage", { chat_id: chat, text: "Havola eskirgan. Saytga qaytib, qaytadan urinib koʻring." });
    s.chatId = m.from.id;
    s.sid = sid; pending.set(m.from.id, sid);
    return tg("sendMessage", { chat_id: chat, text: "Savdo uz: tasdiqlash uchun raqamingizni ulashing 👇",
      reply_markup: { keyboard: [[{ text: "📱 Raqamni ulashish", request_contact: true }]], resize_keyboard: true, one_time_keyboard: true } });
  }
  if (m.contact) {
    const sid = pending.get(m.from.id), s = sessions.get(sid);
    if (!s || s.exp < Date.now()) return tg("sendMessage", { chat_id: chat, text: "Avval saytdan boshlang." });
    if (m.contact.user_id !== m.from.id) return tg("sendMessage", { chat_id: chat, text: "Faqat oʻz raqamingizni ulashing." });
    if (last9(m.contact.phone_number) !== last9(s.phone)) return tg("sendMessage", { chat_id: chat, text: "Bu raqam saytda yozgan raqamingizga mos kelmadi.", reply_markup: { remove_keyboard: true } });
    s.code = String(crypto.randomInt(100000, 1000000)); s.exp = Date.now() + 5 * 60000;
    pending.delete(m.from.id);
    return tg("sendMessage", { chat_id: chat, text: `Savdo uz tasdiqlash kodi: ${s.code}\nKodni hech kimga bermang. Amal qilish muddati: 5 daqiqa.`, reply_markup: { remove_keyboard: true } });
  }
}
const pending = new Map(); // telegram user id -> sid

// ---- Sayt API ----
const hits = new Map();
const limited = ip => { const n = (hits.get(ip) || 0) + 1; hits.set(ip, n); setTimeout(() => hits.set(ip, (hits.get(ip) || 1) - 1), 60000); return n > 20; };
const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
const readBody = req => new Promise(r => { let b = ""; req.on("data", c => { b += c; if (b.length > 5000) req.destroy(); }); req.on("end", () => { try { r(JSON.parse(b)); } catch { r({}); } }); });

http.createServer(async (req, res) => {
  const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress;
  if (req.method === "POST" && req.url === "/api/send-code") {
    if (limited(ip)) return json(res, 429, { error: "Koʻp urinish" });
    const { phone } = await readBody(req);
    if (!/^998\d{9}$/.test(phone || "")) return json(res, 400, { error: "Raqam notoʻgʻri" });
    const sid = crypto.randomBytes(12).toString("hex");
    sessions.set(sid, { phone, code: null, exp: Date.now() + 10 * 60000, tries: 0 });
    return json(res, 200, { sid, link: `https://t.me/${BOT}?start=${sid}` });
  }
  if (req.method === "POST" && req.url === "/api/verify") {
    if (limited(ip)) return json(res, 429, { error: "Koʻp urinish" });
    const { sid, code } = await readBody(req);
    const s = sessions.get(sid);
    if (!s || s.exp < Date.now()) return json(res, 400, { error: "Muddati tugadi. Qayta yuboring" });
    if (!s.code) return json(res, 400, { error: "Avval botdan kodni oling" });
    if (++s.tries > 5) { sessions.delete(sid); return json(res, 400, { error: "Juda koʻp urinish. Qayta yuboring" }); }
    if (String(code) !== s.code) return json(res, 400, { error: "Kod notoʻgʻri" });
    sessions.delete(sid);
    return json(res, 200, { ok: true });
  }
  // statik fayllar
  const file = path.join(__dirname, "public", req.url === "/" ? "index.html" : path.normalize(req.url).replace(/^(\.\.[\/\\])+/, ""));
  fs.readFile(file, (e, d) => { if (e) { res.writeHead(404); return res.end("Topilmadi"); } res.writeHead(200, { "Content-Type": file.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream" }); res.end(d); });
}).listen(PORT, () => { console.log("Server ishga tushdi:", PORT); poll(); });
