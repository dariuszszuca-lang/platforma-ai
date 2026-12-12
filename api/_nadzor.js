// Nadzór S23 (autofirma-autonomia-prod-sprawdz) przed wysyłką AI Radar.
// Podkreślnik w nazwie: Vercel nie robi z tego pliku osobnej funkcji (limit 12 funkcji Hobby).
//
// Zasada: bez odpowiedzi WOLNO nic nie wychodzi (błąd, brak sieci, brak uprawnień = STOP).
// Karta nadzoru działa raz, dla dokładnie tej treści i tej liczby osób, więc lista odbiorców
// jest zamrażana w Firestore (kolekcja newsletter_nadzor) do czasu zatwierdzenia karty
// w portalu Monitor. Do nadzoru idzie wyłącznie skrót treści i liczba osób, nigdy adresy.

const { createHash, createHmac, randomUUID } = require("crypto");
const https = require("https");

const SYSTEM = "aiteam-newsletter-ai-radar";
const NUMER = { rodzajSprawy: "wydanie-newslettera", rodzajSkutku: "NEWSLETTER" };
const POWITANIA = { rodzajSprawy: "sekwencja-powitalna", rodzajSkutku: "WYSYLKA_EMAIL" };
const FUNKCJA_NADZORU = "arn:aws:lambda:eu-central-1:021655150975:function:autofirma-autonomia-prod-sprawdz";
const WOLNO = "WOLNO", CZEKA_NA_TAK = "CZEKA_NA_TAK", STOP = "STOP";

// Ten sam zapis co json.dumps(..., ensure_ascii=False, sort_keys=True, separators=(",", ":")) w nadzorze.
function kanoniczny(x) {
  if (x === null || typeof x !== "object") return JSON.stringify(x);
  if (Array.isArray(x)) return "[" + x.map(kanoniczny).join(",") + "]";
  return "{" + Object.keys(x).sort().map((k) => JSON.stringify(k) + ":" + kanoniczny(x[k])).join(",") + "}";
}

function sha256(tekst) {
  return createHash("sha256").update(Buffer.from(String(tekst), "utf8")).digest("hex");
}

function skrotTresci(tresc) {
  return sha256(kanoniczny(tresc));
}

// ===== Wywołanie funkcji nadzoru (Lambda Invoke, podpis SigV4) =====

function kodujSegment(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

function hmac(klucz, tekst) {
  return createHmac("sha256", klucz).update(tekst, "utf8").digest();
}

function podpisz({ host, sciezkaSegmenty, cialo, region, poswiadczenia, teraz = new Date() }) {
  const amzDate = teraz.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dzien = amzDate.slice(0, 8);
  // Ścieżka zapytania: segmenty zakodowane raz. Ścieżka kanoniczna: dwa razy (wszystkie usługi poza S3).
  const sciezka = "/" + sciezkaSegmenty.map(kodujSegment).join("/");
  const sciezkaKanoniczna = "/" + sciezkaSegmenty.map((s) => kodujSegment(kodujSegment(s))).join("/");
  const skrotCiala = sha256(cialo);
  const naglowki = { "content-type": "application/json", host, "x-amz-content-sha256": skrotCiala, "x-amz-date": amzDate };
  if (poswiadczenia.sessionToken) naglowki["x-amz-security-token"] = poswiadczenia.sessionToken;
  const nazwy = Object.keys(naglowki).sort();
  const kanoniczneNaglowki = nazwy.map((n) => `${n}:${String(naglowki[n]).trim()}\n`).join("");
  const podpisane = nazwy.join(";");
  const zakres = `${dzien}/${region}/lambda/aws4_request`;
  const kanoniczne = ["POST", sciezkaKanoniczna, "", kanoniczneNaglowki, podpisane, skrotCiala].join("\n");
  const doPodpisu = ["AWS4-HMAC-SHA256", amzDate, zakres, sha256(kanoniczne)].join("\n");
  const klucz = hmac(hmac(hmac(hmac("AWS4" + poswiadczenia.secretAccessKey, dzien), region), "lambda"), "aws4_request");
  const podpis = createHmac("sha256", klucz).update(doPodpisu, "utf8").digest("hex");
  naglowki.authorization = `AWS4-HMAC-SHA256 Credential=${poswiadczenia.accessKeyId}/${zakres}, SignedHeaders=${podpisane}, Signature=${podpis}`;
  return { sciezka, sciezkaKanoniczna, naglowki };
}

function wywolanieLambda({ region, poswiadczenia, funkcja = FUNKCJA_NADZORU, timeoutMs = 15000 }) {
  return function wywolaj(zapytanie) {
    const cialo = JSON.stringify(zapytanie);
    const host = `lambda.${region}.amazonaws.com`;
    const { sciezka, naglowki } = podpisz({
      host, sciezkaSegmenty: ["2015-03-31", "functions", funkcja, "invocations"], cialo, region, poswiadczenia,
    });
    return new Promise((resolve, reject) => {
      const req = https.request({ method: "POST", host, path: sciezka, headers: naglowki, timeout: timeoutMs }, (res) => {
        const czesci = [];
        res.on("data", (c) => czesci.push(c));
        res.on("end", () => {
          const tekst = Buffer.concat(czesci).toString("utf8");
          if (res.statusCode < 200 || res.statusCode >= 300 || res.headers["x-amz-function-error"]) {
            return reject(new Error(`nadzór odpowiedział kodem ${res.statusCode}`));
          }
          try { resolve(JSON.parse(tekst)); } catch (e) { reject(new Error("nadzór: odpowiedź nie jest JSON")); }
        });
      });
      req.on("timeout", () => req.destroy(new Error("nadzór: przekroczony czas")));
      req.on("error", reject);
      req.write(cialo);
      req.end();
    });
  };
}

// Pyta nadzór. Każdy błąd zamienia na STOP K-04 (zamknięte domyślnie).
async function zapytaj({ sprawa, tresc, liczbaOsob, kartaId = null, daneSprawy = "", wywolaj }) {
  const skrot = skrotTresci(tresc);
  const zap = {
    system: SYSTEM, rodzaj_sprawy: sprawa.rodzajSprawy, rodzaj_skutku: sprawa.rodzajSkutku,
    liczba_osob: liczbaOsob, skrot_tresci: skrot, proba: false, id_sprawy: randomUUID(), dane_sprawy: daneSprawy,
  };
  if (kartaId) zap.karta_id = kartaId;
  let odp;
  try {
    odp = await wywolaj(zap);
  } catch (e) {
    return { decyzja: STOP, powod: `Nadzór niedostępny (${e.message}).`, artykul: "K-04", karta_id: kartaId, skrot };
  }
  if (!odp || ![WOLNO, CZEKA_NA_TAK, STOP].includes(odp.decyzja)) {
    return { decyzja: STOP, powod: "Nadzór zwrócił nieznaną odpowiedź.", artykul: "K-04", karta_id: kartaId, skrot };
  }
  if (odp.decyzja === WOLNO && odp.skrot_tresci !== skrot) {
    return { decyzja: STOP, powod: "Nadzór potwierdził inną treść niż wysyłana.", artykul: "K-04", karta_id: kartaId, skrot };
  }
  return { decyzja: odp.decyzja, powod: odp.powod || "", artykul: odp.artykul || "", karta_id: odp.karta_id || kartaId || null, skrot };
}

// ===== Bramka numeru =====
// subscribers: uprawnieni odbiorcy (po filtrze grupy i zgody), wyslaniIds: Set już obsłużonych.
// Zwraca { wolno: true, dozwoloneIds: Set } albo { wolno: false, wynik }.
function bezOdbiorcow(t) {
  return { issueId: t.issueId, subject: t.subject, html_sha256: t.html_sha256, text_sha256: t.text_sha256 };
}

// ponowna: wysyłka „resend” zawsze potrzebuje nowej karty (karta działa raz).
async function bramkaNumeru({ issue, subscribers, wyslaniIds, czytajBramke, zapiszBramke, wywolaj, ponowna = false }) {
  const tresc = {
    issueId: issue.id,
    subject: issue.subject || issue.name || issue.title || "",
    html_sha256: sha256(issue.html || ""),
    text_sha256: sha256(issue.text || ""),
  };
  const stara = await czytajBramke();
  const tenSamNumer = Boolean(stara && stara.tresc && kanoniczny(bezOdbiorcow(stara.tresc)) === kanoniczny(tresc));

  if (tenSamNumer && stara.stan === WOLNO && !ponowna) {
    return { wolno: true, dozwoloneIds: new Set(stara.tresc.odbiorcy), karta_id: stara.karta_id };
  }

  let pelna, kartaId = null;
  if (tenSamNumer && stara.stan === CZEKA_NA_TAK && stara.karta_id) {
    pelna = stara.tresc;           // ta sama, zamrożona lista: inaczej skrót nie zgodzi się z kartą
    kartaId = stara.karta_id;
  } else {
    const odbiorcy = subscribers.map((s) => s.id).filter((id) => !wyslaniIds.has(id)).sort();
    pelna = { ...tresc, odbiorcy };
  }
  if (!pelna.odbiorcy.length) return { wolno: true, dozwoloneIds: new Set(), karta_id: kartaId };

  const w = await zapytaj({ sprawa: NUMER, tresc: pelna, liczbaOsob: pelna.odbiorcy.length, kartaId,
    daneSprawy: `AI Radar ${issue.id}`, wywolaj });
  const teraz = new Date().toISOString();
  if (w.decyzja === WOLNO) {
    await zapiszBramke({ stan: WOLNO, tresc: pelna, karta_id: w.karta_id, skrot: w.skrot, zatwierdzono_at: teraz });
    return { wolno: true, dozwoloneIds: new Set(pelna.odbiorcy), karta_id: w.karta_id };
  }
  if (w.decyzja === CZEKA_NA_TAK && w.karta_id) {
    await zapiszBramke({ stan: CZEKA_NA_TAK, tresc: pelna, karta_id: w.karta_id, skrot: w.skrot, zapytano_at: teraz });
  } else if (kartaId) {
    // Karta przeterminowana albo odrzucona: następny przebieg zapyta od nowa, z nową kartą.
    await zapiszBramke({ stan: "ODRZUCONA", tresc: pelna, karta_id: kartaId, skrot: w.skrot, powod: w.powod, zapytano_at: teraz });
  }
  return { wolno: false, wynik: { ok: false, wstrzymany: true, decyzja: w.decyzja, powod: w.powod, artykul: w.artykul, karta_id: w.karta_id, liczba_osob: pelna.odbiorcy.length } };
}

// ===== Bramka powitań =====
// kandydaci: [{ sub, email, step }] z processWelcomeSequence; emails: szablony z _welcome-emails.json.
// Zwraca { doWyslania: [kandydat], wynik } – wysyłamy tylko zamrożone pary (osoba, krok).
async function bramkaPowitan({ kandydaci, emails, czytajBramke, zapiszBramke, wywolaj }) {
  const kroki = emails.map((em, i) => ({ krok: i, subject_sha256: sha256(em.subject || ""), html_sha256: sha256(em.html || ""), text_sha256: sha256(em.text || "") }));
  const wgPary = new Map(kandydaci.map((k) => [`${k.sub.id || k.email}#${k.step}`, k]));
  const stara = await czytajBramke();
  const teraz = new Date().toISOString();

  if (stara && stara.stan === CZEKA_NA_TAK && stara.karta_id && kanoniczny(stara.tresc.kroki) === kanoniczny(kroki)) {
    const w = await zapytaj({ sprawa: POWITANIA, tresc: stara.tresc, liczbaOsob: stara.tresc.odbiorcy.length,
      kartaId: stara.karta_id, daneSprawy: "AI Radar: maile powitalne", wywolaj });
    if (w.decyzja === WOLNO) {
      await zapiszBramke({ stan: "WYKONANA", tresc: stara.tresc, karta_id: w.karta_id, skrot: w.skrot, zatwierdzono_at: teraz });
      // Tylko pary nadal aktualne (osoba nie wypisała się i nie dostała już tego kroku).
      const doWyslania = stara.tresc.odbiorcy.map((para) => wgPary.get(para)).filter(Boolean);
      return { doWyslania, wynik: { decyzja: WOLNO, karta_id: w.karta_id, zatwierdzone: stara.tresc.odbiorcy.length } };
    }
    if (w.decyzja === CZEKA_NA_TAK) {
      return { doWyslania: [], wynik: { ok: false, wstrzymany: true, decyzja: w.decyzja, powod: w.powod, artykul: w.artykul, karta_id: stara.karta_id, liczba_osob: stara.tresc.odbiorcy.length } };
    }
    await zapiszBramke({ stan: "ODRZUCONA", tresc: stara.tresc, karta_id: stara.karta_id, skrot: w.skrot, powod: w.powod, zapytano_at: teraz });
    // dalej: nowa partia poniżej
  }

  if (!kandydaci.length) return { doWyslania: [], wynik: { decyzja: null, brak_kandydatow: true } };
  // Pary „osoba#krok” jako tekst: Firestore nie przyjmuje tablic w tablicach.
  const odbiorcy = kandydaci.map((k) => `${k.sub.id || k.email}#${k.step}`).sort();
  const tresc = { kroki, odbiorcy };
  const w = await zapytaj({ sprawa: POWITANIA, tresc, liczbaOsob: odbiorcy.length, daneSprawy: "AI Radar: maile powitalne", wywolaj });
  if (w.decyzja === WOLNO) {
    await zapiszBramke({ stan: "WYKONANA", tresc, karta_id: w.karta_id, skrot: w.skrot, zatwierdzono_at: teraz });
    return { doWyslania: kandydaci, wynik: { decyzja: WOLNO, karta_id: w.karta_id } };
  }
  if (w.decyzja === CZEKA_NA_TAK && w.karta_id) {
    await zapiszBramke({ stan: CZEKA_NA_TAK, tresc, karta_id: w.karta_id, skrot: w.skrot, zapytano_at: teraz });
  }
  return { doWyslania: [], wynik: { ok: false, wstrzymany: true, decyzja: w.decyzja, powod: w.powod, artykul: w.artykul, karta_id: w.karta_id, liczba_osob: odbiorcy.length } };
}

module.exports = {
  SYSTEM, NUMER, POWITANIA, FUNKCJA_NADZORU, WOLNO, CZEKA_NA_TAK, STOP,
  kanoniczny, skrotTresci, sha256, podpisz, wywolanieLambda, zapytaj, bramkaNumeru, bramkaPowitan,
};
