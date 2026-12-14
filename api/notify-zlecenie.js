// Vercel Serverless Function - powiadomienie o nowym zleceniu (brief z /zlecenie)
// POST /api/notify-zlecenie { name, email, phone?, category|type, description|brief, budget?, timeline?, company(honeypot), token? }
// GET  /api/notify-zlecenie?token=1 -> { token } (podpisany znacznik czasu; formularz pobiera go przy pierwszym dotknieciu pola)
// Dwa kanaly dostarczenia (lead nie ginie): Telegram (jesli env) + email SES (reuzywa newsletter-send.js).
// Sukces gdy zadzialal co najmniej jeden kanal. Tresc maila = dane leada (PII) -> tylko do skrzynki wlasciciela.
//
// ANTY-SPAM (od 03.09.2026, po fali botow z USA: +1, opis po angielsku, pierwsza opcja w kazdym select):
// 1. honeypot `company` (bylo), 2. Origin/Referer (bylo), 3. punktacja spamScore() -> >= SPAM_DROP = ciche "ok" bez wysylki,
// 4. token czasu (HMAC, min. 4 s od pobrania do wysylki), 5. Cloudflare Turnstile, gdy ustawiony TURNSTILE_SECRET_KEY (na razie brak).

//
// OD 11.12.2026 (zgoda Darka „poprawki 1 2, tak”):
// - kazde zgloszenie zapisuje sie w Firestore `zlecenia/kontakt_*` (case_type kontakt, status new) PRZED powiadomieniami,
// - klient dostaje krotkie potwierdzenie mailem (tylko gdy spamScore < SPAM_FLAG),
// - GET ?przypomnienia=1 z Bearer KONTAKT_PRZYPOMNIENIE_SECRET (albo CRON_SECRET): Telegram do Darka o zgloszeniach bez odpowiedzi
//   od 20 h (status new, bez reminder_at), tylko 8:00-21:00 czasu polskiego. Wywoluje launchd na iMacu co godzine.
//   „Odpisane” w panelu (status answered) zatrzymuje przypomnienie.

const crypto = require("crypto");
const lib = require("./newsletter-send.js");
const store = require("./_async-firestore");

const REMIND_AFTER_MS = 20 * 60 * 60 * 1000;
const PANEL_URL = "https://ai-team.pl/panel#leady";

// Zaleznosci zewnetrzne w jednym miejscu, zeby testy mogly je podmienic.
const deps = {
  now: () => Date.now(),
  firestoreToken: () => store.getServerFirestoreToken(),
  setDoc: (...a) => store.setDoc(...a),
  queryEqual: (...a) => store.queryEqual(...a),
  telegram: sendTelegram,
  email: (msg) => lib.sendSesEmail(msg, lib.getAwsConfig()),
};

async function sendTelegram(text) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!botToken || !chatId) return "off";
  const tg = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
  if (!tg.ok) throw new Error("telegram:" + tg.status);
  return "sent";
}

function firstName(name) {
  const f = String(name || "").trim().split(/\s+/)[0] || "";
  return f.length > 1 && f.length <= 30 ? f : "";
}

// Potwierdzenie dla klienta. Bez powtarzania tresci jego wiadomosci (formularz nie moze sluzyc do wysylki cudzych tekstow).
function confirmationEmail({ name, lang }) {
  const n = firstName(name);
  if (lang === "en") {
    const hi = n ? `Hi ${n},` : "Hi,";
    const lines = [
      hi,
      "thank you for your message sent through ai-team.pl.",
      "I will read it and reply by the next working day at the latest.",
      "If it is urgent, call or message me on WhatsApp: +48 730 600 383.",
      "",
      "Darek Szuca",
      "AI-Team, ai-team.pl",
    ];
    const foot = "You received this email because this address was entered in the contact form on ai-team.pl. If it was not you, please ignore it.";
    return { subject: "I have your message", text: lines.join("\n") + "\n\n" + foot, html: mailHtml(lines, foot) };
  }
  const hi = n ? `Cześć ${n},` : "Cześć,";
  const lines = [
    hi,
    "dziękuję za wiadomość wysłaną przez ai-team.pl.",
    "Przeczytam ją i odpiszę najpóźniej następnego dnia roboczego.",
    "Jeśli sprawa jest pilna, zadzwoń albo napisz na WhatsApp: 730 600 383.",
    "",
    "Darek Szuca",
    "AI-Team, ai-team.pl",
  ];
  const foot = "Ten mail przyszedł, bo ten adres wpisano w formularzu kontaktowym na ai-team.pl. Jeśli to nie Ty, zignoruj go.";
  return { subject: "Mam Twoją wiadomość", text: lines.join("\n") + "\n\n" + foot, html: mailHtml(lines, foot) };
}

function mailHtml(lines, foot) {
  const body = lines.map((l) => (l ? `<p style="margin:0 0 6px">${esc(l)}</p>` : `<p style="margin:0 0 6px">&nbsp;</p>`)).join("");
  return `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1c1917">${body}<p style="margin:18px 0 0;font-size:12px;color:#78716c">${esc(foot)}</p></div>`;
}

function warsawHour(ms) {
  return Number(new Intl.DateTimeFormat("pl-PL", { hour: "2-digit", hour12: false, timeZone: "Europe/Warsaw" }).format(new Date(ms)));
}

async function runReminders(req, res) {
  const secret = process.env.KONTAKT_PRZYPOMNIENIE_SECRET || process.env.CRON_SECRET || "";
  const auth = String(req.headers.authorization || "");
  const expect = `Bearer ${secret}`;
  if (!secret || auth.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(auth), Buffer.from(expect))) {
    return lib.sendJson(res, 401, { ok: false, error: "Brak uprawnień." });
  }
  const now = deps.now();
  const hour = warsawHour(now);
  if (hour < 8 || hour >= 21) return lib.sendJson(res, 200, { ok: true, skipped: "poza 8-21", checked: 0, sent: 0 });

  const token = await deps.firestoreToken();
  const open = await deps.queryEqual("zlecenia", { case_type: "kontakt", status: "new" }, token, 50);
  let sent = 0;
  const failed = [];
  for (const d of open) {
    const created = Date.parse(d.created_at || "");
    if (!created || now - created < REMIND_AFTER_MS || d.reminder_at) continue;
    const hours = Math.floor((now - created) / 3600000);
    const text = `⏰ BEZ ODPOWIEDZI OD ${hours} H (/kontakt)\n\n👤 ${d.name || "?"}\n📧 ${d.email || "?"}\n📞 ${d.phone || "nie podano"}\n\n📝 ${String(d.context || "").slice(0, 300)}\n\nPo odpowiedzi kliknij „Odpisane” w panelu: ${PANEL_URL}`;
    try {
      const r = await deps.telegram(text);
      if (r !== "sent") { failed.push(d.id); continue; }
      await deps.setDoc(`zlecenia/${d.id}`, { reminder_at: new Date(now).toISOString() }, token, ["reminder_at"]);
      sent++;
    } catch (e) {
      failed.push(d.id);
      console.error("notify-zlecenie: przypomnienie nieudane", d.id, e.message || e);
    }
  }
  return lib.sendJson(res, 200, { ok: true, checked: open.length, sent, failed: failed.length });
}

const SPAM_DROP = 3; // >= 3 punkty: bot dostaje ok:true, nic nie wysylamy
const SPAM_FLAG = 2; // 2 punkty: wysylamy, temat z dopiskiem [?spam]
const TOKEN_MIN_AGE_MS = 4000;
const TOKEN_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const PL_LETTERS = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;
// Bez "i" i "to": zderzaja sie z angielskim "I" / "to" (spam 03.09 przeszedl na tym).
const PL_WORDS = /(^|[^a-ząćęłńóśźż])(nie|na|do|jest|się|sie|z|w|o|dla|oraz|czy|jak|mam|chcę|chce|potrzebuję|potrzebuje|firma|firmy|firmę|firme|strona|strony|stronę|strone|proszę|prosze|dzień|dzien|dobry|witam|pozdrawiam)([^a-ząćęłńóśźż]|$)/i;
const EN_WORDS = /(^|[^a-z])(the|and|but|with|it|got|my|you|your|is|are|of|this|that|have|was|all|over)([^a-z]|$)/i;

function tokenSecret() {
  return process.env.ZLECENIE_TOKEN_SECRET || process.env.CRON_SECRET || "";
}
function makeToken() {
  const secret = tokenSecret();
  if (!secret) return "";
  const ts = String(Date.now());
  const sig = crypto.createHmac("sha256", secret).update(ts).digest("hex").slice(0, 32);
  return `${ts}.${sig}`;
}
// Zwraca: "ok" | "missing" | "invalid" | "young" | "old" | "off" (brak sekretu, warstwa wylaczona)
function checkToken(token) {
  const secret = tokenSecret();
  if (!secret) return "off";
  const t = String(token || "");
  if (!t) return "missing";
  const [ts, sig] = t.split(".");
  if (!ts || !sig || !/^\d{10,16}$/.test(ts)) return "invalid";
  const expect = crypto.createHmac("sha256", secret).update(ts).digest("hex").slice(0, 32);
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return "invalid";
  const age = Date.now() - Number(ts);
  if (age < TOKEN_MIN_AGE_MS) return "young";
  if (age > TOKEN_MAX_AGE_MS) return "old";
  return "ok";
}

// Punktacja: 0 = czlowiek z Polski, >= SPAM_DROP = bot. Zwraca { score, reasons }.
function spamScore({ name, email, phone, category, description, budget, timeline, tokenState, lang }) {
  let score = 0;
  const reasons = [];
  const en = lang === "en"; // formularz /en/contact: pomijamy kary jezykowe (angielski opis, telefon spoza PL)
  const digits = String(phone || "").replace(/\D/g, "");
  const p = String(phone || "").trim();
  if (digits) {
    const isPl = digits.length === 9 || (digits.length === 11 && digits.startsWith("48")) || /^0048\d{9}$/.test(digits);
    if (!isPl) { if (!en) { score += 2; reasons.push("telefon-nie-pl"); } }
    else if (p.startsWith("+") && !p.startsWith("+48")) { if (!en) { score += 2; reasons.push("kierunkowy-nie-48"); } }
  }
  const local = String(email || "").split("@")[0] || "";
  if (/\d{5,}$/.test(local)) { score += 1; reasons.push("mail-ogon-cyfr"); }
  const d = String(description || "");
  const words = d.trim().split(/\s+/).filter(Boolean).length;
  if (!en && words >= 3 && !PL_LETTERS.test(d) && !PL_WORDS.test(d) && EN_WORDS.test(d)) { score += 2; reasons.push("opis-angielski"); }
  if (!en && !PL_LETTERS.test(String(name || "")) && !PL_WORDS.test(d) && !PL_LETTERS.test(d) && words < 3) { score += 1; reasons.push("opis-pusty-bez-pl"); }
  if (en && words < 3) { score += 1; reasons.push("opis-pusty-en"); }
  if (category === "os" && budget === "<1k" && timeline === "asap") { score += 1; reasons.push("pierwsze-opcje"); }
  if (tokenState === "missing") { score += 1; reasons.push("token-brak"); }
  else if (tokenState === "invalid" || tokenState === "young") { score += 2; reasons.push("token-" + tokenState); }
  return { score, reasons };
}

async function turnstileOk(req, body) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true; // warstwa wylaczona, dopoki nie ma klucza w Vercel
  const response = String(body.turnstileToken || "");
  if (!response) return false;
  try {
    const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret, response, remoteip: ip }).toString(),
    });
    const j = await r.json().catch(() => ({}));
    return Boolean(j && j.success);
  } catch {
    return false;
  }
}

const ALLOWED_HOSTS = ["ai-team.pl", "www.ai-team.pl"];
function originAllowed(req) {
  const src = req.headers.origin || req.headers.referer || "";
  if (!src) return false;
  try {
    const h = new URL(src).hostname;
    return ALLOWED_HOSTS.includes(h) || h.endsWith(".vercel.app") || h === "localhost";
  } catch {
    return false;
  }
}

const CATEGORY_LABELS = {
  os: "System OS / dedykowana aplikacja", crm: "Mini-System / CRM",
  strona: "Strona z AI", opieka: "Opieka po wdrożeniu", audyt: "Audyt AI firmy",
  sprint: "Sprint Automatyzacji", retainer: "Zewnętrzny Dział AI", inne: "Inne / nie wiem",
  konsultacja: "Konsultacja AI", kontakt: "Wiadomość z /kontakt", automatyzacja: "Automatyzacja procesu", narzedzie: "Narzędzie / Aplikacja", wdrozenie: "Wdrożenie AI",
};
const BUDGET_LABELS = { "<1k": "Do 1 000 zł", "1-3k": "1 000-3 000 zł", "3-10k": "3 000-10 000 zł", "10-25k": "10 000-25 000 zł", ">25k": "Powyżej 25 000 zł", "nie-wiem": "Czeka na wycenę" };
const TIMELINE_LABELS = { asap: "ASAP (w tym tygodniu)", "2tyg": "W ciągu 2 tygodni", miesiac: "W ciągu miesiąca", rozglada: "Rozgląda się / planuje" };

function esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

module.exports = async function handler(req, res) {
  lib.setCors(res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method === "GET" && req.query && req.query.przypomnienia) {
    try {
      return await runReminders(req, res);
    } catch (e) {
      console.error("notify-zlecenie: przypomnienia blad", e.message || e);
      return lib.sendJson(res, 500, { ok: false, error: "Błąd przypomnień." });
    }
  }
  if (req.method === "GET") {
    // Token czasu dla formularza. Bez sekretu zwracamy pusty token (warstwa wylaczona).
    res.setHeader("Cache-Control", "no-store");
    return lib.sendJson(res, 200, { ok: true, token: makeToken() });
  }
  if (req.method !== "POST") return lib.sendJson(res, 405, { ok: false, error: "Method not allowed" });

  try {
    const body = lib.parseBody(req);

    // Honeypot: bot wypelnil ukryte pole -> udajemy sukces.
    if (body.company) return lib.sendJson(res, 200, { ok: true, lead: false });
    if (!originAllowed(req)) return lib.sendJson(res, 403, { ok: false, error: "Nieprawidłowe źródło żądania." });
    if (!(await turnstileOk(req, body))) return lib.sendJson(res, 403, { ok: false, error: "Nie przeszło sprawdzenie antyspamowe. Odśwież stronę i spróbuj ponownie." });

    const name = String(body.name || "").trim().slice(0, 120);
    const email = lib.cleanEmail(body.email);
    const phone = String(body.phone || "").trim().slice(0, 40);
    const category = String(body.category || body.type || "").trim().slice(0, 60);
    const description = String(body.description || body.brief || "").trim().slice(0, 4000);
    const budget = String(body.budget || "").trim().slice(0, 40);
    const timeline = String(body.timeline || "").trim().slice(0, 40);
    const source = String(body.source || "zlecenie").replace(/[^a-z0-9-]/gi, "").slice(0, 30) || "zlecenie";
    const lang = String(body.lang || "pl").trim().toLowerCase().slice(0, 5);

    if (!name || !email || !description) {
      return lib.sendJson(res, 400, { ok: false, error: "Brakuje pól: imię, email i opis projektu." });
    }

    const tokenState = checkToken(body.token);
    const spam = spamScore({ name, email, phone, category, description, budget, timeline, tokenState, lang });
    if (spam.score >= SPAM_DROP) {
      // Cicha blokada: bot widzi sukces, my nie dostajemy maila. W logu tylko powody i domena (bez PII).
      console.log("notify-zlecenie: spam-drop", JSON.stringify({ score: spam.score, reasons: spam.reasons, source, domain: email.split("@")[1] || "" }));
      return lib.sendJson(res, 200, { ok: true, lead: false });
    }

    const catLabel = CATEGORY_LABELS[category] || category || "Nie określono";
    const budgetLabel = BUDGET_LABELS[budget] || budget || "—";
    const timelineLabel = TIMELINE_LABELS[timeline] || timeline || "—";
    const flag = spam.score >= SPAM_FLAG ? "[?spam] " : "";
    const subject = flag + (lang === "en" ? "[EN] " : "") + (source === "kontakt" ? `Nowa wiadomość z /kontakt: ${name}` : `Nowe zlecenie: ${name} (${catLabel})`);

    const delivered = [];
    const errors = [];

    // --- Krok 0: zapis w bazie PRZED powiadomieniami (lead nie ginie, gdy padnie mail i Telegram) ---
    const nowMs = deps.now();
    const nowIso = new Date(nowMs).toISOString();
    const id = `kontakt_${nowMs}_${crypto.randomBytes(3).toString("hex")}`;
    const doc = {
      id, case_type: "kontakt", source, status: "new", lang,
      name, email, phone, category,
      title: source === "kontakt" ? "Wiadomość z /kontakt" : `Zlecenie: ${catLabel}`,
      context: description, budget, timeline,
      spam_score: spam.score, consent: true,
      created_at: nowIso, updated_at: nowIso, reminder_at: "",
    };
    let fsToken = null;
    let saved = false;
    try {
      fsToken = await deps.firestoreToken();
      await deps.setDoc(`zlecenia/${id}`, doc, fsToken);
      saved = true;
    } catch (e) {
      errors.push("zapis:" + (e.message || "err"));
      console.error("notify-zlecenie: zapis w bazie nieudany", e.message || e);
    }

    // --- Kanal 1: Telegram (jesli skonfigurowany) ---
    try {
      const msg = `🔔 ${source === "kontakt" ? "NOWA WIADOMOŚĆ /kontakt" : "NOWE ZLECENIE"}${saved ? "" : "\n⚠️ NIE ZAPISANO W BAZIE, odpisz prosto z tej wiadomości"}\n\n👤 ${name}\n📧 ${email}\n📞 ${phone || "nie podano"}\n📂 ${catLabel}\n💰 ${budgetLabel}\n⏱ ${timelineLabel}\n\n📝 ${description.slice(0, 600)}`;
      const r = await deps.telegram(msg);
      if (r === "sent") delivered.push("telegram");
    } catch (e) {
      errors.push("telegram:" + (e.message || "err"));
    }

    // --- Kanal 2: email SES (reuzywa produkcyjnego SES z newsletter-send) ---
    const notifyTo = process.env.ZLECENIE_NOTIFY_TO || process.env.SES_REPLY_TO || process.env.SES_FROM;
    if (process.env.SES_FROM && notifyTo) {
      try {
        const text = `Nowe zgłoszenie z /${source}\n\nImie: ${name}\nEmail: ${email}\nTelefon: ${phone || "nie podano"}\nKategoria: ${catLabel}\nBudzet: ${budgetLabel}\nTermin: ${timelineLabel}\n\nOpis:\n${description}`;
        const html = `<h2 style="font-family:Arial">Nowe zgłoszenie z /${esc(source)}</h2>
<table style="font-family:Arial;font-size:14px;border-collapse:collapse">
<tr><td style="padding:4px 10px;color:#777">Imię</td><td style="padding:4px 10px"><b>${esc(name)}</b></td></tr>
<tr><td style="padding:4px 10px;color:#777">Email</td><td style="padding:4px 10px"><a href="mailto:${esc(email)}">${esc(email)}</a></td></tr>
<tr><td style="padding:4px 10px;color:#777">Telefon</td><td style="padding:4px 10px">${esc(phone || "nie podano")}</td></tr>
<tr><td style="padding:4px 10px;color:#777">Kategoria</td><td style="padding:4px 10px">${esc(catLabel)}</td></tr>
<tr><td style="padding:4px 10px;color:#777">Budżet</td><td style="padding:4px 10px">${esc(budgetLabel)}</td></tr>
<tr><td style="padding:4px 10px;color:#777">Termin</td><td style="padding:4px 10px">${esc(timelineLabel)}</td></tr>
</table>
<p style="font-family:Arial;font-size:14px"><b>Opis:</b><br>${esc(description).replace(/\n/g, "<br>")}</p>`;
        await deps.email({ from: process.env.SES_FROM, replyTo: email, to: notifyTo, subject: (saved ? "" : "[NIE ZAPISANE] ") + subject, text, html, tags: { product: "zlecenie", lead: "1" } });
        delivered.push("email");
      } catch (e) {
        errors.push("email:" + (e.message || "err"));
      }
    }

    // --- Potwierdzenie dla klienta (tylko gdy zgloszenie nie wyglada na spam) ---
    let confirmation = "skipped";
    if (spam.score < SPAM_FLAG && process.env.SES_FROM) {
      try {
        const c = confirmationEmail({ name, lang });
        const replyTo = process.env.SES_REPLY_TO || process.env.SES_FROM;
        await deps.email({ from: process.env.SES_FROM, replyTo, to: email, subject: c.subject, text: c.text, html: c.html, tags: { product: "kontakt-potwierdzenie" } });
        confirmation = "sent";
      } catch (e) {
        confirmation = "failed";
        errors.push("potwierdzenie:" + (e.message || "err"));
      }
    }

    // --- Statusy w zapisie (panel pokazuje, co doszlo) ---
    if (saved) {
      try {
        await deps.setDoc(
          `zlecenia/${id}`,
          {
            owner_notification: { status: delivered.length ? "sent" : "failed", via: delivered },
            client_confirmation: { status: confirmation },
            updated_at: new Date(deps.now()).toISOString(),
          },
          fsToken,
          ["owner_notification", "client_confirmation", "updated_at"]
        );
      } catch (e) {
        console.error("notify-zlecenie: zapis statusow nieudany", e.message || e);
      }
    }
    if (errors.length) console.warn("notify-zlecenie: bledy", errors);

    if (delivered.length || saved) {
      return lib.sendJson(res, 200, { ok: true, via: delivered, saved });
    }
    console.error("notify-zlecenie: brak kanalu dostarczenia", errors);
    return lib.sendJson(res, 500, { ok: false, error: "Nie udało się wysłać briefu. Zadzwoń 730 600 383 albo napisz na WhatsApp." });
  } catch (error) {
    console.error("notify-zlecenie error:", error && (error.message || error));
    return lib.sendJson(res, 500, { ok: false, error: "Błąd serwera. Zadzwoń 730 600 383 albo WhatsApp." });
  }
};

Object.assign(module.exports, { spamScore, checkToken, makeToken, confirmationEmail, warsawHour, deps, SPAM_DROP, SPAM_FLAG, REMIND_AFTER_MS });
