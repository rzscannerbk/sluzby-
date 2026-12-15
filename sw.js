// Služby MP Blansko – service worker
// Klepnutí na notifikaci – zaregistrováno PŘED knihovnou Firebase, aby se použilo i pro zprávy FCM.
// Odkaz „?open=vymeny“ otevře okno výměn: běžící stránce pošle zprávu, jinak ji otevře s parametrem.
self.addEventListener("notificationclick", e => {
  const n = e.notification, d = n.data || {}, f = d.FCM_MSG;
  const link = f ? ((f.fcmOptions && f.fcmOptions.link) || (f.notification && f.notification.click_action)) : d.link;
  e.stopImmediatePropagation();
  n.close();
  const url = new URL(link || "./", self.registration.scope);
  const open = url.searchParams.get("open");
  e.waitUntil(clients.matchAll({type:"window", includeUncontrolled:true}).then(list => {
    const mine = list.filter(c => c.url.startsWith(self.registration.scope));
    const w = mine.find(c => c.focused) || mine.find(c => !c.url.includes("desktop")) || mine[0];
    if (w){
      // nejdřív přenést aplikaci do popředí, pak poslat, kam přejít; když stránka do 3 s nepotvrdí, načíst adresu znovu
      return Promise.resolve(w.focus ? w.focus() : w).catch(() => w).then(c => {
        c = c || w; if (!open) return null;
        return new Promise(res => {
          let ok = false; const ch = new MessageChannel();
          ch.port1.onmessage = () => { ok = true; res(); };
          c.postMessage({type:"open", open, t:url.searchParams.get("t")}, [ch.port2]);
          setTimeout(() => { if (ok) return; res(c.navigate ? c.navigate(url.href).catch(() => clients.openWindow(url.href)) : clients.openWindow(url.href)); }, 3000);
        });
      });
    }
    return clients.openWindow(url.href);
  }));
});

// --- odznak s počtem na ikoně (iPhone od iOS 16.4, Android, počítač) ---
// Při každé notifikaci +1; aplikace po otevření nastaví skutečný počet nepřečtených (zpráva „badge“).
// Počet se drží v cache, protože service worker se mezi notifikacemi uspává.
const BADGE_C = "sluzby-odznak", BADGE_K = "./__odznak";
const badgeGet = () => caches.open(BADGE_C).then(c => c.match(BADGE_K)).then(r => r ? r.text() : "0").then(t => +t || 0).catch(() => 0);
const badgeSet = n => caches.open(BADGE_C).then(c => c.put(BADGE_K, new Response(String(n)))).catch(() => {})
  .then(() => { if (!self.navigator || !navigator.setAppBadge) return; return n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge(); }).catch(() => {});
self.addEventListener("push", e => { e.waitUntil(badgeGet().then(n => badgeSet(n + 1))); });
self.addEventListener("message", e => { if (e.data && e.data.type === "badge") e.waitUntil(badgeSet(Math.max(0, +e.data.n || 0))); });

// --- notifikace (Firebase Cloud Messaging) ---
self.window = self; // firebase-config.js zapisuje do window
try {
  importScripts(
    "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js",
    "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js",
    "./firebase-config.js"
  );
  const cfg = self.FIREBASE_CONFIG;
  if (cfg && cfg.apiKey && cfg.apiKey !== "DOPLNIT"){
    firebase.initializeApp(cfg);
    firebase.messaging(); // zprávy s „notification“ zobrazí knihovna sama
  }
} catch (e) { /* bez notifikací stránka funguje dál */ }



// Při každé změně souborů zvyš verzi, aby se stará cache smazala.
const VERSION = "sluzby-v214";
const LIB_CACHE = "sluzby-knihovny";
const CORE = [
  "./",
  "./index.html",
  "./desktop.html",
  "./sluzby-core.js",
  "./sluzby-core.js?v=6.42",
  "./sluzby-chat.js",
  "./sluzby-chat.js?v=6.42",
  "./firebase-config.js",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./badge-96.png",
  "./maskable-512.png",
  "./apple-touch-icon.png",
  "./apple-touch-icon-precomposed.png"
];
// písma a knihovny Firebase – z cache, na pozadí obnovit
const LIB_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com", "www.gstatic.com"];

self.addEventListener("install", e => {
  // každý soubor zvlášť – chybějící soubor nesmí zablokovat instalaci nové verze
  // cache:"reload" – nebrat soubory z HTTP cache prohlížeče (GitHub Pages ji drží až 10 minut)
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(CORE.map(u => c.add(new Request(u, {cache:"reload"})).catch(() => {})))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== LIB_CACHE && k !== BADGE_C).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (LIB_HOSTS.includes(url.hostname)){
    e.respondWith(caches.open(LIB_CACHE).then(async cache => {
      const hit = await cache.match(req);
      const net = fetch(req).then(res => { if (res.ok || res.type === "opaque") cache.put(req, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }

  // vlastní soubory: nejdřív síť, bez signálu z cache
  // (data z Firestore sem nepatří – ta si offline ukládá Firestore sám)
  if (url.origin === self.location.origin){
    e.respondWith(
      // no-cache: vždy se zeptat serveru, jestli není novější verze (jinak by HTTP cache vracela starou až 10 minut)
      fetch(req.mode === "navigate" ? new Request(req.url, {cache:"no-cache", credentials:"include"}) : new Request(req, {cache:"no-cache"})).then(res => {
        if (res.ok){ const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
        return res;
      }).catch(async () => (await caches.match(req)) || (req.mode === "navigate" ? caches.match("./index.html") : Response.error()))
    );
  }
});
