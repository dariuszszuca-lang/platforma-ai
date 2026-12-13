// Krok 5 mapy połączeń: AI Radar (numer i maile powitalne) przechodzi kontrolę marki S24 przed nadzorem i wysyłką.
// Atrapa STS i atrapa funkcji kontroli; bez sieci, bez AWS, bez Firestore. Nie wczytuje newsletter-send.js
// jako modułu (tylko jako tekst), bo ten plik przy wczytaniu czyta zmienne środowiska Vercel.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const m = require('../api/_marka');

const root = path.join(__dirname, '..');
const ADRES = 'https://atrapa123.lambda-url.eu-central-1.on.aws/';
const KLUCZ = { accessKeyId: 'ATRAPA', secretAccessKey: 'atrapa' };

const ZGODNE = { wynik: 'ZGODNE', fragmenty: [], forma_z_karty: [], powod: 'brak sprzeczności', wersja_karty: 3, skrot_karty: 'k' };
const STOP_LICZBA = { wynik: 'STOP', fragmenty: [{ regula: 'LICZBA', tekst: 'mamy 45 lat', powod: 'liczba bez dowodu' }], powod: 'LICZBA', wersja_karty: 3, skrot_karty: 'k' };
const POPRAW_SLOWO = { wynik: 'POPRAW', fragmenty: [{ regula: 'SLOWO', tekst: 'kolejny prompt', powod: 'zakazane słowo: prompt', forma_z_karty: 'zwykłe słowo' }], powod: 'SLOWO', wersja_karty: 3, skrot_karty: 'k' };

// Atrapa sieci: STS zwraca chwilowe poświadczenia, adres funkcji zwraca odpowiedź z listy.
function atrapaSieci(odpowiedzFunkcji) {
  const zapytania = [];
  const wyslij = async ({ host, sciezka, naglowki, cialo }) => {
    zapytania.push({ host, sciezka, naglowki, cialo });
    if (host === 'sts.eu-central-1.amazonaws.com') {
      return { status: 200, tekst: '<AssumeRoleResponse><AssumeRoleResult><Credentials><AccessKeyId>ASIAATRAPA</AccessKeyId>'
        + '<SecretAccessKey>chwilowy</SecretAccessKey><SessionToken>token-sesji</SessionToken>'
        + `<Expiration>${new Date(Date.now() + 900000).toISOString()}</Expiration></Credentials></AssumeRoleResult></AssumeRoleResponse>` };
    }
    const o = typeof odpowiedzFunkcji === 'function' ? odpowiedzFunkcji(JSON.parse(cialo)) : odpowiedzFunkcji;
    return { status: o.status || 200, tekst: typeof o.tekst === 'string' ? o.tekst : JSON.stringify(o) };
  };
  return { wyslij, zapytania };
}

const numer = { id: 'ai-radar-016', subject: 'AI Radar 016', preheader: 'Nagłówek', html: '<p>Treść &amp; więcej</p>', text: '' };

test('tekst numeru: temat, nagłówek i tekst z HTML bez znaczników', () => {
  assert.equal(m.tekstNumeru(numer), 'AI Radar 016\nNagłówek\nTreść & więcej');
  assert.equal(m.tekstNumeru({ ...numer, text: 'Sam tekst' }), 'AI Radar 016\nNagłówek\nSam tekst');
  assert.equal(m.tekstZHtml('<style>p{color:#fff}</style><p>A</p><p>B&nbsp;C</p>'), 'A\nB C');
});

test('przełącznik: tylko KONTROLA_MARKI_NEWSLETTER=tak włącza kontrolę', () => {
  assert.equal(m.wlaczona({}), false);
  assert.equal(m.wlaczona({ KONTROLA_MARKI_NEWSLETTER: 'nie' }), false);
  assert.equal(m.wlaczona({ KONTROLA_MARKI_NEWSLETTER: 'TAK' }), true);
});

test('wywołanie: najpierw przejęcie roli k-newsletter, potem podpisany POST na adres funkcji tokenem sesji', async () => {
  const s = atrapaSieci(ZGODNE);
  const wywolaj = m.wywolanieKontroli({ adres: ADRES, poswiadczenia: KLUCZ, wyslij: s.wyslij, pamiec: {} });
  const odp = await wywolaj({ marka: 'AI-Team', rodzaj: 'newsletter', tekst: 'x' });
  assert.equal(odp.wynik, 'ZGODNE');
  assert.equal(s.zapytania.length, 2);
  const [sts, fn] = s.zapytania;
  assert.equal(sts.host, 'sts.eu-central-1.amazonaws.com');
  assert.match(sts.cialo, /Action=AssumeRole/);
  assert.match(sts.cialo, new RegExp('RoleArn=' + encodeURIComponent(m.ROLA).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(sts.naglowki.authorization, /Credential=ATRAPA\/\d{8}\/eu-central-1\/sts\/aws4_request/);
  assert.equal(fn.host, 'atrapa123.lambda-url.eu-central-1.on.aws');
  assert.equal(fn.sciezka, '/');
  assert.match(fn.naglowki.authorization, /^AWS4-HMAC-SHA256 Credential=ASIAATRAPA\/\d{8}\/eu-central-1\/lambda\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
  assert.equal(fn.naglowki['x-amz-security-token'], 'token-sesji');
});

test('wywołanie: poświadczenia roli w pamięci, drugie sprawdzenie bez ponownego STS', async () => {
  const s = atrapaSieci(ZGODNE);
  const wywolaj = m.wywolanieKontroli({ adres: ADRES, poswiadczenia: KLUCZ, wyslij: s.wyslij, pamiec: {} });
  await wywolaj({}); await wywolaj({});
  assert.equal(s.zapytania.filter((z) => z.host.startsWith('sts.')).length, 1);
});

test('wywołanie: adres spoza eu-central-1 albo nie https = błąd, nie zapytanie', async () => {
  const s = atrapaSieci(ZGODNE);
  for (const zly of ['https://x.lambda-url.us-east-1.on.aws/', 'http://x.lambda-url.eu-central-1.on.aws/', 'https://evil.example/']) {
    const wywolaj = m.wywolanieKontroli({ adres: zly, poswiadczenia: KLUCZ, wyslij: s.wyslij, pamiec: {} });
    await assert.rejects(wywolaj({}));
  }
  assert.equal(s.zapytania.length, 0);
});

test('sprawdz: STS odmawia, funkcja 403, zły JSON, nieznany wynik = STOP', async () => {
  const odmowa = async () => ({ status: 403, tekst: '<Error/>' });
  const w1 = m.wywolanieKontroli({ adres: ADRES, poswiadczenia: KLUCZ, wyslij: odmowa, pamiec: {} });
  assert.equal((await m.sprawdz({ rodzaj: 'newsletter', tekst: 't', wywolaj: w1, wlaczona: true })).wynik, 'STOP');
  for (const odp of [{ status: 403, tekst: 'Forbidden' }, { tekst: 'nie json' }, { wynik: 'MOZE' }]) {
    const s = atrapaSieci(odp);
    const w = m.wywolanieKontroli({ adres: ADRES, poswiadczenia: KLUCZ, wyslij: s.wyslij, pamiec: {} });
    const r = await m.sprawdz({ rodzaj: 'newsletter', tekst: 't', wywolaj: w, wlaczona: true });
    assert.equal(r.wynik, 'STOP');
    assert.equal(m.wolno(r), false);
  }
});

test('sprawdz: do funkcji idzie treść szablonu z rodzajem, bez adresów odbiorców, nigdy jako próba', async () => {
  const s = atrapaSieci(ZGODNE);
  const w = m.wywolanieKontroli({ adres: ADRES, poswiadczenia: KLUCZ, wyslij: s.wyslij, pamiec: {} });
  await m.bramkaMarkiNumeru({ issue: numer, wywolaj: w, wlaczona: true });
  const cialo = JSON.parse(s.zapytania[1].cialo);
  assert.equal(cialo.marka, 'AI-Team');
  assert.equal(cialo.rodzaj, 'newsletter');
  assert.equal(cialo.proba, false);
  assert.doesNotMatch(s.zapytania[1].cialo, /@/);
});

test('numer: ZGODNE wolno, STOP i POPRAW nie, powód i reguły do metadanych numeru', async () => {
  const ok = await m.bramkaMarkiNumeru({ issue: numer, wywolaj: async () => ZGODNE, wlaczona: true });
  assert.equal(ok.wolno, true);
  assert.equal(ok.metadane.marka_wynik, 'ZGODNE');

  const stop = await m.bramkaMarkiNumeru({ issue: numer, wywolaj: async () => STOP_LICZBA, wlaczona: true });
  assert.equal(stop.wolno, false);
  assert.equal(stop.metadane.marka_wynik, 'STOP');
  assert.equal(stop.metadane.marka_powod, 'LICZBA');
  assert.deepEqual(stop.metadane.marka_reguly, { LICZBA: 1 });
  assert.equal(stop.metadane.marka_skrot.length, 64);

  const popraw = await m.bramkaMarkiNumeru({ issue: numer, wywolaj: async () => POPRAW_SLOWO, wlaczona: true });
  assert.equal(popraw.wolno, false);
  assert.equal(popraw.metadane.marka_fragmenty[0].forma_z_karty, 'zwykłe słowo');
});

test('numer: wyłączona kontrola nie woła funkcji i zapisuje WYLACZONA', async () => {
  let wolane = 0;
  const r = await m.bramkaMarkiNumeru({ issue: numer, wywolaj: async () => { wolane++; return STOP_LICZBA; }, wlaczona: false });
  assert.equal(wolane, 0);
  assert.equal(r.wolno, true);
  assert.equal(r.metadane.marka_wynik, 'WYLACZONA');
});

const szablony = [
  { step: 1, subject: 'M1', preheader: '', html: '<p>1</p>', text: 'jeden' },
  { step: 2, subject: 'M2', preheader: '', html: '<p>2</p>', text: 'dwa' },
  { step: 3, subject: 'M3', preheader: '', html: '<p>3</p>', text: 'trzy' },
  { step: 4, subject: 'M4', preheader: '', html: '<p>4</p>', text: 'cztery' },
];
const kand = (id, step) => ({ sub: { id }, email: `${id}@przyklad.test`, step });

test('powitania: krok z STOP albo POPRAW odpada, pozostałe kroki idą dalej do nadzoru', async () => {
  const pytane = [];
  const wywolaj = async (zap) => {
    pytane.push(zap.tekst);
    if (zap.tekst.includes('cztery')) return STOP_LICZBA;
    if (zap.tekst.includes('jeden')) return POPRAW_SLOWO;
    return ZGODNE;
  };
  const r = await m.bramkaMarkiPowitan({ kandydaci: [kand('a', 0), kand('b', 1), kand('c', 3), kand('d', 1)], emails: szablony, wywolaj, wlaczona: true });
  assert.deepEqual(r.kandydaci.map((k) => k.sub.id), ['b', 'd']);
  assert.deepEqual(r.wstrzymane.map((w) => [w.krok, w.wynik, w.osob]), [[1, 'POPRAW', 1], [4, 'STOP', 1]]);
  assert.equal(pytane.length, 3); // kroki 1, 2 i 4: krok 3 nikomu dziś nie wychodzi
  assert.deepEqual(Object.keys(r.zapis), ['krok_1', 'krok_2', 'krok_4']);
  assert.doesNotMatch(JSON.stringify(r.zapis) + JSON.stringify(r.wstrzymane), /@/);
});

test('powitania: kontrola niedostępna = żaden krok nie wychodzi', async () => {
  const r = await m.bramkaMarkiPowitan({ kandydaci: [kand('a', 0), kand('b', 2)], emails: szablony,
    wywolaj: async () => { throw new Error('brak sieci'); }, wlaczona: true });
  assert.deepEqual(r.kandydaci, []);
  assert.equal(r.wstrzymane.length, 2);
});

test('powitania: brak kandydatów = zero wywołań', async () => {
  let wolane = 0;
  const r = await m.bramkaMarkiPowitan({ kandydaci: [], emails: szablony, wywolaj: async () => { wolane++; return ZGODNE; }, wlaczona: true });
  assert.equal(wolane, 0);
  assert.deepEqual(r.zapis, {});
});

test('newsletter-send.js: kontrola marki stoi przed nadzorem i wysyłką (numer i powitania)', () => {
  const kod = fs.readFileSync(path.join(root, 'api', 'newsletter-send.js'), 'utf8');
  const powitania = kod.slice(kod.indexOf('async function processWelcomeSequence'), kod.indexOf('async function sendWelcomeTest'));
  assert.ok(powitania.indexOf('marka.bramkaMarkiPowitan') > -1);
  assert.ok(powitania.indexOf('marka.bramkaMarkiPowitan') < powitania.indexOf('nadzor.bramkaPowitan'));
  assert.match(powitania, /kandydaci: kontrolaMarki\.kandydaci/);
  const numerKod = kod.slice(kod.indexOf('async function sendIssue('), kod.indexOf('async function getNewsletterIssue'));
  const live = numerKod.slice(numerKod.indexOf('let zatwierdzeni'));
  assert.ok(live.indexOf('marka.bramkaMarkiNumeru') > -1);
  assert.ok(live.indexOf('marka.bramkaMarkiNumeru') < live.indexOf('nadzor.bramkaNumeru'));
  assert.ok(live.indexOf('if (!kontrolaMarki.wolno)') < live.indexOf('sendSesEmail('));
});

test('klucz: kontrola używa klucza NADZOR_AWS_*, nie klucza SES; brak adresu albo klucza = błąd (STOP)', () => {
  const kod = fs.readFileSync(path.join(root, 'api', 'newsletter-send.js'), 'utf8');
  const fn = kod.slice(kod.indexOf('function wywolajKontroleMarki()'), kod.indexOf('async function zapiszWynikMarki'));
  assert.match(fn, /process\.env\.NADZOR_AWS_ACCESS_KEY_ID/);
  assert.match(fn, /process\.env\.KONTROLA_MARKI_URL/);
  assert.match(fn, /throw new Error\("brak KONTROLA_MARKI_URL w Vercel"\)/);
  assert.doesNotMatch(fn, /getAwsConfig\(\)/);
});

test('moduł marki nie jest osobną funkcją Vercel (limit 12)', () => {
  assert.ok(fs.existsSync(path.join(root, 'api', '_marka.js')));
  const funkcje = fs.readdirSync(path.join(root, 'api')).filter((f) => f.endsWith('.js') && !f.startsWith('_'));
  assert.ok(funkcje.length <= 12, `funkcji: ${funkcje.length}`);
});
