/* Zgoda na pliki cookies i pomiar kontaktu (11.12.2026, ścieżki klienta, poprawki 4 i 5).
 * Ładowany jako PIERWSZY skrypt w <head> (synchronicznie), przed GA4 i Pixelem Meta.
 * - Tryb zgody Google v2: domyślnie wszystko „denied”, po zgodzie „granted”.
 * - Meta: kolejka fbq z consent revoke przed init; po zgodzie grant. Wklejone dalej fragmenty Pixela
 *   widzą istniejące fbq i nie ładują biblioteki drugi raz.
 * - Baner: dwa równorzędne przyciski, wybór w localStorage `aiteam_zgoda` (tak/nie + data), link „Ustawienia cookies” w stopce.
 * - Pomiar kliknięć tel:, wa.me i mailto: (GA4 contact_click, Meta Contact); bez zgody zdarzenia nie wychodzą.
 */
(function () {
  var KEY = 'aiteam_zgoda';
  var w = window, d = document;

  function read() {
    try { var v = JSON.parse(localStorage.getItem(KEY) || 'null'); return v && (v.z === 'tak' || v.z === 'nie') ? v.z : ''; } catch (e) { return ''; }
  }
  function save(z) {
    try { localStorage.setItem(KEY, JSON.stringify({ z: z, t: new Date().toISOString() })); } catch (e) {}
  }

  // --- Google: tryb zgody v2 przed jakimkolwiek gtag('config') ---
  w.dataLayer = w.dataLayer || [];
  if (!w.gtag) w.gtag = function () { w.dataLayer.push(arguments); };
  var start = read();
  var G_OFF = { ad_storage: 'denied', analytics_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
  var G_ON = { ad_storage: 'granted', analytics_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted' };
  w.gtag('consent', 'default', start === 'tak' ? G_ON : Object.assign({ wait_for_update: 500 }, G_OFF));

  // --- Meta: kolejka fbq + jedno załadowanie biblioteki, zgoda przed init ---
  if (!w.fbq) {
    var n = w.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
    if (!w._fbq) w._fbq = n;
    n.push = n; n.loaded = true; n.version = '2.0'; n.queue = [];
    var t = d.createElement('script'); t.async = true; t.src = 'https://connect.facebook.net/en_US/fbevents.js';
    var s = d.getElementsByTagName('script')[0]; s.parentNode.insertBefore(t, s);
  }
  w.fbq('consent', start === 'tak' ? 'grant' : 'revoke');

  function apply(z) {
    save(z);
    w.gtag('consent', 'update', z === 'tak' ? G_ON : G_OFF);
    w.fbq('consent', z === 'tak' ? 'grant' : 'revoke');
  }

  // --- Baner ---
  var en = /^en/i.test(d.documentElement.lang || '') || /^\/en(\/|$)/.test(location.pathname);
  var T = en ? {
    txt: 'We use Google Analytics and Meta cookies to see where visitors come from and which pages help them. They switch on only if you agree.',
    yes: 'I agree', no: 'I do not agree', more: 'Privacy policy', set: 'Cookie settings'
  } : {
    txt: 'Używamy plików cookies Google Analytics i Meta, żeby wiedzieć, skąd przychodzą odwiedzający i które strony im pomagają. Włączą się tylko za Twoją zgodą.',
    yes: 'Zgadzam się', no: 'Nie zgadzam się', more: 'Polityka prywatności', set: 'Ustawienia cookies'
  };

  function banner() {
    if (d.getElementById('aiteam-zgoda')) return;
    var b = d.createElement('div');
    b.id = 'aiteam-zgoda';
    b.setAttribute('role', 'dialog');
    b.setAttribute('aria-label', T.set);
    b.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483000;max-width:760px;margin:0 auto;' +
      'background:#1C1917;color:#FBF8F1;border-radius:10px;padding:16px 18px;box-shadow:0 8px 30px rgba(0,0,0,.35);' +
      'font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;flex-wrap:wrap;gap:12px 16px;align-items:center';
    var p = d.createElement('p');
    p.style.cssText = 'margin:0;flex:1 1 320px;min-width:0';
    p.textContent = T.txt + ' ';
    var a = d.createElement('a');
    a.href = '/privacy'; a.textContent = T.more;
    a.style.cssText = 'color:#FBF8F1;text-decoration:underline';
    p.appendChild(a);
    var box = d.createElement('div');
    box.style.cssText = 'display:flex;gap:10px;flex:0 0 auto;flex-wrap:wrap';
    function btn(label, z) {
      var x = d.createElement('button');
      x.type = 'button'; x.textContent = label;
      x.style.cssText = 'min-height:44px;padding:10px 16px;border-radius:8px;font:600 15px system-ui,sans-serif;cursor:pointer;' +
        'border:2px solid #FBF8F1;background:' + (z === 'tak' ? '#FBF8F1;color:#1C1917' : 'transparent;color:#FBF8F1');
      x.addEventListener('click', function () { apply(z); b.remove(); });
      return x;
    }
    box.appendChild(btn(T.no, 'nie'));
    box.appendChild(btn(T.yes, 'tak'));
    b.appendChild(p); b.appendChild(box);
    d.body.appendChild(b);
  }

  function footerLink() {
    var f = d.querySelector('footer');
    if (!f || d.getElementById('aiteam-zgoda-link')) return;
    var a = d.createElement('a');
    a.id = 'aiteam-zgoda-link'; a.href = '#'; a.textContent = T.set;
    a.style.cssText = 'display:inline-block;margin:8px 0;font-size:13px;opacity:.8;color:inherit;text-decoration:underline';
    a.addEventListener('click', function (e) { e.preventDefault(); banner(); });
    f.appendChild(a);
  }

  // --- Pomiar kliknięć w kontakt bezpośredni ---
  function contactClick(e) {
    var el = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!el) return;
    var h = el.getAttribute('href') || '';
    var m = /^tel:/i.test(h) ? 'telefon' : /^mailto:/i.test(h) ? 'mail' : /(^https?:\/\/)?(wa\.me|api\.whatsapp\.com)\//i.test(h) ? 'whatsapp' : '';
    if (!m) return;
    w.gtag('event', 'contact_click', { method: m, page_path: location.pathname });
    w.fbq('track', 'Contact', { content_name: m });
  }

  // Jedno zdarzenie leada dla GA4 i Meta. Zwraca obietnicę, żeby przekierowanie nie zgubiło zdarzenia.
  w.aiteamLead = function (metoda) {
    w.gtag('event', 'generate_lead', { method: metoda, page_path: location.pathname });
    w.fbq('track', 'Lead', { content_name: metoda });
    return new Promise(function (r) { setTimeout(r, 300); });
  };

  w.aiteamZgoda = { pokaz: banner, stan: read };

  function ready() {
    if (!read()) banner();
    footerLink();
    d.addEventListener('click', contactClick, true);
  }
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', ready); else ready();
})();
