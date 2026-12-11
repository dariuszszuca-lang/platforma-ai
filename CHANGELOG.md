# Changelog

## [2026-12-11] commit 78781c9, ścieżki klienta 3-5, 8, 9, 12
- Wysyłka AI Radar czyta tylko wysyłki swojego numeru (runQuery po issue_id), koniec „Quota exceeded” z 014 i 015.
- `assets/zgoda.js` na 61 stronach: baner zgody, tryb zgody Google v2, zgoda Meta; „Ustawienia cookies” w stopce.
- Wspólne `aiteamLead()` na 7 formularzach, kliknięcia tel/WhatsApp/mail, spam nie liczy się jako lead, bez podwójnego Pixela na 10 stronach.
- frequency weekly_wednesday; mail powitalny 1 bez „materiał z reklamy”; linki wypisu w wersjach WWW newslettera bez znacznika.
- `firestore.rules` (zlecenia tylko po zalogowaniu): w repo, wgrywa się osobno przez `firebase deploy --only firestore:rules`.
- Zgoda Darka 11.12.2026 („dawaj po kolei, naprawiaj ścieżki”, „tak” na PROD).
- Rollback: `git revert 78781c9` + push main. Ostatni dobry stan przed zmianą: `09890d5`.
## [2026-12-12] commit b1ed4d3, AI Radar: wysyłka tylko po WOLNO z nadzoru S23 (K2-NEWSLETTER)
- `api/_nadzor.js` (bez nowej funkcji Vercel) i `api/newsletter-send.js`: numer AI Radar (`wydanie-newslettera`) i partia maili powitalnych (`sekwencja-powitalna`) pytają `autofirma-autonomia-prod-sprawdz` (konto 021655150975). Bez zatwierdzonej karty w portalu Monitor nic nie wychodzi; błąd nadzoru = STOP. Lista odbiorców zamrożona do karty; do nadzoru idzie tylko skrót treści i liczba osób.
- Klucz: użytkownik IAM `nadzor-newsletter` (tylko lambda:InvokeFunction na funkcji nadzoru), zmienne Vercel `NADZOR_AWS_ACCESS_KEY_ID` i `NADZOR_AWS_SECRET_ACCESS_KEY` (Production, ukryte).
- Stan bramki: `newsletter_sends/nadzor__*`, podpis HMAC sekretem crona.
- Bez zmian: wysyłki testowe na jeden adres, `mapa-send`, `agent-send`.
- Zgoda Darka 12.12.2026 („1”, „tak” na ekran K2-NEWSLETTER). Wdrożenie `dpl_2b9vLstBvt9Zekf21yQ1NB36uRLv`; sprawdzenie: strona 200, funkcja bez klucza 401.
- Rollback: w Vercelu przywrócić `platforma-k77tsdxn2` (stan sprzed zmiany, commit `09890d5`); w AWS usunąć klucz, politykę `wywolanie-nadzoru` i użytkownika `nadzor-newsletter`; `vercel env rm` obu zmiennych.

## [2026-12-11] commit 6fe8286, formularz kontaktowy: zapis, potwierdzenie, przypomnienie
- `api/notify-zlecenie.js`: każde zgłoszenie z /kontakt i /en/contact zapisuje się w Firestore `zlecenia/kontakt_*` (status new) przed Telegramem i mailem; klient dostaje potwierdzenie (PL/EN, kontrola marki ZGODNE); `GET ?przypomnienia=1` z Bearer CRON_SECRET wysyła Telegram o zgłoszeniach bez odpowiedzi od 20 h (raz, 8-21).
- Wyzwalacz: launchd `pl.aiteam.kontakt-przypomnienia` na iMacu, co godzinę 8:05-20:05, log `~/dev/wlasne/aiteam-jobs/kontakt-przypomnienia.log`.
- `panel.html`, zakładka Leady: zgłoszenia z formularza, statusy, przycisk „Odpisane”.
- Zgoda Darka 11.12.2026 („poprawki 1 2, tak”, „tak” na PROD). Test po wdrożeniu: zgłoszenie TEST Claude zapisane, Telegram i mail wysłane, potwierdzenie doszło.
- Rollback: `git revert 6fe8286` + push main; na iMacu `launchctl bootout gui/$(id -u)/pl.aiteam.kontakt-przypomnienia`. Ostatni dobry stan przed zmianą: `ebffa6b`.

## [2026-10-18] strona przedsprzedaży /ebook-nieruchomosci
- Nowa `ebook-nieruchomosci.html`: lista oczekujących na ebook „AI w biurze nieruchomości”, bez ceny, przypadki anonimowe. Zapis do Firestore `newsletter_subscribers` z grupą `ebook-nieruchomosci` (poza wysyłką AI Radar). Wpis w `sitemap.xml`.
- Rollback: `git revert` commitów strony albo redeploy `a96d623`.

## [2026-09-14] commity 863dfb1, 0fb85a0, 2b301f3: GEO (żeby AI polecały AI-Team)
- 5 case studies `/wdrozenia/*` z nazwami klientów i liczbami z Firestore/audytu, zbiorcza `/wdrozenia`, nowa `/wdrozenie-ai` (proces 6 kroków, FAQ), 4 podstrony usług (`/agenci-ai`, `/automatyzacja-procesow`, `/ai-dla-sprzedazy`, `/ai-dla-obslugi-klienta`), nowy komunikat główny na index i w `llms.txt`, link Wdrożenia w menu i stopce, sitemap +11.


## [2026-09-10] commity 76ddc6c..9b08b00, wersja angielska /en + produkty cyfrowe EN

- `/en/`, `/en/systems`, `/en/ai-department`, `/en/contact`, `/en/products`: statyczne strony EN w tym samym designie, `lang="en"`, hreflang pl/en/x-default w parach PL↔EN (index, systemy-crm, zewnetrzny-dzial-ai, kontakt, produkty), 5 wpisów EN w `sitemap.xml`. Nawigacja PL bez zmian.
- Formularz `/en/contact` wysyła `lang=en`; `api/notify-zlecenie.js` przy `lang=en` pomija kary antyspamowe za angielski opis i telefon spoza PL, temat maila z `[EN]`. Formularz PL bez zmian.
- Produkty EN (Stripe LIVE, USD): chaos-audit 9, lead-queue-sheet 19, ai-team-starter 49, eu-ai-act-pack 19. Pliki w `downloads/en/*.zip`, strony pobrania `/en/get/<slug>` (noindex, poza sitemapą). `api/ai-act-webhook.js`: 4 wpisy EN w `NEW_PRODUCTS`, dopasowanie po payment_link + kwota + waluta, mail dostawy po angielsku. Zero nowych funkcji Vercel.
- Rollback: `git revert` zakresu albo redeploy `93591fb` (stan sprzed /en); payment linki wyłącza się w Stripe (Deactivate).

## [2026-08-28] commit 1bb468b, /systemy: gość zaznacza, co już u niego działa

- W karcie systemu (modal po kliknięciu kafla) ramka „To już działa u mnie w firmie" z checkboxem.
  Zaznaczenie w `localStorage` (`aiteam_systemy_mine`), kafel dostaje znaczek „✓ U CIEBIE"
  (mosiądz, osobno od zielonego „DZIAŁA" Darka), w karcie dopisek „✓ DZIAŁA U CIEBIE".
- Licznik pod mapą: „12 działa u mnie · 44 systemy · 3 etapy · X u Ciebie · wyczyść".
- Zdarzenie GA4 `system_mine_toggle` (system, on). Bez zmian w danych 44 systemów. Rollback: `83eb20f`.

## [2026-08-27] commit 2446044, /kontakt + naprawa formularza raportu

- Nowa strona `/kontakt` (telefon, darek@ai-team.pl, godziny, WhatsApp, formularz 4 pola)
  wysyłająca przez istniejące `/api/notify-zlecenie` z `source: kontakt`; API dostało
  etykietę „Wiadomość z /kontakt" i temat maila zależny od źródła. Test live 27.08: OK.
- `raport.html`: formularz wysyłał na `formspree.io/f/your-id` (placeholder, zapisy ginęły).
  Teraz zapis do Firestore `newsletter_subscribers` (`source: raport`, grupa
  `raport-15-sposobow`, ta sama zgoda co AI Radar) i przekierowanie na nową stronę
  `/raport-dziekuje` z bezpośrednim pobraniem `assets/raport-15-sposobow-ai-v2.pdf` (noindex).
- Link „Formularz kontaktowy" w stopce 9 stron, `/kontakt` w `sitemap.xml`,
  w `llms.txt` mail poprawiony z nieistniejącego kontakt@ na darek@ai-team.pl.
- Bez nowej funkcji Vercel (limit 12/12 na Hobby). Rollback: `79b75df`.
- Znalezione przez „test agenta" (@cmo, 27.08). Do zrobienia: mailto na stronie
  głównej i w sekcji systemu dalej wskazuje gmail; „Umów rozmowę" bez linku do /kontakt.

## [2026-08-07] rozbudowane odpowiedzi Globalworth

- Formularz wyjaśnia, że odpowiedzi IT mogą być długie, napisane własnym
  językiem i bez formalnego stylu.
- Podpowiedzi dla „Mamy odpowiedź”, „Do ustalenia” i „Nie dotyczy” zachęcają do
  przekazania pełnego kontekstu.
- Pytania, walidacja, limity odpowiedzi i mechanizm zapisu pozostały bez zmian.

## [2026-08-07] commit 34cd8f8

- Zastąpiono język pilotażu określeniami „proces wdrożeniowy” i „pierwsze
  wdrożenie” na całej podstronie `/globalworth/`, pozostawiając bez zmian nazwę
  Microsoft 365 Copilot.
- Dodano końcową sekcję „Docelowy model operacyjny AI” ze wspólnym kontekstem
  operacyjnym, widokami dla pracownika, procesu, menedżera i dyrektora oraz
  czteroetapową ścieżką rozwoju.
- Dodano link „Model AI” w menu i zweryfikowano responsywność na 1440, 1024,
  768 i 375 px.
- Formularz i API pozostały bez zmian; 78/78 testów i build produkcyjny przeszły,
  a strona live odpowiada HTTP 200.

## [2026-08-07] commit 8f805e8

- Wyeksponowano logo AI-Team w nagłówku podstrony `/globalworth/`, pozostawiając
  obok nazwę marki.
- Linki menu zgrupowano w czytelnym panelu z poprawionymi stanami hover i focus,
  a układ nagłówka dostosowano do desktopu, tabletu i telefonu.

## [2026-08-07] commits 70f3eaf, b3ab737, bd20c72, 67b1860

- Dodano podstronę `/globalworth/` z pięcioetapowym formularzem 16 pytań IT,
  trwałym zapisem finalnych odpowiedzi w Firestore i lokalnym szkicem.
- Dodano chroniony, tylko do odczytu widok odpowiedzi Globalworth w panelu
  AI-Team wraz z eksportem JSON i wydrukiem.
- Poprawiono harmonogram AI Radar: dwa codzienne wywołania UTC obsługujące
  zmianę czasu, z pojedynczą wysyłką sekwencji powitalnej o 18:00 w Warszawie.
- Połączono publiczną konfigurację panelu z endpointem Globalworth, aby całe
  wdrożenie mieściło się w limicie 12 funkcji serwerowych planu Vercel Hobby.
- Usunięto zapasową konfigurację klucza Firebase z kodu; wartość jest pobierana
  wyłącznie z konfiguracji środowiska Vercel.

## 2026-07-22

- Wdrożono wyłącznie `firestore.rules` do produkcyjnego projektu Firebase `ai-team-zlecenia` w regionie `europe-west1`.
- Dodano dostęp do kolekcji `venture_03_leads` wyłącznie dla jednego konta technicznego Vercela wskazanego przez UID; inne konta i klient publiczny nie mają dostępu, a usuwanie pozostaje zablokowane.
- Dry-run i kompilacja reguł zakończone poprawnie. Produkcyjny test endpointu `/api/mapa-send` zwrócił HTTP 200, a rekord ze zgodą, etapem i UTM został potwierdzony w Firestore.
- Wdrożenie wykonano z niezatwierdzonej jeszcze zmiany `firestore.rules` na bazie commita `bb71c418d77d21f2ae1fa1ba775a64af5cf67556`. Poprzedni stan reguł można odtworzyć z tego commita i ponownie wdrożyć wyłącznie `firestore:rules`.
- Po bezpiecznej rotacji tokenu Meta kampania VENTURE-03, adset i reklamy A/B zostały aktywowane z budżetem 20 zł/dzień. Świeży odczyt Meta API o 21:37 CEST potwierdził `ACTIVE` na wszystkich poziomach.
- Landing kampanii zwraca HTTP 200. Test w prawdziwym Chrome potwierdził `PageView`, `ViewContent`, `Lead` i `InitiateCheckout`, zachowanie UTM oraz brak PII w zdarzeniach Meta; `Purchase` czeka na pierwszą prawdziwą płatność w Stripe.

## [2026-09-08] commit c02aecd, AI Radar 013 zaplanowany na pon 14.09 18:00

- `newsletter/ai-radar-013-piec-botow.json` (status scheduled) + `.html` + `.md`, grafiki `assets/newsletter/ai-radar-013-a.jpg`, `-b.jpg`, wpis 013 w `fallbackNewsletterIssues` (`panel.html`). Temat: formularz kontra boty, 3 kroki Hormoziego, wizytówka Google, newsy z linkami. Pakiet W37 automatu tygodnia (etap 0).
