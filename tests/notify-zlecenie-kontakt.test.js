// Formularz kontaktowy: zapis w bazie, potwierdzenie dla klienta, przypomnienie po 20 h (11.12.2026).
// Wszystkie uslugi zewnetrzne podmienione: test nic nie wysyla i nic nie zapisuje.
const test = require('node:test');
const assert = require('node:assert/strict');

const mod = require('../api/notify-zlecenie');
const { deps } = mod;
const original = { ...deps };

function setup({ now = Date.parse('2026-12-11T10:00:00Z'), saveFails = false, telegramFails = false, docs = [] } = {}) {
  const calls = { set: [], telegram: [], email: [], query: [] };
  deps.now = () => now;
  deps.firestoreToken = async () => 'tok';
  deps.setDoc = async (path, data, token, mask) => {
    if (saveFails && !mask) throw new Error('quota');
    calls.set.push({ path, data, mask });
  };
  deps.queryEqual = async (coll, where) => { calls.query.push({ coll, where }); return docs; };
  deps.telegram = async (text) => { if (telegramFails) throw new Error('tg'); calls.telegram.push(text); return 'sent'; };
  deps.email = async (msg) => { calls.email.push(msg); };
  process.env.SES_FROM = 'AI-Team <darek@ai-team.pl>';
  process.env.SES_REPLY_TO = 'darek@ai-team.pl';
  process.env.KONTAKT_PRZYPOMNIENIE_SECRET = 'sekret-testowy';
  delete process.env.ZLECENIE_TOKEN_SECRET;
  delete process.env.CRON_SECRET;
  delete process.env.TURNSTILE_SECRET_KEY;
  return calls;
}

test.afterEach(() => Object.assign(deps, original));

function res() {
  return {
    statusCode: 0, headers: {}, body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    end(b) { if (b) this.body = JSON.parse(b); return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = typeof b === 'string' ? JSON.parse(b) : b; return this; },
  };
}

function post(body) {
  return { method: 'POST', headers: { origin: 'https://ai-team.pl', 'content-type': 'application/json' }, body: JSON.stringify(body), query: {} };
}

const kontakt = { name: 'Anna Nowak', email: 'anna@firma.pl', phone: '600100200', category: 'kontakt', description: 'Dzień dobry, chcę porozmawiać o systemie dla mojej firmy.', source: 'kontakt' };

test('zgłoszenie zapisuje się w bazie przed powiadomieniami, klient dostaje potwierdzenie', async () => {
  const calls = setup();
  const r = res();
  await mod(post(kontakt), r);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.saved, true);
  const first = calls.set[0];
  assert.match(first.path, /^zlecenia\/kontakt_\d+_[0-9a-f]{6}$/);
  assert.equal(first.data.case_type, 'kontakt');
  assert.equal(first.data.status, 'new');
  assert.equal(first.data.email, 'anna@firma.pl');
  assert.equal(calls.telegram.length, 1);
  const toClient = calls.email.find((m) => m.to === 'anna@firma.pl');
  assert.ok(toClient, 'brak potwierdzenia do klienta');
  assert.equal(toClient.subject, 'Mam Twoją wiadomość');
  assert.match(toClient.text, /Cześć Anna,/);
  assert.match(toClient.text, /następnego dnia roboczego/);
  assert.doesNotMatch(toClient.text, /chcę porozmawiać/, 'potwierdzenie nie powtarza treści klienta');
  assert.equal(toClient.replyTo, 'darek@ai-team.pl');
  const status = calls.set.find((c) => c.mask);
  assert.deepEqual(status.data.client_confirmation, { status: 'sent' });
  assert.equal(status.data.owner_notification.status, 'sent');
});

test('awaria zapisu nie gubi leada: Telegram i mail dostają ostrzeżenie', async () => {
  const calls = setup({ saveFails: true });
  const r = res();
  await mod(post(kontakt), r);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.saved, false);
  assert.match(calls.telegram[0], /NIE ZAPISANO W BAZIE/);
  const toOwner = calls.email.find((m) => m.to !== 'anna@firma.pl');
  assert.match(toOwner.subject, /^\[NIE ZAPISANE\]/);
});

test('podejrzenie spamu: bez potwierdzenia do klienta', async () => {
  const calls = setup();
  const r = res();
  await mod(post({ ...kontakt, email: 'bot12345678@x.com', phone: '+1 555 0100', description: 'Hello I got your site and my offer is the best' }), r);
  assert.equal(calls.email.filter((m) => m.to.startsWith('bot')).length, 0);
});

test('zgłoszenie oznaczone [?spam]: Ty dostajesz powiadomienie, klient bez potwierdzenia', async () => {
  const calls = setup();
  const r = res();
  await mod(post({ ...kontakt, phone: '+44 20 7946 0000' }), r);
  assert.equal(r.body.ok, true);
  assert.equal(calls.telegram.length, 1);
  assert.equal(calls.email.filter((m) => m.to === 'anna@firma.pl').length, 0);
  const status = calls.set.find((c) => c.mask);
  assert.deepEqual(status.data.client_confirmation, { status: 'skipped' });
});

test('formularz angielski dostaje potwierdzenie po angielsku', async () => {
  const calls = setup();
  await mod(post({ ...kontakt, lang: 'en', name: 'John Smith', email: 'john@example.com', description: 'Hello, I would like to talk about a system for my company.' }), res());
  const toClient = calls.email.find((m) => m.to === 'john@example.com');
  assert.equal(toClient.subject, 'I have your message');
  assert.match(toClient.text, /Hi John,/);
});

function get(auth) {
  return { method: 'GET', headers: { authorization: auth }, query: { przypomnienia: '1' } };
}

test('przypomnienia wymagają sekretu', async () => {
  setup();
  const r = res();
  await mod(get('Bearer zly'), r);
  assert.equal(r.statusCode, 401);
});

test('przypomnienie tylko dla zgłoszeń starszych niż 20 h i tylko raz', async () => {
  const now = Date.parse('2026-12-11T10:00:00Z'); // 11:00 w Polsce
  const docs = [
    { id: 'kontakt_a', name: 'Stare', email: 'a@x.pl', created_at: new Date(now - 21 * 3600e3).toISOString(), reminder_at: '' },
    { id: 'kontakt_b', name: 'Świeże', email: 'b@x.pl', created_at: new Date(now - 2 * 3600e3).toISOString(), reminder_at: '' },
    { id: 'kontakt_c', name: 'Już przypomniane', email: 'c@x.pl', created_at: new Date(now - 30 * 3600e3).toISOString(), reminder_at: '2026-12-11T08:00:00Z' },
  ];
  const calls = setup({ now, docs });
  const r = res();
  await mod(get('Bearer sekret-testowy'), r);
  assert.deepEqual(calls.query[0].where, { case_type: 'kontakt', status: 'new' });
  assert.equal(r.body.sent, 1);
  assert.equal(calls.telegram.length, 1);
  assert.match(calls.telegram[0], /BEZ ODPOWIEDZI OD 21 H/);
  assert.match(calls.telegram[0], /Odpisane/);
  assert.equal(calls.set[0].path, 'zlecenia/kontakt_a');
  assert.deepEqual(calls.set[0].mask, ['reminder_at']);
});

test('nieudany Telegram nie zapisuje reminder_at, więc przypomnienie wróci', async () => {
  const now = Date.parse('2026-12-11T10:00:00Z');
  const calls = setup({ now, telegramFails: true, docs: [{ id: 'kontakt_a', created_at: new Date(now - 21 * 3600e3).toISOString() }] });
  const r = res();
  await mod(get('Bearer sekret-testowy'), r);
  assert.equal(r.body.sent, 0);
  assert.equal(calls.set.length, 0);
});

test('w nocy przypomnienia czekają do 8:00', async () => {
  const calls = setup({ now: Date.parse('2026-12-11T22:30:00Z') }); // 23:30 w Polsce
  const r = res();
  await mod(get('Bearer sekret-testowy'), r);
  assert.equal(r.body.skipped, 'poza 8-21');
  assert.equal(calls.query.length, 0);
});
