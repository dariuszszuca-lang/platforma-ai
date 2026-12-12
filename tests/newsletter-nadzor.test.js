// K2 12.12.2026: AI Radar (numer i maile powitalne) wychodzi tylko po WOLNO z nadzoru S23.
// Atrapa nadzoru i atrapa bazy; bez sieci, bez AWS, bez Firestore.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const n = require('../api/_nadzor');

const root = path.join(__dirname, '..');

// Atrapa nadzoru: PO_TAK. Bez karty zakłada kartę i odpowiada CZEKA_NA_TAK.
// Karta zatwierdzona pozwala raz, dla dokładnie tego skrótu i tej liczby osób.
function atrapaNadzoru() {
  const karty = new Map();
  const zapytania = [];
  let nr = 0;
  const wywolaj = async (zap) => {
    zapytania.push(zap);
    if (zap.karta_id) {
      const k = karty.get(zap.karta_id);
      if (!k || k.skrot !== zap.skrot_tresci || k.liczba !== zap.liczba_osob) return { decyzja: 'STOP', powod: 'karta nie pasuje', artykul: 'K-04' };
      if (k.stan === 'PRZETERMINOWANA') return { decyzja: 'STOP', powod: 'po terminie', artykul: 'K-28' };
      if (k.stan !== 'ZATWIERDZONA') return { decyzja: 'CZEKA_NA_TAK', karta_id: zap.karta_id, artykul: 'K-20' };
      k.stan = 'WYKONANA';
      return { decyzja: 'WOLNO', skrot_tresci: zap.skrot_tresci, karta_id: zap.karta_id };
    }
    const id = `k${++nr}`;
    karty.set(id, { skrot: zap.skrot_tresci, liczba: zap.liczba_osob, stan: 'CZEKA' });
    return { decyzja: 'CZEKA_NA_TAK', karta_id: id, artykul: 'K-20', skrot_tresci: zap.skrot_tresci };
  };
  return { wywolaj, zapytania, karty, zatwierdz: (id) => { karty.get(id).stan = 'ZATWIERDZONA'; } };
}

function atrapaBazy() {
  let stan = null;
  return { czytajBramke: async () => (stan ? JSON.parse(JSON.stringify(stan)) : null), zapiszBramke: async (d) => { stan = JSON.parse(JSON.stringify(d)); }, stan: () => stan };
}

const sub = (id) => ({ id, email: `${id}@przyklad.test` });
const numer = { id: 'ai-radar-016', subject: 'AI Radar 016', html: '<p>treść</p>', text: 'treść' };

test('skrót treści jak w nadzorze (json.dumps sort_keys, bez escapowania polskich liter)', () => {
  const oczekiwany = createHash('sha256').update('{"a":"ą","b":[1,{"c":null}]}', 'utf8').digest('hex');
  assert.equal(n.skrotTresci({ b: [1, { c: null }], a: 'ą' }), oczekiwany);
});

test('podpis: pełny ARN w ścieżce zakodowany raz, w ścieżce kanonicznej dwa razy', () => {
  const p = n.podpisz({ host: 'lambda.eu-central-1.amazonaws.com', sciezkaSegmenty: ['2015-03-31', 'functions', n.FUNKCJA_NADZORU, 'invocations'],
    cialo: '{}', region: 'eu-central-1', poswiadczenia: { accessKeyId: 'ATRAPA', secretAccessKey: 'atrapa' }, teraz: new Date('2026-12-12T12:00:00Z') });
  assert.match(p.sciezka, /functions\/arn%3Aaws%3Alambda%3Aeu-central-1%3A021655150975%3Afunction%3Aautofirma-autonomia-prod-sprawdz\/invocations$/);
  assert.match(p.sciezkaKanoniczna, /arn%253Aaws%253Alambda/);
  assert.match(p.naglowki.authorization, /^AWS4-HMAC-SHA256 Credential=ATRAPA\/20261212\/eu-central-1\/lambda\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
});

test('zapytaj: błąd, nieznana odpowiedź i inna treść w WOLNO dają STOP K-04', async () => {
  const tresc = { a: 1 };
  const blad = await n.zapytaj({ sprawa: n.NUMER, tresc, liczbaOsob: 1, wywolaj: async () => { throw new Error('siec'); } });
  assert.equal(blad.decyzja, 'STOP'); assert.equal(blad.artykul, 'K-04');
  const dziwna = await n.zapytaj({ sprawa: n.NUMER, tresc, liczbaOsob: 1, wywolaj: async () => ({ decyzja: 'MOZE' }) });
  assert.equal(dziwna.decyzja, 'STOP');
  const inna = await n.zapytaj({ sprawa: n.NUMER, tresc, liczbaOsob: 1, wywolaj: async () => ({ decyzja: 'WOLNO', skrot_tresci: 'x' }) });
  assert.equal(inna.decyzja, 'STOP');
});

test('zapytaj: do nadzoru idzie tylko skrót i liczba osób, bez adresów', async () => {
  const a = atrapaNadzoru();
  await n.zapytaj({ sprawa: n.POWITANIA, tresc: { odbiorcy: ['ola@przyklad.test#0'] }, liczbaOsob: 1, wywolaj: a.wywolaj });
  assert.doesNotMatch(JSON.stringify(a.zapytania[0]), /@/);
  assert.equal(a.zapytania[0].system, 'aiteam-newsletter-ai-radar');
  assert.equal(a.zapytania[0].rodzaj_sprawy, 'sekwencja-powitalna');
  assert.equal(a.zapytania[0].rodzaj_skutku, 'WYSYLKA_EMAIL');
});

test('numer: bez zatwierdzenia nic nie wychodzi, lista zamrożona do karty', async () => {
  const a = atrapaNadzoru(), b = atrapaBazy();
  const r1 = await n.bramkaNumeru({ issue: numer, subscribers: [sub('a'), sub('b')], wyslaniIds: new Set(), ...b, wywolaj: a.wywolaj });
  assert.equal(r1.wolno, false);
  assert.equal(r1.wynik.decyzja, 'CZEKA_NA_TAK');
  assert.deepEqual(b.stan().tresc.odbiorcy, ['a', 'b']);
  assert.equal(a.zapytania[0].rodzaj_sprawy, 'wydanie-newslettera');

  // Przed zatwierdzeniem kolejny przebieg dalej czeka, nowa osoba nie zmienia karty.
  const r2 = await n.bramkaNumeru({ issue: numer, subscribers: [sub('a'), sub('b'), sub('c')], wyslaniIds: new Set(), ...b, wywolaj: a.wywolaj });
  assert.equal(r2.wolno, false);
  assert.equal(a.karty.size, 1);

  // Po zatwierdzeniu: wolno tylko do zamrożonej listy, bez osoby „c”.
  a.zatwierdz('k1');
  const r3 = await n.bramkaNumeru({ issue: numer, subscribers: [sub('a'), sub('b'), sub('c')], wyslaniIds: new Set(), ...b, wywolaj: a.wywolaj });
  assert.equal(r3.wolno, true);
  assert.deepEqual([...r3.dozwoloneIds].sort(), ['a', 'b']);

  // Kolejna partia tego samego numeru nie pyta ponownie (karta została wykonana raz).
  const przed = a.zapytania.length;
  const r4 = await n.bramkaNumeru({ issue: numer, subscribers: [sub('a'), sub('b')], wyslaniIds: new Set(['a']), ...b, wywolaj: a.wywolaj });
  assert.equal(r4.wolno, true);
  assert.equal(a.zapytania.length, przed);
});

test('numer: zmiana treści albo ponowna wysyłka wymaga nowej karty', async () => {
  const a = atrapaNadzoru(), b = atrapaBazy();
  await n.bramkaNumeru({ issue: numer, subscribers: [sub('a')], wyslaniIds: new Set(), ...b, wywolaj: a.wywolaj });
  a.zatwierdz('k1');
  assert.equal((await n.bramkaNumeru({ issue: numer, subscribers: [sub('a')], wyslaniIds: new Set(), ...b, wywolaj: a.wywolaj })).wolno, true);

  const zmieniony = { ...numer, html: '<p>inna treść</p>' };
  const r = await n.bramkaNumeru({ issue: zmieniony, subscribers: [sub('a')], wyslaniIds: new Set(), ...b, wywolaj: a.wywolaj });
  assert.equal(r.wolno, false);
  assert.equal(a.karty.size, 2);

  const b2 = atrapaBazy(), a2 = atrapaNadzoru();
  await n.bramkaNumeru({ issue: numer, subscribers: [sub('a')], wyslaniIds: new Set(), ...b2, wywolaj: a2.wywolaj });
  a2.zatwierdz('k1');
  await n.bramkaNumeru({ issue: numer, subscribers: [sub('a')], wyslaniIds: new Set(), ...b2, wywolaj: a2.wywolaj });
  const ponownie = await n.bramkaNumeru({ issue: numer, subscribers: [sub('a')], wyslaniIds: new Set(), ...b2, wywolaj: a2.wywolaj, ponowna: true });
  assert.equal(ponownie.wolno, false);
});

test('numer: nadzór niedostępny = nic nie wychodzi', async () => {
  const b = atrapaBazy();
  const r = await n.bramkaNumeru({ issue: numer, subscribers: [sub('a')], wyslaniIds: new Set(), ...b, wywolaj: async () => { throw new Error('brak sieci'); } });
  assert.equal(r.wolno, false);
  assert.equal(r.wynik.decyzja, 'STOP');
});

const szablony = [{ subject: 'M1', html: '<p>1</p>', text: '1' }, { subject: 'M2', html: '<p>2</p>', text: '2' }];
const kand = (id, step) => ({ sub: { id }, email: `${id}@przyklad.test`, step });

test('powitania: partia czeka na kartę, w tym czasie żadna nowa partia i żadna wysyłka', async () => {
  const a = atrapaNadzoru(), b = atrapaBazy();
  const r1 = await n.bramkaPowitan({ kandydaci: [kand('a', 0), kand('b', 1)], emails: szablony, ...b, wywolaj: a.wywolaj });
  assert.deepEqual(r1.doWyslania, []);
  assert.equal(r1.wynik.decyzja, 'CZEKA_NA_TAK');
  assert.deepEqual(b.stan().tresc.odbiorcy, ['a#0', 'b#1']);

  const r2 = await n.bramkaPowitan({ kandydaci: [kand('a', 0), kand('b', 1), kand('c', 0)], emails: szablony, ...b, wywolaj: a.wywolaj });
  assert.deepEqual(r2.doWyslania, []);
  assert.equal(a.karty.size, 1);
});

test('powitania: po zatwierdzeniu wychodzą tylko zamrożone pary, potem nowa partia dostaje nową kartę', async () => {
  const a = atrapaNadzoru(), b = atrapaBazy();
  await n.bramkaPowitan({ kandydaci: [kand('a', 0), kand('b', 1)], emails: szablony, ...b, wywolaj: a.wywolaj });
  a.zatwierdz('k1');
  // „b” dostał już krok 1 inną drogą: nie jest już kandydatem na b#1, więc nie wychodzi.
  const r = await n.bramkaPowitan({ kandydaci: [kand('a', 0), kand('c', 0)], emails: szablony, ...b, wywolaj: a.wywolaj });
  assert.deepEqual(r.doWyslania.map((k) => `${k.sub.id}#${k.step}`), ['a#0']);
  assert.equal(b.stan().stan, 'WYKONANA');

  const nast = await n.bramkaPowitan({ kandydaci: [kand('c', 0)], emails: szablony, ...b, wywolaj: a.wywolaj });
  assert.deepEqual(nast.doWyslania, []);
  assert.equal(a.karty.size, 2);
});

test('powitania: karta po terminie nie jest zgodą, nowa partia pyta od nowa', async () => {
  const a = atrapaNadzoru(), b = atrapaBazy();
  await n.bramkaPowitan({ kandydaci: [kand('a', 0)], emails: szablony, ...b, wywolaj: a.wywolaj });
  a.karty.get('k1').stan = 'PRZETERMINOWANA';
  const r = await n.bramkaPowitan({ kandydaci: [kand('a', 0)], emails: szablony, ...b, wywolaj: a.wywolaj });
  assert.deepEqual(r.doWyslania, []);
  assert.equal(a.karty.size, 2);
  assert.equal(b.stan().stan, 'CZEKA_NA_TAK');
});

test('newsletter-send.js: każda wysyłka do listy idzie przez bramkę nadzoru', () => {
  const kod = fs.readFileSync(path.join(root, 'api', 'newsletter-send.js'), 'utf8');
  assert.equal((kod.match(/sendSesEmail\(rendered, aws\)/g) || []).length, 3); // powitania, test powitania, numer
  const powitania = kod.slice(kod.indexOf('async function processWelcomeSequence'), kod.indexOf('async function sendWelcomeTest'));
  assert.ok(powitania.indexOf('nadzor.bramkaPowitan') < powitania.indexOf('sendSesEmail('));
  assert.match(powitania, /for \(const \{ sub, email, step \} of brama\.doWyslania\)/);
  const numerKod = kod.slice(kod.indexOf('async function sendIssue('), kod.indexOf('async function getNewsletterIssue'));
  assert.ok(numerKod.indexOf('nadzor.bramkaNumeru') < numerKod.indexOf('sendSesEmail('));
  assert.match(numerKod, /candidates = candidates\.filter\(\(subscriber\) => zatwierdzeni\.has\(subscriber\.id\)\)/);
});

test('moduł nadzoru nie jest osobną funkcją Vercel (limit 12)', () => {
  assert.ok(fs.existsSync(path.join(root, 'api', '_nadzor.js')));
});

test('osobny klucz nadzoru: bez NADZOR_AWS_* zapytanie kończy się STOP, nie wysyłką', async () => {
  const kod = fs.readFileSync(path.join(root, 'api', 'newsletter-send.js'), 'utf8');
  const fn = kod.slice(kod.indexOf('function wywolajNadzor()'), kod.indexOf('function getAwsConfig()'));
  assert.match(fn, /process\.env\.NADZOR_AWS_ACCESS_KEY_ID/);
  assert.match(fn, /throw new Error\("brak klucza NADZOR_AWS_\* w Vercel"\)/);
  assert.doesNotMatch(fn, /getAwsConfig\(\)/); // nie używa klucza SES
  const bezKlucza = async () => { throw new Error('brak klucza NADZOR_AWS_* w Vercel'); };
  const r = await n.bramkaNumeru({ issue: numer, subscribers: [sub('a')], wyslaniIds: new Set(), ...atrapaBazy(), wywolaj: bezKlucza });
  assert.equal(r.wolno, false);
  assert.equal(r.wynik.decyzja, 'STOP');
});
