// Kontrola marki S24 (funkcja autofirma-marka-prod-kontrola) przed wysyłką AI Radar: numer i maile powitalne.
// Podkreślnik w nazwie: Vercel nie robi z tego pliku osobnej funkcji (limit 12 funkcji Hobby).
//
// Droga wywołania (jak inne systemy marki): klucz NADZOR_AWS_* (użytkownik nadzor-newsletter) przejmuje rolę
// autofirma-marka-prod-k-newsletter (STS AssumeRole), potem podpisane SigV4 zapytanie POST na adres funkcji
// (Function URL, uwierzytelnienie AWS_IAM). Funkcja rozpoznaje system „newsletter” po roli z podpisu.
//
// Zasada: przy włączonej kontroli wychodzi tylko ZGODNE. POPRAW i STOP zatrzymują wysyłkę z powodem.
// Błąd, brak odpowiedzi, brak klucza albo adresu = STOP (zamknięte domyślnie).
// Przełącznik KONTROLA_MARKI_NEWSLETTER=tak; inna wartość albo brak = WYLACZONA (wysyłka jak przed zmianą,
// wynik zapisany jako WYLACZONA, żeby było widać, że kontrola nie działała).
// Do funkcji idzie tylko treść szablonu (temat, nagłówek, tekst). Nigdy adresy ani dane odbiorców.

const { createHash, createHmac } = require("crypto");
const https = require("https");

const ROLA = "arn:aws:iam::021655150975:role/autofirma-marka-prod-k-newsletter";
const REGION = "eu-central-1";
const ZGODNE = "ZGODNE", POPRAW = "POPRAW", STOP = "STOP", WYLACZONA = "WYLACZONA";
const RODZAJ_NUMERU = "newsletter";
const RODZAJ_POWITAN = "sekwencja maili";

function sha256(tekst) {
  return createHash("sha256").update(Buffer.from(String(tekst), "utf8")).digest("hex");
}

function wlaczona(env = process.env) {
  return String(env.KONTROLA_MARKI_NEWSLETTER || "").trim().toLowerCase() === "tak";
}

// ===== Tekst do kontroli =====

const ENCJE = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function tekstZHtml(html) {
  return String(html || "")
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(?:br|\/p|\/h\d|\/li|\/div|\/tr|\/td|\/a)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (c, k) => {
      if (k[0] === "#") return String.fromCodePoint(k[1].toLowerCase() === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
      return ENCJE[k.toLowerCase()] ?? c;
    })
    .split("\n").map((l) => l.replace(/[ \t ]+/g, " ").trim()).filter(Boolean).join("\n");
}

function tekstNumeru(issue) {
  const tresc = issue.text ? String(issue.text) : tekstZHtml(issue.html);
  return [issue.subject || issue.name || issue.title || "", issue.preheader || (issue.data && issue.data.preheader) || "", tresc]
    .map((x) => String(x).trim()).filter(Boolean).join("\n");
}

function tekstPowitania(em) {
  const tresc = em.text ? String(em.text) : tekstZHtml(em.html);
  return [em.subject || "", em.preheader || "", tresc].map((x) => String(x).trim()).filter(Boolean).join("\n");
}

// ===== Podpis SigV4 (STS i adres funkcji) =====

function hmac(klucz, tekst) {
  return createHmac("sha256", klucz).update(tekst, "utf8").digest();
}

function podpiszV4({ host, sciezka = "/", cialo, usluga, typ, poswiadczenia, region = REGION, teraz = new Date() }) {
  const amzDate = teraz.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dzien = amzDate.slice(0, 8);
  const skrotCiala = sha256(cialo);
  const naglowki = { "content-type": typ, host, "x-amz-content-sha256": skrotCiala, "x-amz-date": amzDate };
  if (poswiadczenia.sessionToken) naglowki["x-amz-security-token"] = poswiadczenia.sessionToken;
  const nazwy = Object.keys(naglowki).sort();
  const kanoniczneNaglowki = nazwy.map((n) => `${n}:${String(naglowki[n]).trim()}\n`).join("");
  const podpisane = nazwy.join(";");
  const zakres = `${dzien}/${region}/${usluga}/aws4_request`;
  const kanoniczne = ["POST", sciezka, "", kanoniczneNaglowki, podpisane, skrotCiala].join("\n");
  const doPodpisu = ["AWS4-HMAC-SHA256", amzDate, zakres, sha256(kanoniczne)].join("\n");
  const klucz = hmac(hmac(hmac(hmac("AWS4" + poswiadczenia.secretAccessKey, dzien), region), usluga), "aws4_request");
  const podpis = createHmac("sha256", klucz).update(doPodpisu, "utf8").digest("hex");
  naglowki.authorization = `AWS4-HMAC-SHA256 Credential=${poswiadczenia.accessKeyId}/${zakres}, SignedHeaders=${podpisane}, Signature=${podpis}`;
  return naglowki;
}

function wyslijHttps({ host, sciezka, naglowki, cialo, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const req = https.request({ method: "POST", host, path: sciezka, headers: naglowki, timeout: timeoutMs }, (res) => {
      const czesci = [];
      res.on("data", (c) => czesci.push(c));
      res.on("end", () => resolve({ status: res.statusCode, tekst: Buffer.concat(czesci).toString("utf8") }));
    });
    req.on("timeout", () => req.destroy(new Error("przekroczony czas")));
    req.on("error", reject);
    req.write(cialo);
    req.end();
  });
}

function zXml(xml, znacznik) {
  const m = new RegExp(`<${znacznik}>([^<]+)</${znacznik}>`).exec(xml);
  return m ? m[1] : "";
}

// Przejęcie roli k-newsletter. Poświadczenia chwilowe w pamięci kontenera do 60 s przed wygaśnięciem.
function przejecieRoli({ poswiadczenia, rola = ROLA, wyslij = wyslijHttps, timeoutMs = 5000, pamiec = {} }) {
  return async function przejmij() {
    if (pamiec.k && pamiec.do - Date.now() > 60000) return pamiec.k;
    const host = `sts.${REGION}.amazonaws.com`;
    const cialo = new URLSearchParams({
      Action: "AssumeRole", Version: "2011-06-15", RoleArn: rola, RoleSessionName: "newsletter-marka", DurationSeconds: "900",
    }).toString();
    const naglowki = podpiszV4({ host, cialo, usluga: "sts", typ: "application/x-www-form-urlencoded; charset=utf-8", poswiadczenia });
    const r = await wyslij({ host, sciezka: "/", naglowki, cialo, timeoutMs });
    if (r.status < 200 || r.status >= 300) throw new Error(`przejęcie roli: kod ${r.status}`);
    const k = { accessKeyId: zXml(r.tekst, "AccessKeyId"), secretAccessKey: zXml(r.tekst, "SecretAccessKey"), sessionToken: zXml(r.tekst, "SessionToken") };
    if (!k.accessKeyId || !k.secretAccessKey || !k.sessionToken) throw new Error("przejęcie roli: brak poświadczeń w odpowiedzi");
    pamiec.k = k;
    pamiec.do = Date.parse(zXml(r.tekst, "Expiration")) || Date.now() + 600000;
    return k;
  };
}

// Wywołanie adresu funkcji kontroli marki. adres: https://<id>.lambda-url.eu-central-1.on.aws/
function wywolanieKontroli({ adres, poswiadczenia, wyslij = wyslijHttps, timeoutMs = 20000, pamiec = {} }) {
  const przejmij = przejecieRoli({ poswiadczenia, wyslij, pamiec });
  return async function wywolaj(zapytanie) {
    const url = new URL(adres);
    if (url.protocol !== "https:" || !/\.lambda-url\.eu-central-1\.on\.aws$/.test(url.hostname)) {
      throw new Error("adres kontroli marki spoza eu-central-1");
    }
    const k = await przejmij();
    const cialo = JSON.stringify(zapytanie);
    const naglowki = podpiszV4({ host: url.hostname, sciezka: "/", cialo, usluga: "lambda", typ: "application/json", poswiadczenia: k });
    const r = await wyslij({ host: url.hostname, sciezka: "/", naglowki, cialo, timeoutMs });
    if (r.status < 200 || r.status >= 300) throw new Error(`kontrola marki: kod ${r.status}`);
    try { return JSON.parse(r.tekst); } catch (e) { throw new Error("kontrola marki: odpowiedź nie jest JSON"); }
  };
}

// ===== Kontrakt =====

async function sprawdz({ rodzaj, tekst, wywolaj, wlaczona: wl }) {
  const skrot = sha256(tekst);
  if (!wl) return { wynik: WYLACZONA, powod: "kontrola marki wyłączona (KONTROLA_MARKI_NEWSLETTER)", fragmenty: [], skrot_tresci: skrot };
  let odp;
  try {
    odp = await wywolaj({ marka: "AI-Team", rodzaj, tekst, linki: [], grafiki: [], kod: "", dzien: null, proba: false });
  } catch (e) {
    return { wynik: STOP, powod: `BRAK_ODPOWIEDZI: ${e.message}`, fragmenty: [], wersja_karty: null, skrot_tresci: skrot };
  }
  if (!odp || ![ZGODNE, POPRAW, STOP].includes(odp.wynik)) {
    return { wynik: STOP, powod: "NIECZYTELNA_ODPOWIEDZ", fragmenty: [], wersja_karty: null, skrot_tresci: skrot };
  }
  return { ...odp, skrot_tresci: skrot };
}

function wolno(odp) {
  return Boolean(odp) && (odp.wynik === ZGODNE || odp.wynik === WYLACZONA);
}

// Zapis wyniku: reguły, krótkie wycinki tekstu szablonu i powód. Bez adresów i danych odbiorców.
function doZapisu(odp) {
  const reguly = {};
  for (const f of odp.fragmenty || []) reguly[f.regula] = (reguly[f.regula] || 0) + 1;
  return {
    marka_wynik: odp.wynik,
    marka_powod: String(odp.powod || "").slice(0, 300),
    marka_reguly: reguly,
    marka_fragmenty: (odp.fragmenty || []).slice(0, 10).map((f) => ({
      regula: String(f.regula || ""), tekst: String(f.tekst || "").slice(0, 120), powod: String(f.powod || "").slice(0, 160),
      ...(f.forma_z_karty ? { forma_z_karty: String(f.forma_z_karty).slice(0, 160) } : {}),
    })),
    marka_wersja_karty: odp.wersja_karty ?? null,
    marka_skrot: odp.skrot_tresci,
    marka_at: new Date().toISOString(),
  };
}

// ===== Bramki =====

async function bramkaMarkiNumeru({ issue, wywolaj, wlaczona: wl }) {
  const odp = await sprawdz({ rodzaj: RODZAJ_NUMERU, tekst: tekstNumeru(issue), wywolaj, wlaczona: wl });
  return { wolno: wolno(odp), odp, metadane: doZapisu(odp) };
}

// Sprawdza tylko szablony kroków, które ktoś ma dziś dostać. Kandydaci kroku bez ZGODNE odpadają,
// pozostałe kroki idą dalej (do nadzoru). Zwraca też wynik per krok do zapisu.
async function bramkaMarkiPowitan({ kandydaci, emails, wywolaj, wlaczona: wl }) {
  const kroki = [...new Set(kandydaci.map((k) => k.step))].sort((a, b) => a - b);
  const wyniki = {};
  for (const krok of kroki) {
    const em = emails[krok];
    const odp = em ? await sprawdz({ rodzaj: RODZAJ_POWITAN, tekst: tekstPowitania(em), wywolaj, wlaczona: wl })
      : { wynik: STOP, powod: "brak szablonu kroku", fragmenty: [], skrot_tresci: "" };
    wyniki[krok] = odp;
  }
  const dozwolone = kandydaci.filter((k) => wolno(wyniki[k.step]));
  const wstrzymane = kroki.filter((k) => !wolno(wyniki[k]))
    .map((k) => ({ krok: k + 1, wynik: wyniki[k].wynik, powod: String(wyniki[k].powod || "").slice(0, 300), osob: kandydaci.filter((x) => x.step === k).length }));
  const zapis = {};
  for (const k of kroki) zapis[`krok_${k + 1}`] = doZapisu(wyniki[k]);
  return { kandydaci: dozwolone, wstrzymane, zapis };
}

module.exports = {
  ROLA, ZGODNE, POPRAW, STOP, WYLACZONA, RODZAJ_NUMERU, RODZAJ_POWITAN,
  wlaczona, tekstZHtml, tekstNumeru, tekstPowitania, podpiszV4, przejecieRoli, wywolanieKontroli,
  sprawdz, wolno, doZapisu, bramkaMarkiNumeru, bramkaMarkiPowitan,
};
