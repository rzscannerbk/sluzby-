/* Služby MP Blansko – chat (sdílený modul pro index.html i desktop.html)
   Vlákna:  dm_<číslo>_<číslo>   soukromá zpráva 1:1
            vsichni               všichni strážníci
            h_<RRRR-MM-DD>_<D|N>  hlídka – členy zapisuje jen server (Cloud Function) podle efektivního plánu
   Data:    chaty/{id}            typ, clenove, pocet, videno{č: počet}, lastSeen{č: čas}, typing{č: čas},
                                  muted{č: bool}, pinned{id,text,jmeno}, posledni{text,od,jmeno,at}
                                  + u hlídky: datum, kind, nazev, start, konec, zobrazitOd, archivOd, stala[]
            chaty/{id}/zpravy/{id} od, jmeno, text, image, at, replyTo{id,jmeno,text}, reakce{klic:[č]}, upraveno, smazano
            nastaveni/chat        vsem (bool), testeri [čísla] – před spuštěním pro všechny jen testeři */
(function(){
"use strict";
const CH = {};
const REAKCE = [["palec","👍"],["srdce","❤️"],["smich","😂"],["wow","😮"],["smutek","😢"],["diky","🙏"]];
const REAKCE_EMO = Object.fromEntries(REAKCE);
const DOW_F = ["neděle","pondělí","úterý","středa","čtvrtek","pátek","sobota"];
const DOW_S = ["ne","po","út","st","čt","pá","so"];
const MONTHS = ["leden","únor","březen","duben","květen","červen","červenec","srpen","září","říjen","listopad","prosinec"];
const DAY = 864e5;
const ic = (d, n) => `<svg class="ch-ico" width="${n || 22}" height="${n || 22}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICO = {
  reply: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 6 6v1"/>',
  copy:  '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  pin:   '<path d="M9 3h6l-1 6 4 4H6l4-4z"/><path d="M12 13v8"/>',
  unpin: '<path d="M9 3h6l-1 6 4 4H6l4-4z"/><path d="M12 13v8"/><path d="M3 3l18 18"/>',
  edit:  '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  del:   '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  fwd:   '<path d="M15 7l5 5-5 5"/><path d="M20 12H10a6 6 0 0 0-6 6v1"/>',
  save:  '<path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/>',
  bell:  '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  bellOff: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/><path d="M4 4l16 16"/>'
};

let O = null;                 // volby z init()
let S = null;                 // stav
const $ = id => document.getElementById(id);
const esc = t => String(t == null ? "" : t).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const ms = x => !x ? 0 : typeof x === "number" ? x : x.toMillis ? x.toMillis() : x.seconds ? x.seconds * 1000 : new Date(x).getTime() || 0;
const now = () => (O && O.now ? O.now() : new Date()).getTime();
const norm = t => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/* ---------- jména ---------- */
function officers(){ return (O && O.officers && O.officers()) || {}; }
function nameOf(c){ c = String(c); const o = officers(); return Object.keys(o).find(n => String(o[n]) === c) || ("č. " + c); }
function shortName(n){ const p = String(n).split(" "); return p.length > 1 ? `${p[0]} ${p[1][0]}.` : n; }
function surname(n){ return String(n).split(" ")[0]; }
function meName(){ return typeof O.meName === "function" ? O.meName() : O.meName || nameOf(O.me); }

/* ---------- oprávnění ---------- */
function testeri(){ return ((S.set && S.set.testeri) || []).map(String); }
function allowedNo(c){ return !!S.set && (S.set.vsem === true || testeri().includes(String(c))); }
function allowedMe(){ return !!O.isAdmin || allowedNo(O.me); }

/* ---------- vlákna ---------- */
const dmId = (a, b) => { const x = [String(a), String(b)].sort(); return `dm_${x[0]}_${x[1]}`; };
function thread(id){ return id === "vsichni" ? S.vsichni : S.threads[id] || null; }
function hState(t){ // stav vlákna hlídky
  const n = now();
  if (n < ms(t.zobrazitOd)) return "skryte";
  if (n >= ms(t.archivOd)) return "archiv";
  if (n < ms(t.start)) return "brzy";
  if (n < ms(t.konec)) return "probiha";
  return "skoncila";
}
function unreadOf(t){ if (!t) return 0; return Math.max(0, (t.pocet || 0) - ((t.videno || {})[O.me] || 0)); }
function isMuted(t){ return !!(t && t.muted && t.muted[O.me]); }
function visibleThreads(){
  const out = [];
  Object.entries(S.threads).forEach(([id, t]) => {
    if (t.typ === "hlidka"){ const st = hState(t); if (st === "skryte" || st === "archiv") return; }
    out.push([id, t]);
  });
  if (S.vsichni) out.push(["vsichni", S.vsichni]);
  return out;
}
function badgeCount(){ return visibleThreads().reduce((s, [, t]) => s + (isMuted(t) ? 0 : unreadOf(t)), 0) + pkTurnCount() + (PK_ON() ? ldoTurnCount() + hgTurnCount("px") + hgTurnCount("sh") + hgTurnCount("sd") : 0); }
function titleOf(id, t){
  if (id === "vsichni") return "Zpráva všem";
  if (!t && id.startsWith("dm_")) return nameOf(id.split("_").slice(1).find(c => c !== String(O.me)));
  if (t && t.typ === "dm") return nameOf((t.clenove || []).map(String).find(c => c !== String(O.me)) || O.me);
  if (t && t.typ === "hlidka") return hTitle(t);
  return "Chat";
}
function hTitle(t, short){
  const [y, m, d] = String(t.datum).split("-").map(Number), dt = new Date(y, m - 1, d);
  return `${t.kind === "N" ? "Noční" : "Denní"} · ${(short ? DOW_S : DOW_F)[dt.getDay()]} ${d}. ${m}.`;
}
function hTimes(t){
  const a = new Date(ms(t.start)), b = new Date(ms(t.konec));
  return `${a.getHours()}:00 – ${b.getDate() !== a.getDate() ? DOW_S[b.getDay()] + " " : ""}${b.getHours()}:00`;
}
// průběh služby (jako na hlavní časové ose): pruh + Uběhlo / Zbývá; obnovuje se každou půlminutu
function durTxt(x){ const m = Math.max(0, Math.round(x / 6e4)), h = Math.floor(m / 60); return h ? `${h} h ${m % 60} min` : `${m % 60} min`; }
function progHTML(t){
  if (!t || t.typ !== "hlidka" || hState(t) !== "probiha") return "";
  return `<span class="ch-prog" data-s="${ms(t.start)}" data-e="${ms(t.konec)}">${progInner(ms(t.start), ms(t.konec))}</span>`;
}
function progInner(s, e){
  const tot = e - s, done = Math.min(tot, Math.max(0, now() - s));
  return `<span class="ch-pb"><i style="width:${(done / tot * 100).toFixed(1)}%"></i></span><span class="ch-pl"><span>Uběhlo <b>${durTxt(done)}</b></span><span>Zbývá <b>${durTxt(tot - done)}</b></span></span>`;
}
function tickProg(){
  let ended = false;
  document.querySelectorAll(".ch-prog[data-s]").forEach(el => { const s = +el.dataset.s, e = +el.dataset.e; if (now() >= e) ended = true; el.innerHTML = progInner(s, e); });
  if (ended && S && S.open){ renderList(); if (S.view === "thread" || S.two) renderHead(); }
}
function hMembers(t, full){
  const st = (t.stala || []).map(String);
  const list = (t.clenove || []).map(String).sort((a, b) => (st.includes(b) - st.includes(a)) || nameOf(a).localeCompare(nameOf(b), "cs"));
  return list.map(c => `<span class="${st.includes(c) ? "ch-st" : ""}${c === String(O.me) ? " ch-me" : ""}">${esc(full ? nameOf(c) : shortName(nameOf(c)))}</span>`).join("");
}

/* ---------- formát času ---------- */
const hm = t => { const d = new Date(t); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
function dayLabel(t){
  const d = new Date(t), today = new Date(now()); today.setHours(0,0,0,0);
  const x = new Date(d); x.setHours(0,0,0,0);
  const diff = Math.round((today - x) / DAY);
  if (diff === 0) return "Dnes";
  if (diff === 1) return "Včera";
  return `${DOW_F[d.getDay()]} ${d.getDate()}. ${d.getMonth() + 1}.${d.getFullYear() !== today.getFullYear() ? " " + d.getFullYear() : ""}`;
}
function whenShort(t){
  if (!t) return "";
  const d = new Date(t), today = new Date(now());
  if (d.toDateString() === today.toDateString()) return hm(t);
  const diff = (new Date(today).setHours(0,0,0,0) - new Date(d).setHours(0,0,0,0)) / DAY;
  if (diff === 1) return "včera";
  if (diff < 7) return DOW_S[d.getDay()];
  return `${d.getDate()}. ${d.getMonth() + 1}.`;
}
function linkify(t){
  return esc(t).replace(/(https?:\/\/[^\s<]+)/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`).replace(/\n/g, "<br>");
}

/* ---------- styl ---------- */
const STYLE = `
.ch-root{position:fixed;inset:0;z-index:60;display:flex;background:var(--paper,var(--bg,#E6EAE4));color:var(--ink,#1D2A4D);font-family:var(--f-body,sans-serif);font-size:15px}
.ch-root[hidden],.ch-root [hidden]{display:none!important}
.ch-root.desk{left:var(--ch-left,0px);box-shadow:-8px 0 30px rgba(0,0,0,.18)}
.ch-root *{box-sizing:border-box}
.ch-root,.ch-root *,.ch-sheet,.ch-sheet *,.ch-view,.ch-view *{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}
.ch-root textarea,.ch-root input{-webkit-user-select:text;user-select:text;-webkit-touch-callout:default}
.ch-root button{font:inherit;color:inherit;cursor:pointer}
.ch-pane{display:flex;flex-direction:column;min-width:0;min-height:0;flex:1}
.ch-list{overflow-y:auto;padding:calc(env(safe-area-inset-top,0px) + 14px) 14px calc(env(safe-area-inset-bottom,0px) + 90px)}
.ch-root.two .ch-list{flex:0 0 380px;border-right:1.5px solid var(--line,#DDE1E7);padding-bottom:24px}
.ch-root:not(.two).in-thread .ch-list{display:none}
.ch-root:not(.two):not(.in-thread) .ch-thread{display:none}
.ch-root.two .ch-back{display:none}
.ch-root.two .ch-th .ch-x{display:none}
.ch-h{display:flex;align-items:center;gap:10px;margin:0 0 12px}
.ch-h h2{font-family:var(--f-cond,sans-serif);font-weight:700;font-size:30px;margin:0;flex:1;line-height:1}
.ch-root .ch-x{width:40px;height:40px;border-radius:50%;border:0;background:var(--ink,#1D2A4D);color:var(--paper,#fff);font-size:19px;display:flex;align-items:center;justify-content:center;padding:0}
.ch-root:not(.desk) .ch-list > .ch-h .ch-x{position:fixed;right:24px;bottom:calc(env(safe-area-inset-bottom,0px) + 16px);width:48px;height:48px;font-size:21px;box-shadow:0 6px 18px rgba(0,0,0,.3);z-index:2}
.ch-test{font-size:13px;line-height:1.35;background:rgba(242,228,67,.35);border:1px dashed #B9A21E;border-radius:10px;padding:8px 10px;margin:0 0 12px}
.ch-sec{font-family:var(--f-cond,sans-serif);font-weight:700;font-size:18px;margin:16px 2px 8px;display:flex;align-items:center;justify-content:space-between}
.ch-sec button{font-family:var(--f-body,sans-serif);font-size:13px;font-weight:600;border:1.5px solid var(--ink,#1D2A4D);background:transparent;border-radius:8px;padding:4px 10px}
.ch-row{display:flex;align-items:center;gap:12px;width:100%;text-align:left;border:0;background:var(--sheet,#FAFBF7);border-radius:12px;padding:10px 12px;margin:0 0 6px;box-shadow:0 1px 0 rgba(0,0,0,.05)}
.ch-row:hover{outline:1.5px solid var(--ink2,#5A6480)}
.ch-row.on{outline:2.5px solid var(--ink,#1D2A4D)}
.ch-av{flex:none;width:40px;height:40px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-family:var(--f-cond,sans-serif);font-weight:700;font-size:16px;background:var(--ink,#1D2A4D);color:var(--paper,#fff)}
.ch-av.all{background:#2E7D4F;color:#fff}
.ch-sheet .ch-mehead{display:flex;align-items:center;gap:12px;margin:2px 4px 10px;font-size:17px}
.ch-sheet .ch-mehead .ch-av{width:52px;height:52px;font-size:19px}
.ch-me-av{display:inline-flex;cursor:pointer;flex:none}
.ch-me-av .ch-av{width:34px;height:34px;font-size:13px}
.ch-av.img{background:#fff center/cover no-repeat;color:transparent;box-shadow:0 0 0 1px rgba(127,127,127,.25)}
.ch-adm .ch-fg{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:10px;margin-top:8px}
.ch-adm .ch-fg>div{display:flex;flex-direction:column;align-items:center;gap:4px;text-align:center;font-size:12px;line-height:1.2;position:relative}
.ch-adm .ch-fg .ch-av{width:56px;height:56px;font-size:20px;border:0;padding:0;cursor:pointer}
.ch-adm .ch-fg .ch-fx{position:absolute;top:-4px;right:calc(50% - 36px);width:22px;height:22px;border-radius:50%;border:0;background:#C0392B;color:#fff;font-size:13px;line-height:22px;padding:0;cursor:pointer}
.ch-rb{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.ch-rt{display:flex;align-items:baseline;gap:8px}
.ch-rt b{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:700}
.ch-rt small{color:var(--ink2,#5A6480);font-size:12px;flex:none}
.ch-rl{display:flex;align-items:center;gap:8px;color:var(--ink2,#5A6480);font-size:13.5px}
.ch-rl span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ch-un{flex:none;min-width:20px;height:20px;border-radius:999px;background:#D04848;color:#fff;font-size:12px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;padding:0 6px}
.ch-un.mut{background:#9AA1B0}
.ch-mute{font-size:12px;opacity:.7}
.ch-ind{flex:none;display:inline-flex;opacity:.7;font-style:normal}
.ch-hc .ch-ind{opacity:.85}
.ch-row.pinned{box-shadow:inset 3px 0 0 #E2C33A,0 1px 0 rgba(0,0,0,.05)}
.ch-row.hold,.ch-hc.hold{transform:scale(.98);transition:transform .2s}
.ch-hc{display:block;width:100%;text-align:left;border:2px solid var(--day-line,var(--dayBd,#E2C33A));background:var(--dayBg,var(--day,#FBEFB8));color:var(--ink,#1D2A4D);border-radius:14px;padding:10px 12px;margin:0 0 8px}
.ch-hc.N{background:var(--night,#4B3F9E);border-color:var(--night-line,#6C61C4);color:#fff}
.ch-hc.on{outline:3px solid var(--ink,#1D2A4D);outline-offset:1px}
.ch-hc .ch-rt b{font-family:var(--f-cond,sans-serif);font-size:19px}
.ch-hc .ch-rl{color:inherit;opacity:.85}
.ch-prog{display:block;margin:7px 0 6px}
.ch-pb{display:block;height:7px;border-radius:4px;background:rgba(29,42,77,.14);overflow:hidden}
.ch-pb i{display:block;height:100%;border-radius:4px;background:var(--ink,#1D2A4D)}
.ch-hc.N .ch-pb,.ch-th.N .ch-pb{background:rgba(255,255,255,.18)}
.ch-hc.N .ch-pb i,.ch-th.N .ch-pb i{background:#8FB0FF}
.ch-pl{display:flex;justify-content:space-between;font-size:12.5px;margin-top:3px;opacity:.85}
.ch-th{flex-wrap:wrap}
.ch-thp{flex:0 0 100%;padding:0 6px}
.ch-thp .ch-prog{margin:2px 0 0}
.ch-hst{font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;padding:2px 7px;border-radius:6px;background:rgba(0,0,0,.12);flex:none}
.ch-hst.probiha{background:#1E63C6;color:#fff}
.ch-mem{display:flex;flex-wrap:wrap;gap:3px 8px;font-size:13px;margin:4px 0 2px}
.ch-mem .ch-st{background:#2E7D4F;color:#fff;border-radius:4px;padding:0 5px;font-weight:600}
.ch-mem .ch-me{text-decoration:underline;text-underline-offset:2px;font-weight:700}
.ch-arch{width:100%;border:1.5px dashed var(--ink2,#5A6480);background:transparent;border-radius:12px;padding:10px;margin-top:14px;font-weight:600}
.ch-empty{color:var(--ink2,#5A6480);font-size:14px;margin:4px 2px 10px}
.ch-pick{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.ch-pick button{border:1.5px solid var(--line,#B9C0B4);background:var(--sheet,#fff);border-radius:10px;padding:9px 10px;text-align:center;font-weight:600}
/* vlákno */
.ch-thread{background:var(--paper,var(--bg,#E6EAE4));position:relative}
.ch-th{display:flex;align-items:center;gap:8px;padding:calc(env(safe-area-inset-top,0px) + 10px) 10px 10px;background:var(--sheet,#FAFBF7);border-bottom:1.5px solid var(--line,#DDE1E7)}
.ch-th.D{background:var(--dayBg,var(--day,#FBEFB8))}
.ch-th.N{background:var(--night,#4B3F9E);color:#fff}
.ch-tb{flex:1;min-width:0;text-align:center}
.ch-tb.av{display:flex;align-items:center;justify-content:center;gap:8px;text-align:left}
.ch-tb.av>span:last-child{min-width:0}
/* jméno hned za šipkou zpět – co nejvíc místa pro jméno a stav */
.ch-th .ch-side{min-width:0}
.ch-th .ch-tb,.ch-th .ch-tb.av{text-align:left;justify-content:flex-start;padding-left:2px}
.ch-tb .ch-av{width:34px;height:34px;font-size:13px}
.ch-root.two .ch-tb.av{justify-content:flex-start}
.ch-pick button{display:flex;align-items:center;gap:10px}
.ch-pick button>span:last-child{flex:1;text-align:center;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ch-pick .ch-av{width:34px;height:34px;font-size:13px}
.ch-sheet .ch-act .ch-av{width:28px;height:28px;font-size:11px}
.ch-side{flex:0 0 auto;min-width:92px;display:flex;gap:8px;align-items:center}
.ch-side.r{justify-content:flex-end}
.ch-root.two .ch-side.l{display:none}
.ch-root.two .ch-tb{text-align:left}
.ch-tb b{display:block;font-family:var(--f-cond,sans-serif);font-size:21px;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ch-tb small#chPeer.on{color:#2E9E5B;opacity:1;font-weight:600}
.ch-th.N .ch-tb small#chPeer.on{color:#9BE7B5}
.ch-tb small{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;font-size:12.5px;line-height:1.25;opacity:.8;overflow:hidden}
.ch-root .ch-ib{flex:none;width:42px;height:42px;border-radius:50%;border:1.5px solid currentColor;background:transparent;color:inherit;display:flex;align-items:center;justify-content:center;padding:0}
.ch-root .ch-ib.on{background:var(--ink,#1D2A4D);border-color:var(--ink,#1D2A4D);color:var(--paper,#fff)}
.ch-th.N .ch-ib.on{background:#fff;border-color:#fff;color:var(--night,#4B3F9E)}
.ch-root .ch-back{flex:none;width:46px;height:46px;border-radius:50%;border:2px solid currentColor;background:transparent;color:inherit;display:flex;align-items:center;justify-content:center;padding:0}
.ch-pin{display:flex;align-items:center;gap:8px;padding:7px 12px;background:var(--sheet,#FAFBF7);border-bottom:1px solid var(--line,#DDE1E7);font-size:13.5px}
.ch-pin button{border:0;background:transparent;padding:0;text-align:left;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ch-pin .ch-unpin{flex:none;font-size:16px;opacity:.6}
.ch-search{display:flex;gap:8px;align-items:center;padding:7px 10px;background:var(--sheet,#FAFBF7);border-bottom:1px solid var(--line,#DDE1E7)}
.ch-search input{flex:1;min-width:0;border:1.5px solid var(--line,#B9C0B4);border-radius:8px;padding:7px 10px;background:var(--paper,#fff);color:inherit;font:inherit}
.ch-search small{color:var(--ink2,#5A6480);white-space:nowrap}
.ch-msgs{flex:1;overflow-y:auto;padding:12px 12px 6px;display:flex;flex-direction:column;gap:3px;overscroll-behavior:contain}
.ch-day{align-self:center;font-size:12px;font-weight:600;color:var(--ink2,#5A6480);background:var(--sheet,#FAFBF7);border-radius:999px;padding:3px 10px;margin:10px 0 6px}
.ch-m{max-width:min(78%,520px);align-self:flex-start;position:relative;display:flex;flex-direction:column;align-items:flex-start;margin-top:2px;-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}
.ch-m.mine{align-self:flex-end;align-items:flex-end}
.ch-m .ch-who{font-size:12px;font-weight:700;color:var(--ink2,#5A6480);margin:6px 10px 2px}
.ch-bub{background:var(--sheet,#FFFFFF);border-radius:16px 16px 16px 5px;padding:7px 11px 6px;line-height:1.38;word-wrap:break-word;overflow-wrap:anywhere;box-shadow:0 1px 0 rgba(0,0,0,.06);min-width:60px}
.ch-m.mine .ch-bub{background:var(--ink,#1D2A4D);color:var(--paper,#fff);border-radius:16px 16px 5px 16px}
.ch-m.mine .ch-bub a{color:inherit}
.ch-bub img{display:block;max-width:100%;max-height:320px;border-radius:10px;margin:2px 0 4px;cursor:zoom-in}
.ch-grid{display:grid;grid-template-columns:1fr 1fr;gap:3px;width:min(280px,64vw);margin:2px 0 5px;border-radius:10px;overflow:hidden}
.ch-grid button{position:relative;display:block;padding:0;border:0;aspect-ratio:1/1;background:#000;cursor:zoom-in}
.ch-grid.n3 button:first-child{grid-column:span 2;aspect-ratio:2/1}
.ch-bub .ch-grid img{width:100%;height:100%;max-height:none;object-fit:cover;display:block;margin:0;border-radius:0}
.ch-grid .more{position:absolute;inset:0;background:rgba(0,0,0,.5);color:#fff;font-size:26px;font-weight:700;display:flex;align-items:center;justify-content:center}
.ch-view .ch-vx,.ch-view .ch-vb{position:absolute;width:48px;height:48px;border-radius:50%;border:2px solid rgba(255,255,255,.8);background:rgba(0,0,0,.35);color:#fff;display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer}
.ch-view .ch-vx{top:calc(env(safe-area-inset-top,0px) + 12px);right:14px}
.ch-view .ch-vb{top:50%;transform:translateY(-50%)}
.ch-view .ch-vb.l{left:12px}.ch-view .ch-vb.r{right:12px}
.ch-view .ch-vb:disabled{opacity:.25;cursor:default}
.ch-view .ch-vn{position:absolute;bottom:calc(env(safe-area-inset-bottom,0px) + 18px);left:0;right:0;text-align:center;color:#fff;font-weight:600;font-size:15px}
.ch-bub .ch-del{font-style:italic;opacity:.65}
.ch-meta{display:flex;justify-content:flex-end;gap:6px;font-size:11px;opacity:.65;margin-top:2px}
.ch-q{display:block;width:100%;text-align:left;border:0;border-left:3px solid #E2C33A;background:rgba(0,0,0,.07);border-radius:6px;padding:4px 8px;margin:2px 0 5px;font-size:13px;line-height:1.3;color:inherit}
.ch-m.mine .ch-q{background:rgba(255,255,255,.14)}
.ch-q b{display:block;font-size:12px}
.ch-fwd{display:flex;align-items:center;gap:4px;font-size:12px;font-style:italic;opacity:.75;margin:0 0 4px}
.ch-fwd .ch-ico{flex:none}
.ch-sheet .ch-fl{max-height:min(60vh,520px);overflow-y:auto;-webkit-overflow-scrolling:touch;margin:0 -4px;padding:0 4px}
.ch-sheet h3{margin:2px 4px 10px;font-size:17px}
.ch-sheet .ch-fs{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;opacity:.6;margin:10px 4px 4px}
.ch-sheet .ch-act small{display:block;font-weight:400;font-size:12px;opacity:.7}
.ch-toast{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom,0px) + 120px);z-index:80;background:#1D2A4D;color:#fff;border-radius:22px;padding:10px 16px;font-size:14px;font-weight:600;box-shadow:0 6px 20px rgba(0,0,0,.3);display:flex;gap:12px;align-items:center;max-width:92vw;border:0}
.ch-toast u{color:#E2C33A;text-decoration:none}
.ch-view .ch-vs{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom,0px) + 52px);z-index:2;display:flex;align-items:center;gap:8px;border:2px solid rgba(255,255,255,.8);background:rgba(0,0,0,.45);color:#fff;border-radius:24px;padding:10px 20px;font-size:16px;font-weight:600;cursor:pointer}
.ch-rx{display:flex;flex-wrap:wrap;gap:4px;margin:3px 4px 0}
.ch-rx button{border:1.5px solid var(--line,#B9C0B4);background:var(--sheet,#fff);border-radius:999px;padding:1px 7px;font-size:13px}
.ch-rx button.my{border-color:var(--ink,#1D2A4D);background:rgba(242,228,67,.45)}
.ch-seen{font-size:11.5px;color:var(--ink2,#5A6480);margin:2px 6px 4px;align-self:flex-end}
.ch-typing{font-size:12.5px;color:var(--ink2,#5A6480);font-style:italic;padding:0 14px 4px;min-height:18px}
.ch-m.flash .ch-bub{outline:3px solid #E2C33A}
.ch-m.hit .ch-bub{outline:2.5px solid #1E63C6}
.ch-more{position:absolute;top:50%;transform:translateY(-50%);right:-34px;width:28px;height:28px;border-radius:50%;border:0;background:transparent;opacity:0;font-size:18px;padding:0}
.ch-m.mine .ch-more{right:auto;left:-34px}
.ch-m:hover .ch-more{opacity:.6}
@media (hover:none){.ch-more{display:none}}
.ch-stage{display:flex;gap:8px;overflow-x:auto;padding:6px 2px 4px;-webkit-overflow-scrolling:touch}
.ch-sth{position:relative;flex:none;width:68px;height:68px;border-radius:10px;overflow:visible}
.ch-sth img{width:68px;height:68px;object-fit:cover;border-radius:10px;display:block}
.ch-sth button{position:absolute;top:-6px;right:-6px;width:24px;height:24px;border-radius:50%;border:2px solid var(--sheet,#fff);background:#1D2A4D;color:#fff;font-size:12px;line-height:20px;padding:0;cursor:pointer}
.ch-stadd{flex:none;width:68px;height:68px;border-radius:10px;border:2px dashed var(--line,#B9C0B4);background:transparent;color:inherit;display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer}
.ch-stinfo{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;opacity:.8;margin:0 2px 6px}
.ch-stinfo button{border:0;background:transparent;color:#C0392B;font-weight:600;font-size:13px;padding:2px 4px;cursor:pointer}
.ch-down{position:absolute;right:14px;z-index:5;width:46px;height:46px;border-radius:50%;border:1.5px solid var(--line,#DDE1E7);background:var(--sheet,#fff);color:var(--ink,#1D2A4D);box-shadow:0 4px 14px rgba(0,0,0,.22);display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer}
.ch-down[hidden]{display:none}
.ch-down i{position:absolute;top:-6px;right:-4px;min-width:20px;height:20px;border-radius:10px;background:#D04848;color:#fff;font-style:normal;font-size:11.5px;font-weight:700;line-height:20px;padding:0 5px;text-align:center}
.ch-down i[hidden]{display:none}
.ch-in{padding:8px 10px calc(env(safe-area-inset-bottom,0px) + 8px);background:var(--sheet,#FAFBF7);border-top:1.5px solid var(--line,#DDE1E7)}
.ch-bar{display:flex;align-items:center;gap:8px;font-size:13px;background:rgba(0,0,0,.05);border-left:3px solid #E2C33A;border-radius:6px;padding:5px 8px;margin:0 0 7px}
.ch-bar .ch-ico,.ch-pin .ch-ico{vertical-align:-3px;flex:none}
.ch-bar span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ch-bar button{border:0;background:transparent;font-size:16px;padding:0 4px}
.ch-row2{display:flex;align-items:flex-end;gap:8px}
.ch-row2 textarea::-webkit-scrollbar{width:0;height:0}
.ch-row2 textarea{overflow-y:hidden;scrollbar-width:none;flex:1;min-width:0;resize:none;border:1.5px solid var(--line,#B9C0B4);border-radius:18px;padding:9px 14px;background:var(--paper,#fff);color:inherit;font:inherit;font-size:16px;line-height:1.3;max-height:140px}
.ch-send,.ch-photo{flex:none;width:42px;height:42px;border-radius:50%;border:0;display:flex;align-items:center;justify-content:center;padding:0}
.ch-root .ch-send{background:var(--ink,#1D2A4D);color:var(--paper,#fff)}
.ch-photo{background:transparent;border:1.5px solid var(--ink,#1D2A4D)}
.ch-root.kb .ch-in{padding-bottom:6px}
.ch-ro{text-align:center;font-size:13.5px;color:var(--ink2,#5A6480);padding:4px 0}
.ch-none{flex:1;display:flex;align-items:center;justify-content:center;color:var(--ink2,#5A6480);padding:20px;text-align:center}
.ch-err{color:#B83A3A;font-size:13px;margin:0 0 6px}
/* nabídka u zprávy a prohlížeč fotek */
.ch-sheet{position:fixed;inset:0;z-index:70;background:rgba(10,14,25,.45);display:flex;align-items:flex-end;justify-content:center}
.ch-sheet>div{width:min(460px,100%);background:var(--sheet,#fff);color:var(--ink,#1D2A4D);border-radius:18px 18px 0 0;padding:14px 14px calc(env(safe-area-inset-bottom,0px) + 14px)}
.ch-root.desk ~ .ch-sheet{align-items:center}
.ch-root.desk ~ .ch-sheet>div{border-radius:18px}
.ch-sheet .ch-emo{display:flex;justify-content:space-between;margin:0 0 10px}
.ch-sheet .ch-emo button{font-size:26px;border:0;background:transparent;width:46px;height:46px;border-radius:50%}
.ch-sheet .ch-emo button.my{background:rgba(242,228,67,.55)}
.ch-sheet .ch-act .ch-ico{flex:none}
.ch-sheet .ch-act{display:flex;align-items:center;gap:14px;width:100%;text-align:left;border:0;border-top:1px solid var(--line,#DDE1E7);background:transparent;padding:13px 6px;font-size:16px;font-weight:600;color:inherit}
.ch-sheet .ch-act.red{color:#C03A3A}
.ch-view{position:fixed;inset:0;z-index:75;background:#000;display:flex;align-items:center;justify-content:center;padding:20px;touch-action:none;overflow:hidden;overscroll-behavior:contain}
.ch-view img{max-width:100%;max-height:100%;border-radius:6px;transform-origin:center center;will-change:transform;-webkit-user-drag:none}
.ch-view .ch-vx,.ch-view .ch-vb,.ch-view .ch-vn{z-index:2}
/* piškvorky */
.ch-m.pk .ch-bub,.ch-m.pk.mine .ch-bub{background:var(--sheet,#fff);color:var(--ink,#1D2A4D);border:2px solid var(--ink,#1D2A4D);border-radius:16px;padding:10px 12px;width:min(270px,70vw)}
.pk-card b{display:flex;align-items:center;gap:6px;font-size:15px;margin-bottom:6px}
.pk-card small{display:block;color:var(--ink2,#5A6480);font-size:12.5px;line-height:1.35;margin:6px 0 8px}
.pk-card small .hot{color:#2E9E5B;font-weight:700}
.ch-root .pk-go,.pk-go{display:block;width:100%;border:0;border-radius:10px;background:var(--ink,#1D2A4D);color:var(--paper,#fff);font-weight:600;padding:9px}
.pk-mini{display:grid;grid-template-columns:repeat(15,1fr);gap:1px;background:#C9CED8;border:1px solid #C9CED8;border-radius:6px;overflow:hidden}
.pk-mini i{aspect-ratio:1;background:#fff;position:relative}
.pk-mini i.X::after,.pk-mini i.O::after{content:"";position:absolute;inset:22%;border-radius:50%}
.pk-mini i.X::after{inset:8%;border-radius:0;background:linear-gradient(45deg,transparent 40%,#1D2A4D 40% 60%,transparent 60%),linear-gradient(-45deg,transparent 40%,#1D2A4D 40% 60%,transparent 60%)}
.pk-mini i.O::after{border:1.6px solid #D04848}
.pk-mini i.l{background:#FFF3B0}.pk-mini i.w{background:#CDEFD8}
.ch-root .pk-hub{position:relative;flex:none;width:46px;height:46px;border-radius:50%;background:#F2D24A;border:2px solid #C9A90F;color:#1D2A4D;display:flex;align-items:center;justify-content:center;padding:0}
.pk-hub i{position:absolute;top:-4px;right:-4px;min-width:20px;height:20px;border-radius:10px;background:#D04848;color:#fff;font-style:normal;font-size:12px;font-weight:700;line-height:20px;padding:0 5px}
.pk-stat{background:var(--sheet,#FAFBF7);border-radius:14px;padding:10px 12px;margin:0 0 6px}
.pk-big{display:grid;grid-template-columns:repeat(4,1fr);text-align:center;gap:4px;margin:0 0 6px}
.pk-big span{font-size:12px;color:var(--ink2,#5A6480)}
.pk-big b{display:block;font-family:var(--f-cond,sans-serif);font-size:28px;color:var(--ink,#1D2A4D);line-height:1.1}
.pk-big .v b{color:#2E9E5B}.pk-big .p b{color:#D04848}
.pk-sr{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 0;border-top:1px solid var(--line,#DDE1E7);font-size:14.5px}
.pk-sr:first-child{border-top:0}
.pk-sr>span:first-child{display:flex;align-items:center;gap:8px;min-width:0}
.pk-sr .ch-av{width:28px;height:28px;font-size:11px}
.pk-sv{color:#2E9E5B}.pk-sp{color:#D04848}
.pk-hist{background:var(--sheet,#FAFBF7);border-radius:14px;padding:2px 12px;margin:0 0 20px}
.ch-root .pk-h,.pk-h{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;border:0;border-top:1px solid var(--line,#DDE1E7);background:transparent;padding:9px 0;text-align:left;font-size:14.5px;color:inherit}
.pk-h:first-child{border-top:0}
.pk-h small{display:block;color:var(--ink2,#5A6480);font-size:12.5px}
.pk-h i{font-style:normal;font-weight:700;font-size:13px;padding:3px 8px;border-radius:8px;flex:none}
.pk-h .r-v{background:rgba(46,158,91,.16);color:#2E9E5B}.pk-h .r-p{background:rgba(208,72,72,.14);color:#D04848}.pk-h .r-r{background:rgba(127,127,127,.15)}
.pk-ic{display:inline-flex;width:30px;height:30px;border-radius:50%;background:#F2D24A;border:1.5px solid #C9A90F;align-items:center;justify-content:center}
.pk-box{background:var(--sheet,#FAFBF7);border:2px solid var(--ink,#1D2A4D);border-radius:14px;padding:8px 12px 12px;margin:0 0 6px}
.pk-row{display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;border:0;border-bottom:1px solid var(--line,#DDE1E7);background:transparent;padding:9px 2px;font-size:14px;text-align:left}
.pk-row em{font-style:normal;font-weight:700;color:#2E9E5B}.pk-row small{color:var(--ink2,#5A6480);font-size:12.5px}
.pk-btns{display:flex;gap:8px;margin-top:10px}
.ch-root .pk-b,.pk-b{flex:1;border:1.5px solid var(--ink,#1D2A4D);border-radius:10px;background:var(--ink,#1D2A4D);color:var(--paper,#fff);font:inherit;font-weight:600;padding:10px 8px;cursor:pointer}
.ch-root .pk-b.sec,.pk-b.sec{background:transparent;color:var(--ink,#1D2A4D)}
.pk-b:disabled{opacity:.4;cursor:default}
.ch-root .ch-ib.pk{background:#F2D24A;border-color:#C9A90F;color:#1D2A4D}
.pk-ov{position:fixed;inset:0;z-index:72;background:var(--paper,#E6EAE4);color:var(--ink,#1D2A4D);overflow-y:auto;-webkit-overflow-scrolling:touch;font-family:var(--f-body,inherit)}
.pk-ov,.pk-ov *{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}
.pk-in{max-width:560px;margin:0 auto;padding:calc(env(safe-area-inset-top,0px) + 10px) 8px calc(env(safe-area-inset-bottom,0px) + 16px)}
.pk-top{display:flex;align-items:center;gap:10px;padding:0 4px 8px}
.pk-top b{flex:1;font-family:var(--f-cond,sans-serif);font-size:24px}
.pk-n{color:var(--ink2,#5A6480);font-size:13px}
.pk-back{width:44px;height:44px;border-radius:50%;border:2px solid currentColor;background:transparent;color:inherit;font-size:24px;line-height:1;padding:0 0 3px;cursor:pointer}
.pk-pl{display:flex;justify-content:space-between;gap:8px;padding:0 4px}
.pk-p{display:flex;align-items:center;gap:7px;font-weight:700;padding:6px 10px;border-radius:10px;border:2px solid transparent;font-size:15px}
.pk-p.on{border-color:#2E9E5B;background:rgba(46,158,91,.13)}
.pk-p .X,.pk-p .O{font-size:19px;font-weight:800}
.pk-st{font-family:var(--f-cond,sans-serif);font-weight:600;font-size:24px;text-align:center;margin:6px 0 8px}
.pk-st.win{color:#2E9E5B}
.pk-board{position:relative;display:grid;grid-template-columns:repeat(15,1fr);background:#fff;border:2px solid #1D2A4D;border-radius:8px;overflow:hidden;touch-action:manipulation}
.pk-c{aspect-ratio:1;border:0;border-right:1px solid #DDE1E7;border-bottom:1px solid #DDE1E7;background:#fff;padding:0;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:clamp(13px,4.6vw,24px);line-height:1;cursor:default}
.pk-board.can .pk-c:empty{cursor:pointer}
.pk-line{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible}
.pk-line line{stroke:#C0392B;stroke-width:.2;stroke-linecap:round;opacity:.85}
.pk-line.won line{stroke:#E8B923;opacity:1;filter:drop-shadow(0 0 .15px #F2CF4A)}
.pk-line.anim line{stroke-dasharray:1;stroke-dashoffset:1;animation:pkLine .6s .15s ease-out forwards}
@keyframes pkLine{to{stroke-dashoffset:0}}
.pk-board.cel .pk-c.win{animation:pkWinP 1.1s ease-in-out 3}
@keyframes pkWinP{50%{background:#F7DC74}}
.pk-cel{position:fixed;inset:0;z-index:90;display:flex;align-items:center;justify-content:center;background:rgba(10,14,26,.55);animation:pkCelIn .3s .75s both;cursor:pointer}
.pk-cel.off{opacity:0;transition:opacity .4s}
.pk-cel-in{position:relative;display:flex;flex-direction:column;align-items:center;color:#F2CF4A;animation:pkPop .55s .8s cubic-bezier(.2,1.6,.4,1) both}
.pk-tro{width:96px;height:96px;filter:drop-shadow(0 4px 14px rgba(0,0,0,.5))}
.pk-cel-in b{font-family:var(--f-cond,inherit);font-size:36px;font-weight:800;text-shadow:0 3px 14px rgba(0,0,0,.6);margin-top:4px}
.pk-rays{position:absolute;left:50%;top:48px;width:0;height:0;animation:pkSpin 6s linear infinite}
.pk-rays i{position:absolute;left:-2px;top:0;width:4px;height:44px;margin-top:-118px;border-radius:2px;background:#F2CF4A;opacity:.45;transform-origin:2px 118px}
@keyframes pkCelIn{from{opacity:0}}
@keyframes pkPop{from{transform:scale(0)}}
@keyframes pkSpin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.pk-cel,.pk-cel-in,.pk-rays,.pk-line.anim line,.pk-board.cel .pk-c.win{animation:none}.pk-line.anim line{stroke-dashoffset:0}}
.pk-c .X,.pk-ov .X{color:#1D2A4D}.pk-c .O,.pk-ov .O{color:#D04848}
.pk-ov .pk-p .X{color:var(--ink,#1D2A4D)}
.pk-c.last{background:#FFF3B0}.pk-c.win{background:#CDEFD8}
.pk-c.sel{background:rgba(46,158,91,.22);box-shadow:inset 0 0 0 2px #2E9E5B}
.pk-c .ghost{opacity:.45}
.pk-cap{font-size:13px;color:var(--ink2,#5A6480);text-align:center;margin:8px 6px 0;line-height:1.5}
.pk-l{border:0;background:transparent;color:inherit;font:inherit;padding:2px 3px;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.pk-l.on{font-weight:700;color:var(--ink,#1D2A4D);text-decoration:none}
.pk-in .pk-btns{padding:0 4px;margin-top:12px}
/* hry – záložky a lodě */
.hub-tabs{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:0 0 4px}
.ch-root .hub-tabs button{border:1.5px solid var(--line,#DDE1E7);background:var(--sheet,#FAFBF7);border-radius:10px;padding:10px;font-weight:700;color:var(--ink,#1D2A4D)}
.ch-root .hub-tabs button[aria-selected="true"]{background:var(--ink,#1D2A4D);color:var(--paper,#fff);border-color:var(--ink,#1D2A4D)}
.ld-b{display:grid;grid-template-columns:16px 1fr;grid-template-rows:auto 1fr;gap:2px;max-width:440px;margin:0 auto;touch-action:manipulation}
.ld-cols{display:grid;grid-template-columns:repeat(10,1fr);font-size:10.5px;color:var(--ink2,#5A6480);text-align:center;padding:0 2px}
.ld-rows{display:grid;grid-template-rows:repeat(10,1fr);font-size:10.5px;color:var(--ink2,#5A6480);align-items:center;text-align:center;padding:2px 0}
.ld-g{display:grid;grid-template-columns:repeat(10,1fr);border:2px solid var(--ink,#1D2A4D);border-radius:6px;overflow:hidden;background:#DCEBF7}
.ld-c{aspect-ratio:1;border:0;border-right:1px solid #C9D9E8;border-bottom:1px solid #C9D9E8;background:#DCEBF7;padding:0;position:relative;cursor:pointer}

.ld-c.s{background:#4D5B7C}.ld-c.s.sel{background:#2E9E5B}
.ld-c.w{background:radial-gradient(circle,#7E93AE 0 16%,#DCEBF7 18%)}
.ld-c.h{background:#F4C9C9}.ld-c.h::after,.ld-c.k::after{content:"✕";position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:clamp(12px,3.6vw,18px);color:#D04848}
.ld-c.k{background:#D04848}.ld-c.k::after{color:#fff}
.ld-c.rev{background:repeating-linear-gradient(45deg,#4D5B7C55 0 3px,#DCEBF7 3px 6px)}
.ld-c.sel:not(.s){background:rgba(46,158,91,.3);box-shadow:inset 0 0 0 2px #2E9E5B}
.ld-c.last{box-shadow:inset 0 0 0 2px #E2C33A}
.ld-fleet{display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin:10px 0 0}
.pk-ov .ld-sh{display:flex;flex-direction:column;align-items:center;gap:4px;border:1.5px solid var(--line,#DDE1E7);background:var(--sheet,#FAFBF7);color:var(--ink,#1D2A4D);border-radius:10px;padding:6px 8px;cursor:pointer;font:inherit}
.ld-sh small{font-size:10.5px;color:var(--ink2,#5A6480)}
.pk-ov .ld-sh.on{border-color:#2E9E5B;box-shadow:0 0 0 2px rgba(46,158,91,.35)}
.ld-sh.done:not(.on){opacity:.4}
.ld-ico{display:grid;gap:2px}.ld-ico i{background:#4D5B7C;border-radius:2px}
.ld-sh.on .ld-ico i{background:#2E9E5B}
.ld-msg{min-height:20px;text-align:center;font-size:14px;margin:8px 6px 0;color:var(--ink,#1D2A4D)}
.ld-leg{display:flex;gap:12px;justify-content:center;font-size:12px;color:var(--ink2,#5A6480);margin:6px 0 0;flex-wrap:wrap}
.ld-leg span{display:flex;align-items:center;gap:4px}.ld-leg i{width:12px;height:12px;border-radius:2px;display:inline-block}
.ld-leg i.w{background:radial-gradient(circle,#7E93AE 0 30%,#DCEBF7 34%)}.ld-leg i.h{background:#F4C9C9}.ld-leg i.k{background:#D04848}.ld-leg i.rev{background:repeating-linear-gradient(45deg,#4D5B7C88 0 2px,#DCEBF7 2px 4px)}
.ld-me{display:flex;gap:12px;align-items:flex-start;margin:10px 6px 0;font-size:13.5px;line-height:1.5}
.ld-me span{color:var(--ink2,#5A6480)}
.ld-sm{display:grid;grid-template-columns:repeat(10,1fr);width:130px;flex:none;border:1.5px solid #1D2A4D;border-radius:5px;overflow:hidden;background:#fff}
.ld-sm i{aspect-ratio:1;background:#DCEBF7;border-right:1px solid #C9D9E8;border-bottom:1px solid #C9D9E8;position:relative}
.ld-sm i.s{background:#4D5B7C}.ld-sm i.w{background:radial-gradient(circle,#7E93AE 0 18%,#DCEBF7 22%)}
.ld-sm i.h{background:#8E3B47}.ld-sm i.k{background:#D04848}.ld-sm i.last{box-shadow:inset 0 0 0 1.5px #E2C33A}
.ld-sm.card{width:100%;max-width:190px}
.ch-sheet input,.ch-sheet textarea{-webkit-user-select:text;user-select:text}
.ch-sheet.pq{align-items:flex-start;padding-top:calc(env(safe-area-inset-top,0px) + 14px);overflow-y:auto}
.ch-sheet.pq>div{display:flex;flex-direction:column;gap:8px}
.ch-sheet.pq textarea,.ch-sheet.pq input[type=text]{font:inherit;font-size:16px;border:1.5px solid var(--line,#C9CED8);border-radius:10px;padding:9px 11px;background:var(--paper,#fff);color:var(--ink,#1D2A4D);width:100%;box-sizing:border-box;resize:none}
.pq-row{display:flex;gap:6px;align-items:center}
.pq-del{flex:none;width:36px;height:36px;border-radius:50%;border:1.5px solid var(--line,#C9CED8);background:transparent;color:inherit;font-size:14px}
.pq-add{align-self:flex-start;border:0;background:none;color:#1E63C6;font:inherit;font-weight:700;padding:4px 2px;cursor:pointer}
.pq-chk{display:flex;align-items:center;gap:8px;font-size:15px}
.pq-foto{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.pq-fb{display:inline-flex;align-items:center;gap:6px;padding:8px 12px;border-radius:10px;border:1.5px solid var(--line,#C9CED8);font-size:15px;font-weight:600;cursor:pointer}
.pq-fp{position:relative}
.pq-fp img{display:block;height:64px;max-width:120px;object-fit:cover;border-radius:10px}
.pq-fp button{position:absolute;top:-8px;right:-8px;width:24px;height:24px;border-radius:50%;border:0;background:#1D2A4D;color:#fff;font-size:12px;cursor:pointer}
.pq-img{display:block;width:100%;max-width:320px;max-height:260px;object-fit:cover;border-radius:12px;margin:0 0 8px;cursor:zoom-in}
.pq-chk input{width:20px;height:20px}
.pq-err{color:#D04848;font-weight:600;margin:0}
.pq-btns{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:4px}
.pq-b{font:inherit;font-weight:700;font-size:15px;border-radius:12px;padding:11px 8px;border:1.5px solid var(--ink,#1D2A4D);background:var(--ink,#1D2A4D);color:var(--paper,#fff);cursor:pointer}
.pq-b.sec{background:transparent;color:var(--ink,#1D2A4D)}
.ch-poll{display:flex;flex-direction:column;gap:6px;min-width:min(250px,62vw)}
.ch-sheet.adr h3{display:flex;align-items:center;gap:8px;margin:2px 0 4px}
.ch-sheet.adr h3 svg{color:#D9A400}
.adr-l{font-size:12.5px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;opacity:.7;margin-top:4px}
.adr-q{position:relative}
.adr-sug{position:absolute;left:0;right:0;top:100%;z-index:2;margin-top:4px;background:var(--sheet,#fff);border:1.5px solid var(--line,#C9CED8);border-radius:12px;overflow:hidden;box-shadow:0 10px 24px rgba(0,0,0,.25);max-height:260px;overflow-y:auto}
.adr-sug[hidden]{display:none}
.adr-sug button{display:block;width:100%;text-align:left;border:0;border-top:1px solid var(--line,#E2E5EA);background:none;color:inherit;font:inherit;padding:10px 12px;cursor:pointer}
.adr-sug button:first-child{border-top:0}
.adr-sug small{display:block;opacity:.65;font-size:12.5px}
.adr-row{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.adr-row>div{display:flex;flex-direction:column;gap:6px;min-width:0}
.hl-card{margin-top:14px;padding-top:12px;border-top:1px dashed rgba(127,127,127,.45);cursor:default}
.hl-h{display:flex;align-items:center;gap:8px;font-weight:800;font-size:14.5px;text-transform:uppercase;letter-spacing:.05em}
.hl-h em{font-style:normal;background:#D63031;color:#fff;border-radius:10px;padding:1px 8px;font-size:12px;letter-spacing:0;text-transform:none}
.hl-h em[hidden]{display:none}
.hl-h button{margin-left:auto;border:0;background:none;color:inherit;font:inherit;font-size:14px;font-weight:700;text-transform:none;letter-spacing:0;opacity:.85;cursor:pointer;padding:4px 0}
.hl-ms{display:flex;flex-direction:column;gap:7px;margin-top:8px}
.hl-m{max-width:88%;padding:7px 11px;border-radius:12px;background:rgba(0,0,0,.2);font-size:15px;line-height:1.35;overflow-wrap:anywhere}
.hl-m.mine{align-self:flex-end;background:rgba(255,255,255,.85);color:#151A26}
.hl-m.new{box-shadow:inset 3px 0 0 #F2CF4A}
.hl-m b{display:block;font-size:12.5px;opacity:.75;margin-bottom:1px}
.hl-m small{display:block;text-align:right;font-size:11.5px;opacity:.6}
.hl-m a{color:inherit}
.hl-del,.hl-empty{opacity:.65;font-style:italic;margin:0;font-size:14px}
.hl-ro{opacity:.65;font-size:13.5px;margin:8px 0 0}
.hl-adr{display:flex;align-items:center;gap:8px;margin:2px 0 3px}
.hl-adr b{flex:1;font-size:15px;opacity:1;margin:0}
.hl-adr a{display:inline-flex;align-items:center;gap:5px;padding:6px 10px;border-radius:10px;background:#2F6FDB;color:#fff !important;font-weight:700;font-size:13.5px;text-decoration:none;white-space:nowrap}
.hl-bar .ch-bar{margin:8px 0 0}
.hl-cmp.float{position:fixed;left:8px;right:8px;z-index:60;background:var(--sheet,#1A2030);border:1.5px solid rgba(127,127,127,.35);border-radius:18px;padding:2px 10px 10px;box-shadow:0 -6px 30px rgba(0,0,0,.45)}
.hl-cmp.float .hl-in{margin-top:8px}
.hl-in{display:flex;gap:8px;align-items:flex-end;margin-top:10px}
.hl-in textarea{flex:1;min-width:0;min-height:42px;max-height:120px;resize:none;border-radius:21px;border:1.5px solid rgba(127,127,127,.5);background:rgba(0,0,0,.15);color:inherit;font:inherit;font-size:16px;padding:9px 14px;box-sizing:border-box;-webkit-user-select:text;user-select:text}
.hl-in button{flex:none;width:42px;height:42px;border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;color:inherit}
.hl-pin{border:1.5px solid rgba(127,127,127,.6);background:transparent}
.hl-send{border:0;background:#E3E7EF;color:#151A26 !important}
.adr-sg{display:flex;align-items:center;gap:9px;margin:0 0 7px;padding:8px 8px 8px 11px;border-radius:14px;background:rgba(47,111,219,.14);border:1.5px solid #3D6FD8;font-size:14px}
.adr-sg>svg{width:20px;height:20px;flex:none;color:#D9A400}
.adr-sg div{flex:1;min-width:0;line-height:1.3}
.adr-sg small{display:block;opacity:.7;font-size:12px}
.adr-sg-ok{flex:none;border:0;border-radius:10px;background:#2F6FDB;color:#fff;font:inherit;font-weight:700;font-size:13.5px;padding:8px 11px;cursor:pointer;white-space:nowrap}
.adr-sg-x{flex:none;border:0;background:none;color:inherit;opacity:.6;font-size:16px;padding:4px;cursor:pointer}
.hl-bar .adr-sg{margin:8px 0 0}
.ozn-nad{display:flex;align-items:center;gap:10px;color:#D63031;font-family:var(--f-cond,inherit);font-size:21px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;line-height:1.15;text-align:center;margin:12px 0 8px}
.ozn-nad:before,.ozn-nad:after{content:"";flex:1;min-width:14px;height:3px;background:#D63031;border-radius:2px}
.ozn-h{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0 0 6px}
.ozn-typ{display:inline-block;background:#FDECEC;color:#B23A3A;font-weight:800;font-size:12px;letter-spacing:.03em;text-transform:uppercase;border-radius:8px;padding:3px 8px}
.ozn-ok{display:inline-block;background:#E6F4EC;color:#1F7A45;font-weight:800;font-size:12px;border-radius:8px;padding:3px 8px}
.ozn-f{font-size:13.5px;opacity:.8;margin:2px 0 6px}
.ozn-f a{color:inherit;font-weight:700}
.adr-pz{display:flex;flex-direction:column;gap:6px;min-width:0}
.adr-pz b{display:flex;align-items:center;height:44px;padding:0 11px;border:1.5px solid var(--line,#C9CED8);border-radius:10px;font-size:16px;font-weight:600}
.adr-patra{display:flex;flex-wrap:wrap;gap:6px;padding:4px;margin:-2px -4px 0;border-radius:12px;transition:background .3s}
.adr-patra.hi{background:rgba(47,111,219,.16)}
.adr-patra button{font:inherit;font-size:14.5px;font-weight:600;padding:7px 11px;border-radius:10px;border:1.5px solid var(--line,#C9CED8);background:transparent;color:inherit;cursor:pointer}
.adr-patra button.on{background:var(--ink,#1D2A4D);color:var(--paper,#fff);border-color:var(--ink,#1D2A4D)}
:root[data-theme="dark"] .adr-patra button.on{background:#E3E7EF;color:#151A26}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]) .adr-patra button.on{background:#E3E7EF;color:#151A26}}
.adr-hint{margin:2px 0 0;font-size:13px;opacity:.75}
.adr-hint[hidden]{display:none}
.adr-casti{display:flex;flex-wrap:wrap;gap:6px}
.adr-casti button{font:inherit;font-size:14px;font-weight:600;padding:6px 10px;border-radius:10px;border:1.5px solid var(--line,#C9CED8);background:transparent;color:inherit;cursor:pointer}
.ch-sheet.adr select{font:inherit;font-size:16px;border:1.5px solid var(--line,#C9CED8);border-radius:10px;padding:9px 11px;background:var(--paper,#fff);color:var(--ink,#1D2A4D);width:100%}
.adr-pv{display:flex;align-items:center;gap:8px;margin:2px 0 0;padding:9px 11px;border-radius:10px;background:rgba(127,127,127,.12);font-size:14.5px}
.adr-pv[hidden]{display:none}
.adr-pv svg{flex:none;width:18px;height:18px;color:#D9A400}
.adr-pv small{opacity:.6}
.ch-bar.adr{border-left-color:#3D6FD8;align-items:flex-start}
.ch-bar.adr svg{flex:none;width:18px;height:18px;color:#D9A400;margin-top:1px}
.ch-bar.adr span{flex:1}
.ch-bar.adr small{display:block;opacity:.65;font-size:11.5px}
.ch-adr{display:flex;flex-direction:column;gap:2px;min-width:min(250px,64vw);margin:-2px 0 6px}
.ch-adr .adr-map{position:relative;display:block;margin:0 0 6px;border-radius:12px;overflow:hidden;background:#D9E2D2;aspect-ratio:320/130}
.ch-adr .adr-map img{display:block;width:100%;height:100%;object-fit:cover}
.ch-adr b{font-size:16.5px}
.ch-adr i{font-style:normal;opacity:.7;font-size:14px}
.ch-adr .adr-nav{display:flex;align-items:center;justify-content:center;gap:8px;margin-top:8px;height:42px;border-radius:12px;background:#1D2A4D;color:#fff;font-weight:700;font-size:16px;text-decoration:none}
.ch-m.mine .ch-adr .adr-nav{background:#2F6FDB}
.pq-q{font-size:16px}
.pq-sub,.pq-sum{font-size:12px;opacity:.75}
.ch-root .pq-o{position:relative;display:grid;grid-template-columns:1fr auto;align-items:center;gap:2px 8px;text-align:left;border:1.5px solid rgba(29,42,77,.25);border-radius:10px;padding:8px 10px;background:#F4F6F9;color:#1D2A4D;font:inherit;font-size:15px;overflow:hidden;cursor:pointer}
.ch-root .pq-o.my{border-color:#2E9E5B}
.ch-root .pq-o:disabled{cursor:default}
.pq-bar{position:absolute;left:0;top:0;bottom:0;background:rgba(46,158,91,.18);transition:width .3s}
.pq-o.my .pq-bar{background:rgba(46,158,91,.3)}
.pq-t{position:relative;display:flex;gap:6px;align-items:center;font-weight:600}
.pq-t i{font-style:normal;color:#2E9E5B;width:12px}
.pq-n{position:relative;font-weight:700}
.pq-w{position:relative;grid-column:1/-1;font-size:11.5px;opacity:.7;padding-left:18px}
.ch-root .pq-end{border:0;background:none;color:inherit;text-decoration:underline;font:inherit;font-size:12px;padding:0;cursor:pointer}
.ul-lv{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:8px}
.ch-root .ul-lv button{border:1.5px solid var(--line,#DDE1E7);background:var(--sheet,#FAFBF7);border-radius:10px;padding:8px 4px;color:var(--ink,#1D2A4D);display:flex;flex-direction:column;align-items:center;gap:2px;font:inherit;font-size:13px;cursor:pointer}
.ch-root .ul-lv button small{font-size:12px;opacity:.7}
.ul-bad [data-bad]{box-shadow:inset 0 0 0 3px #D04848,inset 0 0 0 100px rgba(208,72,72,.25)}
.pk-ov .ld-msg.bad{color:#D04848;font-weight:600}
.pk-on{margin:2px 6px 0;min-height:18px;text-align:right;font-size:13px;color:var(--ink2,#5A6480);display:flex;align-items:center;justify-content:flex-end;gap:6px}
.pk-on i{width:8px;height:8px;border-radius:50%;background:#B8BFCC;flex:none}
.pk-on:empty{visibility:hidden}
.pk-on.on i{background:#2E9E5B}
.ch-none.u2e{display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center;padding:60px 30px;opacity:1}
.ch-none.u2e .ik{width:52px;height:52px;opacity:.35}
.ch-none.u2e b{font-size:17px}
.ch-none.u2e span{opacity:.7;font-size:14px;max-width:260px}
.pk-on.in{color:#2E9E5B;font-weight:600}.pk-on.in i{background:#2E9E5B;box-shadow:0 0 0 3px rgba(46,158,91,.25)}
.pq-ak{display:flex;flex-direction:column;gap:8px}
.pq-ak[hidden],#pqPl[hidden],.pq-tm[hidden]{display:none}
.pq-ak label:not(.pq-chk),.pq-tm label{display:flex;flex-direction:column;gap:3px;font-size:13px;font-weight:600}
.ch-sheet.pq input[type=date],.ch-sheet.pq input[type=time]{font:inherit;font-size:16px;border:1.5px solid var(--line,#C9CED8);border-radius:10px;padding:8px 10px;background:var(--paper,#fff);color:var(--ink,#1D2A4D);min-height:42px;box-sizing:border-box;width:100%}
.pq-tm{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.pq-info{font-size:12.5px;opacity:.8;margin:0;line-height:1.4}
.pq-when{font-weight:700;font-size:14px}
.pq-kol{color:#B23A3A;font-weight:600;font-size:12.5px;background:#FBEFEF;border-radius:8px;padding:5px 8px}
.ch-m.mine .pq-kol{color:#B23A3A}
.ch-root .pq-o.ak.yes.my{border-color:#2E9E5B;background:#E3F3E9}
.ch-root .pq-o.ak.may.my{border-color:#C79A12;background:#FBF1D2}
.ch-root .pq-o.ak.no.my{border-color:#D04848;background:#FBE5E5}
.pq-o.ak.yes i{color:#2E9E5B}.pq-o.ak.may i{color:#C79A12}.pq-o.ak.no i{color:#D04848}
.hub-tabs.n4{grid-template-columns:repeat(4,1fr)}
.hub-tabs.n4 button{padding:7px 2px;font-size:12.5px;display:flex;flex-direction:column;align-items:center;gap:2px;line-height:1.1}
.hub-tabs.n4 button span{font-size:18px;line-height:1;font-family:"DejaVu Sans","Segoe UI Symbol",sans-serif}
.px-g{display:grid;grid-template-columns:repeat(6,1fr);gap:6px;padding:4px 6px;max-width:440px;margin:0 auto}
.px-c{aspect-ratio:1/1.12;border-radius:10px;border:0;padding:0;display:flex;align-items:center;justify-content:center;font-size:clamp(22px,7.4vw,32px);position:relative;cursor:default;color:inherit}
.px-g.can .px-c.b{cursor:pointer}
.px-c.b{background:linear-gradient(135deg,#1D2A4D,#34477A);box-shadow:inset 0 0 0 3px rgba(242,210,74,.2)}
.px-c.b::after{content:"★";color:#F2D24A;opacity:.75;font-size:20px}
.px-c.b.w{opacity:.6}
.px-c.f{background:#fff;box-shadow:0 0 0 3px #F2D24A,0 4px 10px rgba(0,0,0,.18);transform:scale(1.04);z-index:1}
.px-c.m{background:#fff;opacity:.5}
.px-c.m.me{box-shadow:inset 0 0 0 2.5px #2E9E5B}
.px-c.m.op{box-shadow:inset 0 0 0 2.5px #D04848}
.px-sc{display:flex;justify-content:center;align-items:center;gap:14px;font-family:var(--f-cond,sans-serif);font-weight:700;font-size:30px;margin:2px 0 4px}
.px-sc small{font-size:13px;font-family:var(--f-body,sans-serif);font-weight:600;color:var(--ink2,#5A6480);display:block;text-align:center}
.px-sc .me{color:#2E9E5B}.px-sc .op{color:#D04848}.px-sc .px-dv{color:#9AA3B5}
.px-sc div{text-align:center}
.sh-b{display:grid;grid-template-columns:16px 1fr;grid-template-rows:repeat(8,auto) auto;margin:0 auto;max-width:480px;padding:0 6px}
.sh-b .lb{grid-column:1;font-size:11px;color:var(--ink2,#5A6480);display:flex;align-items:center;justify-content:center}
.sh-g{grid-column:2;grid-row:1/9;display:grid;grid-template-columns:repeat(8,1fr);border:2px solid #1D2A4D;border-radius:4px;overflow:hidden}
.sh-c{aspect-ratio:1;border:0;padding:0;display:flex;align-items:center;justify-content:center;font-size:clamp(26px,8.4vw,44px);line-height:1;position:relative;font-family:"DejaVu Sans","Segoe UI Symbol","Noto Sans Symbols 2",sans-serif;cursor:pointer}
.sh-c svg{width:94%;height:94%;pointer-events:none}
.sh-cap svg{width:24px;height:24px}
.sh-pro div button svg{width:46px;height:46px}
.sh-c.l{background:#EEF1E6}.sh-c.d{background:#8DA27A}
.sh-c.last{box-shadow:inset 0 0 0 100px rgba(242,210,74,.45)}
.sh-c.sel{box-shadow:inset 0 0 0 3px #2E9E5B,inset 0 0 0 100px rgba(46,158,91,.25)}
.sh-c.pend{box-shadow:inset 0 0 0 3px #2E9E5B,inset 0 0 0 100px rgba(46,158,91,.4)}
.sh-c.dot::after{content:"";width:28%;height:28%;border-radius:50%;background:rgba(29,42,77,.35);position:absolute}
.sh-c.cap::after{content:"";position:absolute;inset:3px;border-radius:50%;border:3.5px solid rgba(208,72,72,.7)}
.sh-c.chk{background:radial-gradient(circle,#F07A7A 0 45%,#D04848 75%)}
.sh-c .w,.sh-cap .w,.sh-pro .w{color:#fff;-webkit-text-stroke:1.3px #1D2A4D;text-shadow:0 1px 1px rgba(0,0,0,.25)}
.sh-c .k,.sh-cap .k,.sh-pro .k{color:#1D2A4D}
.sh-cols{grid-column:2;grid-row:9;display:grid;grid-template-columns:repeat(8,1fr);font-size:11px;color:var(--ink2,#5A6480);text-align:center;margin-top:2px}
.sh-cap{display:flex;flex-wrap:wrap;gap:1px;font-size:19px;min-height:24px;padding:0 10px 0 28px;font-family:"DejaVu Sans","Segoe UI Symbol",sans-serif;align-items:center;max-width:480px;margin:0 auto}
.sh-k{display:inline-flex;width:22px;height:22px}.sh-k svg{width:22px;height:22px}
.sh-mv{font-size:13px;color:var(--ink2,#5A6480);padding:6px 12px;line-height:1.6;max-width:480px;margin:0 auto}
.sh-mv span{white-space:nowrap}
.sh-pro{position:fixed;left:12px;right:12px;bottom:calc(env(safe-area-inset-bottom,0px) + 18px);max-width:460px;margin:0 auto;background:var(--sheet,#FAFBF7);border:1.5px solid #1D2A4D;border-radius:16px;padding:14px;box-shadow:0 12px 34px rgba(0,0,0,.4);z-index:80}
.sh-pro h3{margin:0 0 10px;font-size:18px}
.sh-pro div{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.sh-pro div button{font-size:40px;border:1.5px solid var(--line,#DDE1E7);border-radius:12px;background:#fff;padding:6px 0;font-family:"DejaVu Sans","Segoe UI Symbol",sans-serif;display:flex;flex-direction:column;align-items:center;cursor:pointer}
.sh-pro div button small{font-size:11px;font-family:var(--f-body,sans-serif);color:#5A6480}
/* administrace */
.ch-adm{margin-top:18px;padding:14px;border:1.5px solid var(--line,#DDE1E7);border-radius:12px;background:var(--sheet,#fff)}
.ch-adm h3{font-family:var(--f-cond,sans-serif);font-size:20px;margin:0 0 6px}
.ch-adm p{margin:4px 0 10px;font-size:14px}
.ch-adm .ch-tg{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:4px 12px;margin-top:8px}
.ch-adm label{display:flex;align-items:center;gap:8px;font-size:14px}
.ch-adm .ch-ab{border:1.5px solid var(--ink,#1D2A4D);background:var(--ink,#1D2A4D);color:var(--paper,#fff);border-radius:8px;padding:7px 14px;font-weight:600}
.ch-adm .ch-ab.sec{background:transparent;color:var(--ink,#1D2A4D)}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .ch-m:not(.mine) .ch-bub{background:#232A3D}}
`;

/* ---------- inicializace ---------- */
CH.init = function(opts){
  if (O) { CH.refresh(); return; }
  O = opts; S = {stage:[], newBelow:0, lastCount:null, set:undefined, threads:{}, vsichni:null, unsubs:[], tid:null, msgs:[], msgUnsub:null, msgFor:null, reply:null, edit:null,
    search:"", searchOn:false, view:"list", archive:false, pick:false, pickHra:false, pkView:false, pinT:[], games:{}, pkId:null, pkSel:null, pkAI:null, pending:null, typingAt:0, err:"", open:false, firstScroll:true};
  if (!$("chCss")){ const st = document.createElement("style"); st.id = "chCss"; st.textContent = STYLE; document.head.appendChild(st); }
  const root = document.createElement("div");
  root.className = "ch-root" + (O.desk ? " desk" : ""); root.id = "chRoot"; root.hidden = true;
  root.setAttribute("role", "dialog"); root.setAttribute("aria-label", "Chat");
  root.innerHTML = `<div class="ch-pane ch-list" id="chList"></div><div class="ch-pane ch-thread" id="chThread"></div>`;
  document.body.appendChild(root);
  bind(root);
  const db = O.db;
  S.unsubs.push(db.collection("nastaveni").doc("chat").onSnapshot(s => {
    S.set = s.exists ? s.data() : null;
    if (!s.exists) ensureDefault();
    applyAllowed();
    if (O.onAdminChange) O.onAdminChange();
  }, () => { S.set = null; applyAllowed(); }));
  // profilové fotky v kroužcích (nahrává správce v administraci): nastaveni/chatFoto {fotky:{<číslo>|vsichni: dataURL}}
  S.unsubs.push(db.collection("nastaveni").doc("chatFoto").onSnapshot(s => {
    S.fotky = (s.exists && s.data().fotky) || {};
    if (S.open){ renderList(); if (S.view === "thread" || S.two) renderHead(); }
    if (O.onAdminChange) O.onAdminChange();
  }, () => { S.fotky = {}; }));
  // vlastní fotky – každý si ji mění sám v menu (chatFotky/{číslo}); mají přednost před fotkou od správce
  S.unsubs.push(db.collection("chatFotky").onSnapshot(q => {
    const o = {}; q.forEach(d => { const f = d.data() && d.data().foto; if (f) o[d.id] = f; }); S.vlastni = o;
    if (S.open){ renderList(); if (S.view === "thread" || S.two) renderHead(); }
    renderMe();
    if (O.onAdminChange) O.onAdminChange();
  }, () => { S.vlastni = {}; }));
  window.addEventListener("resize", layout);
  // iPhone: okno chatu se drží přesně viditelné plochy nad klávesnicí (stejně jako chat v KoKrŠNeKu).
  // Android to řeší sám – index.html má v meta viewport interactive-widget=resizes-content, takže se stránka nad klávesnici zmenší.
  // Výška bez klávesnice se zapamatuje při otevření – podle ní se pozná vysunutá klávesnice a zruší se spodní
  // rezerva pro domečkovou lištu, která jinak dělala mezeru mezi polem pro psaní a klávesnicí.
  const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (window.visualViewport && !O.desk && iOS){
    const vv = window.visualViewport;
    const fit = () => {
      const r = $("chRoot"); if (!r || r.hidden){ S.vvBase = null; return; }
      if (S.vvBase == null || vv.height > S.vvBase) S.vvBase = vv.height;
      r.style.top = vv.offsetTop + "px"; r.style.height = vv.height + "px"; r.style.bottom = "auto";
      const kb = S.vvBase - vv.height > 80;
      r.classList.toggle("kb", kb);
      const box = $("chMsgs"); if (box && kb) box.scrollTop = box.scrollHeight;
    };
    S.fit = fit;
    vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit);
  }
  setInterval(() => { const pe = $("chPeer"); if (pe) pe.textContent = peerLine();
    if (S && S.open) { renderTyping(); if (S.view === "list") renderList(); } updBadge(); }, 30e3);
};
CH.refresh = function(){ if (!O) return; if (S.set === null) ensureDefault(); applyAllowed(); if (O.onAdminChange) O.onAdminChange(); };
function ensureDefault(){
  // první spuštění: nastavení vytvoří správce – testeři = správce + Sehnal Petr
  if (!O.isAdmin || S.creating) return;
  const o = officers(); if (!Object.keys(o).length) return;
  S.creating = true;
  const t = [String(O.me)]; if (o["Sehnal Petr"]) t.push(String(o["Sehnal Petr"]));
  O.db.collection("nastaveni").doc("chat").set({vsem:false, testeri:t}).catch(() => { S.creating = false; });
}
let LIVE = false;
function applyAllowed(){
  const ok = allowedMe() && S.set !== undefined && S.set !== null;
  if (O.onAllowed) O.onAllowed(ok);
  if (ok && !LIVE) startLive();
  if (!ok && LIVE) stopLive();
}
/* naposledy online: každý si zapisuje chatOnline/{své číslo} (jen čas) – při otevřené stránce každou minutu */
function beat(){
  if (!LIVE) return;
  O.db.collection("chatOnline").doc(String(O.me)).set({at:FV().serverTimestamp()}, {merge:true}).catch(() => {});
}
/* otevřená hra – server podle toho neposílá notifikaci o tahu tomu, kdo má hru právě na obrazovce (hlášení každých 15 s) */
function hraBeat(force){
  if (!LIVE || !S) return;
  const k = document.visibilityState !== "visible" ? null
    : S.pkId && S.pkId !== "ai" && $("pkOv") ? "pisk:" + S.pkId
    : S.ld && S.ld.online && $("ldOv") ? "lode:" + S.ld.online
    : S.px && S.px.online && $("pxOv") ? "pex:" + S.px.online
    : S.sh && S.sh.online && $("shOv") ? "sach:" + S.sh.online
    : S.sd && S.sd.id && $("sdOv") ? "sud:" + S.sd.id : null;
  if (!force && k === S.hraKey && (!k || Date.now() - (S.hraKeyAt || 0) < 12e3)) return;
  S.hraKey = k; S.hraKeyAt = Date.now();
  O.db.collection("chatOnline").doc(String(O.me)).set({hra:k, hraAt:FV().serverTimestamp()}, {merge:true}).catch(() => {});
}
function peerLine(){
  const at = S.peerAt; if (!at) return "Soukromá zpráva";
  const d = now() - at;
  if (d < 150e3) return "online";
  const t = new Date(at), today = new Date(now());
  const y = new Date(today); y.setDate(y.getDate() - 1);
  const day = t.toDateString() === today.toDateString() ? "dnes" : t.toDateString() === y.toDateString() ? "včera" : `${DOW_S[t.getDay()]} ${t.getDate()}. ${t.getMonth() + 1}.`;
  return `naposledy online ${day} ${hm(at)}`;
}
/* ---------- online stav soupeře v okně hry ---------- */
function lastSeenTxt(at){
  const t = new Date(at), today = new Date(now()), y = new Date(today); y.setDate(y.getDate() - 1);
  const day = t.toDateString() === today.toDateString() ? "dnes" : t.toDateString() === y.toDateString() ? "včera" : `${DOW_S[t.getDay()]} ${t.getDate()}. ${t.getMonth() + 1}.`;
  return `naposledy online ${day} ${hm(at)}`;
}
function presRerender(){ if ($("pkOv")) pkRender(); if ($("ldOv") && S.ld && S.ld.online) ldRender(); if ($("pxOv")) pxRender(); if ($("shOv")) shRender(); }
function presWatch(c){
  c = String(c || ""); if (!c || S.presFor === c) return;
  presStop(); S.presFor = c;
  S.presUnsub = O.db.collection("chatOnline").doc(c).onSnapshot(sn => { S.pres = sn.exists ? sn.data({serverTimestamps:"estimate"}) : {}; presRerender(); }, () => {});
  S.presT = setInterval(presRerender, 30e3);
}
function presStop(){ if (S.presUnsub){ try { S.presUnsub(); } catch (e){} } S.presUnsub = null; S.presFor = null; S.pres = null; clearInterval(S.presT); }
// řádek pod hráči: „Chalupa je ve hře“ / „online“ / „naposledy online dnes 12:15“
function presHTML(c, key){
  if (!c) return ""; presWatch(c);
  const p = S.presFor === String(c) ? S.pres : null; if (!p) return `<p class="pk-on"></p>`;
  const at = ms(p.at), n = now(), inGame = p.hra === key && p.hraAt && n - ms(p.hraAt) < 40e3, on = at && n - at < 150e3;
  const who = esc(surname(nameOf(c)));
  return `<p class="pk-on${inGame ? " in" : on ? " on" : ""}"><i></i>${inGame ? `${who} má hru právě otevřenou` : on ? `${who} je online` : at ? `${who} – ${lastSeenTxt(at)}` : `${who} zatím nebyl online`}</p>`;
}
function watchPeer(){
  const tid = S.tid, peer = tid && tid.startsWith("dm_") ? tid.split("_").slice(1).find(c => c !== String(O.me)) : null;
  if (S.peerFor === peer) return;
  if (S.peerUnsub){ S.peerUnsub(); S.peerUnsub = null; }
  S.peerFor = peer; S.peerAt = 0;
  if (!peer) return;
  S.peerUnsub = O.db.collection("chatOnline").doc(peer).onSnapshot(s => {
    S.peerAt = s.exists ? ms(s.data({serverTimestamps:"estimate"}).at) : 0;
    const el = $("chPeer"); if (el){ el.textContent = peerLine(); el.classList.toggle("on", peerLine() === "online"); }
  }, () => {});
}
function startLive(){
  LIVE = true;
  clearInterval(S.progT); S.progT = setInterval(tickProg, 30e3);
  beat(); clearInterval(S.beatT); S.beatT = setInterval(() => { if (document.visibilityState === "visible") beat(); }, 60e3);
  clearInterval(S.hraT); S.hraT = setInterval(() => hraBeat(), 15e3);
  const col = O.db.collection("chaty");
  S.liveUnsubs = [];
  S.liveUnsubs.push(col.where("clenove", "array-contains", String(O.me)).onSnapshot(s => {
    const T = {}; s.docs.forEach(d => { T[d.id] = d.data({serverTimestamps:"estimate"}); });
    S.threads = T; afterThreads();
  }, e => { console.warn("chat: vlákna", e); }));
  if (PK_ON()) S.liveUnsubs.push(O.db.collection("piskvorky").where("hraci", "array-contains", String(O.me)).onSnapshot(s => {
    const G = {}; s.docs.forEach(d => { G[d.id] = d.data({serverTimestamps:"estimate"}); }); S.games = G;
    updBadge();
    if (S.open){ if (S.view === "list" || S.two) renderList(); if (S.tid) renderMsgs(false); }
    if (S.pkId && S.pkId !== "ai") pkRender();
    if (S.pending && S.pending.startsWith("hra:") && G[S.pending.slice(4)]){ const p = S.pending; S.pending = null; CH.openThread(p); }
  }, e => { console.warn("chat: piškvorky", e); }));
  if (PK_ON()) S.liveUnsubs.push(O.db.collection("lode").where("hraci", "array-contains", String(O.me)).onSnapshot(s => {
    const G = {}; s.docs.forEach(d => { G[d.id] = d.data({serverTimestamps:"estimate"}); }); S.lodeG = G;
    updBadge();
    if (S.open){ if (S.view === "list" || S.two) renderList(); if (S.tid) renderMsgs(false); }
    ldoOnUpdate();
    if (S.pending && S.pending.startsWith("lode:") && G[S.pending.slice(5)]){ const p = S.pending; S.pending = null; CH.openThread(p); }
  }, e => { console.warn("chat: lodě", e); }));
  if (PK_ON()) ["px", "sh", "sd"].forEach(k => S.liveUnsubs.push(O.db.collection(HG[k].col).where("hraci", "array-contains", String(O.me)).onSnapshot(s => {
    const G = {}; s.docs.forEach(d => { G[d.id] = d.data({serverTimestamps:"estimate"}); }); S[HG[k].key] = G;
    updBadge();
    if (S.open){ if (S.view === "list" || S.two) renderList(); if (S.tid) renderMsgs(false); }
    if (k === "px") pxOnUpdate(); else if (k === "sd") sdOnUpdate(); else if (S.sh && S.sh.online){ S.shBusy = false; shRender(); }
    const pf = HG[k].pref; if (S.pending && S.pending.startsWith(pf) && G[S.pending.slice(pf.length)]){ const p = S.pending; S.pending = null; CH.openThread(p); }
  }, e => { console.warn("chat: " + HG[k].col, e); })));
  S.liveUnsubs.push(O.db.collection("poznamky").doc(String(O.me)).onSnapshot(s => {
    S.pinT = ((s.exists && s.data().chatPripnute) || []).map(String);
    if (S.open && (S.view === "list" || S.two)) renderList();
  }, () => {}));
  S.liveUnsubs.push(col.doc("vsichni").onSnapshot(s => {
    if (!s.exists){ S.vsichni = null; col.doc("vsichni").set({typ:"vsichni", pocet:0}, {merge:true}).catch(() => {}); }
    else S.vsichni = s.data({serverTimestamps:"estimate"});
    afterThreads();
  }, () => {}));
}
function stopLive(){
  LIVE = false;
  (S.liveUnsubs || []).forEach(u => { try { u(); } catch(e){} });
  S.liveUnsubs = []; S.threads = {}; S.vsichni = null; clearInterval(S.beatT); clearInterval(S.hraT);
  if (S.peerUnsub){ S.peerUnsub(); S.peerUnsub = null; S.peerFor = null; }
  if (S.msgUnsub){ S.msgUnsub(); S.msgUnsub = null; S.msgFor = null; }
  CH.close(); updBadge();
}
function afterThreads(){
  updBadge();
  if (S.pending && (thread(S.pending) || S.pending.startsWith("dm_") || (S.pending.startsWith("hra:") && S.games[S.pending.slice(4)]) || (S.pending.startsWith("lode:") && (S.lodeG || {})[S.pending.slice(5)]) || (S.pending.startsWith("pex:") && (S.pexG || {})[S.pending.slice(4)]) || (S.pending.startsWith("sach:") && (S.sachG || {})[S.pending.slice(5)]))){ const p = S.pending; S.pending = null; CH.openThread(p); return; }
  if (!S.open) return;
  if (S.tid) ensureMsgSub();
  renderList();
  if (S.tid) { renderHead(); renderMsgs(false); markSeen(); }
}
function updBadge(){ if (O && O.onBadge) O.onBadge(LIVE ? badgeCount() : 0); if (O && O.onHlidky) O.onHlidky(); }
/* ---------- vlastní fotka (kroužek vedle jména v menu) ---------- */
let MOUNTS = [];
function renderMe(){
  MOUNTS = MOUNTS.filter(el => el.isConnected);
  MOUNTS.forEach(el => { el.innerHTML = O && O.me ? avHTML(String(O.me), initials(meName())) : ""; });
}
CH.mountMe = function(el){
  if (!el) return;
  if (!MOUNTS.includes(el)) MOUNTS.push(el);
  if (!el.dataset.chmeBound){
    el.dataset.chmeBound = "1"; el.setAttribute("role", "button"); el.setAttribute("tabindex", "0"); el.title = "Změnit moji fotku";
    el.addEventListener("click", e => { e.stopPropagation(); openMePhoto(); });
  }
  renderMe();
};
function openMePhoto(){
  if (!O || !O.me) return;
  const me = String(O.me), own = S.vlastni && S.vlastni[me];
  closeSheet();
  const s = document.createElement("div"); s.className = "ch-sheet";
  s.innerHTML = `<div role="dialog" aria-label="Moje fotka"><div class="ch-mehead">${avHTML(me, initials(meName()))}<b>${esc(meName())}</b></div>
    <button type="button" class="ch-act" data-chme="pick">${ic('<rect x="3" y="6" width="18" height="14" rx="3"/><circle cx="12" cy="13" r="3.5"/><path d="M9 6l1.5-2h3L15 6"/>')}${own || fotoOf(me) ? "Změnit fotku" : "Přidat fotku"}</button>
    ${own ? `<button type="button" class="ch-act red" data-chme="del">${ic(ICO.del)}Odebrat moji fotku</button>` : ""}
    <button type="button" class="ch-act" data-chme="x">${ic(ICO.close)}Zrušit</button></div>`;
  s.addEventListener("click", e => {
    if (e.target === s){ closeSheet(); return; }
    const b = e.target.closest("[data-chme]"); if (!b) return;
    const a = b.dataset.chme; closeSheet();
    const ref = O.db.collection("chatFotky").doc(me);
    const fail = err => toast(err && err.code === "permission-denied" ? "Uložení zamítnuto pravidly Firestore." : "Fotku se nepodařilo uložit.");
    if (a === "pick"){
      const inp = document.createElement("input"); inp.type = "file"; inp.accept = "image/*";
      inp.onchange = () => { const f = inp.files && inp.files[0]; if (!f) return;
        avatarFrom(f).then(url => ref.set({foto:url, at:FV().serverTimestamp()})).then(() => toast("Fotka uložena")).catch(fail); };
      inp.click();
    } else if (a === "del"){ ref.delete().then(() => toast("Fotka odebrána")).catch(fail); }
  });
  document.body.appendChild(s);
}

CH.stop = function(){
  if (!O) return;
  stopLive();
  (S.unsubs || []).forEach(u => { try { u(); } catch(e){} });
  const r = $("chRoot"); if (r) r.remove();
  O = null; S = null; LIVE = false;
};
CH.isViewing = tid => !!(S && S.open && S.tid === tid && document.visibilityState === "visible");
CH.allowed = () => !!(S && LIVE);

/* ---------- otevření a zavření ---------- */
CH.open = function(){
  if (!S || !LIVE) return;
  S.open = true; $("chRoot").hidden = false; layout(); if (S.fit) S.fit();
  if (!S.tid || !S.two) { S.view = "list"; }
  renderList(); if (S.tid) { renderThread(); }
  else $("chThread").innerHTML = `<div class="ch-none">Vyber vlákno vlevo.</div>`;
  $("chRoot").classList.toggle("in-thread", S.view === "thread");
};
CH.close = function(){
  if (!S) return;
  S.open = false; S.vvBase = null; S.pkView = false; S.pickHra = false; const r = $("chRoot"); if (r){ r.hidden = true; r.classList.remove("kb"); }
  closeSheet();
  if (O && O.onClose) O.onClose();
};
CH.openThread = function(tid){
  if (!S) return;
  // hra z notifikace: zavřít jinou otevřenou hru, otevřít vlákno a nad ním hru (dokud se hry nenačtou, počkat)
  const closeGames = () => { if ($("pkOv")) pkClose(); if ($("ldOv")) ldClose(); if ($("pxOv")) pxClose(); if ($("shOv")) shClose(); if ($("sdOv")) sdClose(); };
  if (tid && tid.startsWith("hra:")){ const id = tid.slice(4), g = S.games[id]; if (!LIVE || !g){ S.pending = tid; return; } closeGames(); CH.openThread(g.vlakno || "vsichni"); pkOpen(id); return; }
  for (const k of ["px", "sh", "sd"]){ const pf = HG[k].pref; if (tid && tid.startsWith(pf)){ const id = tid.slice(pf.length), g = hgGames(k)[id]; if (!LIVE || !g){ S.pending = tid; return; } closeGames(); CH.openThread(g.vlakno || "vsichni"); HG_OPEN[k](id); return; } }
  if (tid && tid.startsWith("lode:")){ const id = tid.slice(5); const g = (S.lodeG || {})[id]; if (!LIVE || !g){ S.pending = tid; return; } closeGames(); CH.openThread(g.vlakno || "vsichni"); ldoOpen(id); return; }
  if (!LIVE || (!thread(tid) && !tid.startsWith("dm_"))){ S.pending = tid; if (LIVE) CH.open(); return; }
  if (!S.open){ S.open = true; $("chRoot").hidden = false; layout(); if (S.fit) S.fit(); }
  if (S.tid !== tid){ S.reply = null; S.edit = null; S.search = ""; S.searchOn = false; S.firstScroll = true; S.err = ""; clearStage(); S.newBelow = 0; }
  S.tid = tid; S.view = "thread"; S.pick = false; S.atBottom = true;
  const t0 = thread(tid); if (t0 && t0.typ === "hlidka" && hState(t0) === "archiv") S.archive = true;
  $("chRoot").classList.add("in-thread");
  renderList(); renderThread();
  setTimeout(() => { const ta = $("chText"); if (ta && S.two) ta.focus(); }, 60);
};
function layout(){
  const r = $("chRoot"); if (!r) return;
  S.two = (r.clientWidth || window.innerWidth) >= 860;
  r.classList.toggle("two", S.two);
}
function backToList(){
  S.view = "list"; $("chRoot").classList.remove("in-thread");
  if (S.msgUnsub && !S.two){ /* poslech necháme – rychlý návrat */ }
  S.tid = S.two ? S.tid : null;
  renderList();
}

/* ---------- seznam vláken ---------- */
function initials(n){ return String(n).split(" ").map(x => x[0]).slice(0, 2).join(""); }
function fotoOf(key){ key = String(key); return (S && S.vlastni && S.vlastni[key]) || (S && S.fotky && S.fotky[key]) || null; }
function avHTML(key, letters, cls){
  const f = fotoOf(key);
  return f ? `<span class="ch-av img" style="background-image:url('${f}')" aria-hidden="true"></span>` : `<span class="ch-av${cls ? " " + cls : ""}">${esc(letters)}</span>`;
}
function rowHTML(id, t){
  const un = unreadOf(t), mut = isMuted(t), last = t && t.posledni;
  const title = titleOf(id, t);
  const lastTxt = last ? `${String(last.od) === String(O.me) ? "Ty: " : (id === "vsichni" ? surname(last.jmeno || nameOf(last.od)) + ": " : "")}${last.text || ""}` : "Zatím žádné zprávy";
  const peer = id.startsWith("dm_") ? id.split("_").slice(1).find(c => c !== String(O.me)) || String(O.me) : null;
  const av = id === "vsichni" ? avHTML("vsichni", "VŠ", "all") : avHTML(peer, initials(title));
  const pin = (S.pinT || []).includes(id);
  return `<button type="button" class="ch-row${S.tid === id && S.two ? " on" : ""}${pin ? " pinned" : ""}" data-cht="${esc(id)}">${av}<span class="ch-rb"><span class="ch-rt"><b>${esc(title)}</b>${pin ? `<i class="ch-ind" title="Připnuto">${ic(ICO.pin, 16)}</i>` : ""}<small>${whenShort(last && ms(last.at))}</small></span><span class="ch-rl"><span>${esc(lastTxt)}</span>${mut ? `<i class="ch-ind" title="Ztlumeno">${ic(ICO.bellOff, 16)}</i>` : ""}${un ? `<i class="ch-un${mut ? " mut" : ""}">${un > 99 ? "99+" : un}</i>` : ""}</span></span></button>`;
}
function hCardHTML(id, t){
  const st = hState(t), un = unreadOf(t), mut = isMuted(t), last = t.posledni;
  const lbl = {brzy:"Zítra", probiha:"Probíhá", skoncila:"Skončila", archiv:"Archiv"}[st] || "";
  const soon = st === "brzy" && new Date(ms(t.start)).toDateString() === new Date(now()).toDateString() ? "Dnes" : lbl;
  return `<button type="button" class="ch-hc ${t.kind === "N" ? "N" : "D"}${S.tid === id && S.two ? " on" : ""}" data-cht="${esc(id)}">
    <span class="ch-rt"><b>${esc(hTitle(t))}</b><span class="ch-hst ${st}">${soon}</span></span>
    <span class="ch-rl"><span>${hTimes(t)}</span>${mut ? `<i class="ch-ind" title="Ztlumeno">${ic(ICO.bellOff, 16)}</i>` : ""}${un ? `<i class="ch-un${mut ? " mut" : ""}">${un}</i>` : ""}</span>
    ${progHTML(t)}
    <span class="ch-mem">${hMembers(t)}</span>
    ${last ? `<span class="ch-rl"><span>${esc(String(last.od) === String(O.me) ? "Ty" : surname(last.jmeno || nameOf(last.od)))}: ${ikonaPrefix(esc(last.text || ""))}</span><small>${whenShort(ms(last.at))}</small></span>` : ""}
  </button>`;
}
function renderList(){
  const el = $("chList"); if (!el || !S.open) return;
  const sub = S.archive || S.pick || S.pickHra || S.pkView, nT = pkTurnCount() + (PK_ON() ? ldoTurnCount() + hgTurnCount("px") + hgTurnCount("sh") + hgTurnCount("sd") : 0);
  const pkBtn = PK_ON() && !sub ? `<button type="button" class="pk-hub" data-chpkhub aria-label="Hry${nT ? ` – jsi na tahu (${nT})` : ""}" title="Hry">${GM_ICO(28)}${nT ? `<i>${nT}</i>` : ""}</button>` : "";
  const head = `<div class="ch-h"><h2>${S.archive ? "Archiv hlídek" : S.pickHra ? ({ld:"Lodě", px:"Pexeso", sh:"Šachy", sd:"Sudoku – závod"}[S.pickHra] || "Piškvorky") + " – výzva" : S.pkView ? "Hry" : S.pick ? "Nová zpráva" : "Chat"}</h2>${pkBtn}${sub ? `<button type="button" class="ch-sec" data-chback-list style="margin:0;border:1.5px solid currentColor;border-radius:8px;padding:5px 10px;background:transparent;font-size:14px">‹ Zpět</button>` : ""}<button type="button" class="ch-x" data-chclose aria-label="Zavřít chat">✕</button></div>`;
  const test = S.set && !S.set.vsem ? `<p class="ch-test"><b>Testovací provoz</b> – chat zatím vidí jen ${testeri().map(c => esc(nameOf(c))).join(", ")}.</p>` : "";
  el.classList.toggle("ik-zone", !!(S.pkView || S.pickHra));
  if (S.pkView && !S.pickHra){
    const tab = S.hubTab || "pk";
    sdStyle();
    el.innerHTML = head + `<div class="hub-tabs n5" role="tablist">${[["pk", "✕○", "Piškvorky"], ["ld", "⚓", "Lodě"], ["px", "🃏", "Pexeso"], ["sh", "♞", "Šachy"], ["sd", SD_IC, "Sudoku"]].map(([k, i, n]) => `<button type="button" role="tab" data-chtab="${k}" aria-selected="${tab === k}"><span>${i}</span>${n}</button>`).join("")}</div>` + (tab === "ld" ? ldHubHTML() : tab === "px" ? pxHubHTML() : tab === "sh" ? shHubHTML() : tab === "sd" ? sdHubHTML() : pkHubHTML());
    return;
  }
  if (S.pickHra){
    const list = Object.entries(officers()).filter(([n, c]) => String(c) !== String(O.me) && (S.set.vsem || testeri().includes(String(c)))).sort((a, b) => a[0].localeCompare(b[0], "cs"));
    el.innerHTML = head + `<p class="ch-empty">Vyber kolegu – dostane výzvu do soukromých zpráv a notifikaci.</p>` + (list.length ? `<div class="ch-pick">${list.map(([n, c]) => { const t = S.pickHra, ex = t === "ld" ? ldoWith(c) : HG[t] ? hgWith(t, c) : pkGameWith(c); return `<button type="button" ${t === "ld" ? "data-chlddm" : HG[t] ? `data-chgdm="${t}" data-c` : "data-chpkdm"}="${esc(c)}">${avHTML(String(c), initials(n))}<span>${esc(n)}${ex ? " · rozehráno" : ""}</span></button>`; }).join("")}</div>` : `<p class="ch-empty">Zatím nikdo další nemá chat povolený.</p>`);
    return;
  }
  if (S.pick){
    const list = Object.entries(officers()).filter(([n, c]) => String(c) !== String(O.me) && (S.set.vsem || testeri().includes(String(c)))).sort((a, b) => a[0].localeCompare(b[0], "cs"));
    el.innerHTML = head + (list.length ? `<div class="ch-pick">${list.map(([n, c]) => `<button type="button" data-chdm="${esc(c)}">${avHTML(String(c), initials(n))}<span>${esc(n)}</span></button>`).join("")}</div>` : `<p class="ch-empty">Zatím nikdo další nemá chat povolený.</p>`);
    return;
  }
  const H = Object.entries(S.threads).filter(([, t]) => t.typ === "hlidka");
  if (S.archive){
    const arch = H.filter(([, t]) => hState(t) === "archiv").sort((a, b) => ms(b[1].start) - ms(a[1].start));
    let html = head, lastM = "";
    arch.forEach(([id, t]) => {
      const d = new Date(ms(t.start)), mk = `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
      if (mk !== lastM){ html += `<div class="ch-sec">${mk.charAt(0).toUpperCase() + mk.slice(1)}</div>`; lastM = mk; }
      html += hCardHTML(id, t);
    });
    if (!arch.length) html += `<p class="ch-empty">Archiv je zatím prázdný. Vlákno hlídky se sem přesune po skončení další stejné služby.</p>`;
    el.innerHTML = html; return;
  }
  const act = H.filter(([, t]) => { const s = hState(t); return s !== "skryte" && s !== "archiv"; }).sort((a, b) => ms(a[1].start) - ms(b[1].start));
  const nArch = H.filter(([, t]) => hState(t) === "archiv").length;
  const pinS = new Set(S.pinT || []);
  const dms = Object.entries(S.threads).filter(([, t]) => t.typ === "dm").sort((a, b) => (pinS.has(b[0]) - pinS.has(a[0])) || ms(b[1].posledni && b[1].posledni.at) - ms(a[1].posledni && a[1].posledni.at));
  el.innerHTML = head + test
    + `<div class="ch-sec">Hlídky</div>` + (act.length ? act.map(([id, t]) => hCardHTML(id, t)).join("") : `<p class="ch-empty">Teď nemáš žádnou hlídku. Vlákno se objeví den před službou.</p>`)
    + `<div class="ch-sec">Společné</div>` + rowHTML("vsichni", S.vsichni)
    + `<div class="ch-sec">Soukromé zprávy <button type="button" data-chnew>+ Nová</button></div>`
    + (dms.length ? dms.map(([id, t]) => rowHTML(id, t)).join("") : `<p class="ch-empty">Zatím žádné. Napiš kolegovi přes „+ Nová“.</p>`)
    + `<button type="button" class="ch-arch" data-charch>Archiv hlídek${nArch ? ` (${nArch})` : ""}</button>`;
}

/* ---------- vlákno ---------- */
function ensureMsgSub(){
  const tid = S.tid; if (!tid) return;
  if (S.msgFor === tid) return;
  if (!thread(tid)) { S.msgs = []; return; } // nové soukromé vlákno vznikne první zprávou
  if (S.msgUnsub) S.msgUnsub();
  S.msgFor = tid; S.msgs = []; S.firstScroll = true;
  S.msgUnsub = O.db.collection("chaty").doc(tid).collection("zpravy").orderBy("at").limitToLast(400).onSnapshot(s => {
    if (S.msgFor !== tid) return;
    S.msgs = s.docs.map(d => ({id:d.id, _pend:!!(d.metadata && d.metadata.hasPendingWrites), ...d.data({serverTimestamps:"estimate"})}));
    renderMsgs(true); markSeen();
  }, e => { console.warn("chat: zprávy", e); S.err = "Zprávy nejde načíst (" + (e.code || "chyba") + ")."; renderMsgs(false); });
}
function renderThread(){
  const el = $("chThread"); if (!el) return;
  const tid = S.tid; if (!tid){ el.innerHTML = `<div class="ch-none">Vyber vlákno.</div>`; return; }
  const t = thread(tid);
  const ro = t && t.typ === "hlidka" && hState(t) === "archiv";
  el.innerHTML = `<div class="ch-th" id="chHead"></div><div id="chPinBox"></div><div id="chSearchBox"></div>
    <div class="ch-msgs" id="chMsgs" aria-live="polite"></div><div class="ch-typing" id="chTyping"></div>
    <button type="button" class="ch-down" id="chDown" data-chdown aria-label="Na poslední zprávu" hidden><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M6 13l6 6 6-6"/></svg><i id="chDownN" hidden></i></button>
    <div class="ch-in" id="chIn">${ro ? `<p class="ch-ro">Archiv hlídky – jen ke čtení.</p>` : `
      <div id="chStage"></div><div id="chBar"></div><p class="ch-err" id="chErr" hidden></p>
      <div class="ch-row2">
        <button type="button" class="ch-photo" data-chphoto aria-label="Poslat fotku"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg></button>
        ${adrOn(t) ? `<button type="button" class="ch-photo" data-chmap aria-label="Vložit adresu" title="Adresa">${ADR_ICO}</button>` : `<button type="button" class="ch-photo" data-chpoll aria-label="Nová anketa" title="Anketa">${POLL_ICO}</button>`}
        <input type="file" id="chFile" accept="image/*" multiple hidden>
        <textarea id="chText" rows="1" maxlength="2000" placeholder="Zpráva"></textarea>
        <button type="button" class="ch-send" data-chsend aria-label="Odeslat"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 20.5 21 12 3 3.5l2.4 7.1L14 12l-8.6 1.4z"/></svg></button>
      </div>`}</div>`;
  const mb = $("chMsgs");
  mb.addEventListener("scroll", () => { S.atBottom = mb.scrollHeight - mb.scrollTop - mb.clientHeight < 80; if (S.atBottom) S.newBelow = 0; updDown(); }, {passive:true});
  if (window.ResizeObserver){ if (S.ro) S.ro.disconnect(); S.ro = new ResizeObserver(stickBottom); S.ro.observe(mb); }
  ensureMsgSub(); watchPeer();
  renderHead(); renderMsgs(true); renderBar();
  const ta = $("chText");
  if (ta){
    ta.addEventListener("input", () => { grow(ta); typingPing(); });
    S.adrSug = null;
    if (adrOn(thread(S.tid))){
      const tid = S.tid;
      S.adrW = adrWatch(ta, a => { if (S.tid !== tid) return; const had = !!S.adrSug; S.adrSug = a && !S.adr ? {...a, _t:tid} : null; if (had || S.adrSug) renderBar(); });
    }
    // po vysunutí klávesnice zůstane vidět poslední zpráva
    ta.addEventListener("focus", () => { [120, 350, 700].forEach(t => setTimeout(stickBottom, t)); });
    ta.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && (O.desk || window.matchMedia("(hover:hover)").matches)){ e.preventDefault(); send(); } });
    const draft = (() => { try { return localStorage.getItem("chDraft_" + tid) || ""; } catch(e){ return ""; } })();
    if (draft && !S.edit) { ta.value = draft; grow(ta); }
  }
  // vybrané fotky se neodešlou hned – zobrazí se nad polem a dá se k nim napsat text
  const f = $("chFile"); if (f) f.addEventListener("change", () => { const files = [...(f.files || [])]; f.value = ""; addStage(files); });
  renderStage(); updDown();
  markSeen();
}
// držet konec konverzace: po otevření, po vysunutí klávesnice a po načtení fotek
function stickBottom(){ const b = $("chMsgs"); if (b && S && S.atBottom !== false) b.scrollTop = b.scrollHeight; }
function grow(ta){ ta.style.height = "auto"; const h = ta.scrollHeight + 2; ta.style.height = Math.min(140, h) + "px"; ta.style.overflowY = h > 140 ? "auto" : "hidden"; }
function renderHead(){
  const h = $("chHead"); if (!h) return;
  const tid = S.tid, t = thread(tid), mut = isMuted(t);
  let sub = "";
  if (t && t.typ === "hlidka") sub = `${hTimes(t)} · ${(t.clenove || []).map(c => surname(nameOf(c))).join(", ")}`;
  else if (tid === "vsichni") sub = S.set && S.set.vsem ? "Všichni strážníci" : "Testovací provoz – jen testeři";
  else sub = null;
  const peer = tid && tid.startsWith("dm_") ? tid.split("_").slice(1).find(c => c !== String(O.me)) || String(O.me) : null;
  const hav = tid === "vsichni" ? avHTML("vsichni", "VŠ", "all") : peer ? avHTML(peer, initials(nameOf(peer))) : "";
  h.className = "ch-th" + (t && t.typ === "hlidka" ? " " + (t.kind === "N" ? "N" : "D") : "");
  h.innerHTML = `<div class="ch-side l"><button type="button" class="ch-back" data-chback aria-label="Zpět na seznam chatů"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button></div>
    <div class="ch-tb${hav ? " av" : ""}">${hav}<span><b>${esc(t && t.typ === "hlidka" && !S.two ? hTitle(t, true) : titleOf(tid, t))}</b>${sub === null ? `<small id="chPeer" class="${peerLine() === "online" ? "on" : ""}">${esc(peerLine())}</small>` : `<small>${esc(sub)}</small>`}</span></div>
    <div class="ch-side r">${PK_ON() && peer && tid !== "vsichni" ? `<button type="button" class="ch-ib pk" data-chgames="${esc(peer)}" aria-label="Hry s ${esc(nameOf(peer))}" title="Hry">${GM_ICO(26)}</button>` : ""}<button type="button" class="ch-ib${S.searchOn ? " on" : ""}" data-chsearch aria-label="Hledat ve vlákně" title="Hledat"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/></svg></button>
    ${O.desk ? `<button type="button" class="ch-x" data-chclose aria-label="Zavřít chat">✕</button>` : ""}</div>${progHTML(t) ? `<div class="ch-thp">${progHTML(t)}</div>` : ""}`;
  const pb = $("chPinBox");
  if (pb) pb.innerHTML = t && t.pinned ? `<div class="ch-pin">${ic(ICO.pin, 18)}<button type="button" data-chgo="${esc(t.pinned.id)}"><b>${esc(surname(t.pinned.jmeno || ""))}:</b> ${esc(t.pinned.text || "fotka")}</button><button type="button" class="ch-unpin" data-chunpin aria-label="Odepnout">✕</button></div>` : "";
  const sb = $("chSearchBox");
  if (sb && S.searchOn && !$("chQ")){
    sb.innerHTML = `<div class="ch-search"><input id="chQ" type="search" placeholder="Hledat ve zprávách" value="${esc(S.search)}"><small id="chQn"></small></div>`;
    const q = $("chQ"); q.addEventListener("input", () => { S.search = q.value; renderMsgs(false, true); }); setTimeout(() => q.focus(), 30);
  } else if (sb && !S.searchOn) sb.innerHTML = "";
}
// stav vlastní zprávy: odesílá se / doručeno (čas) / přečteno (kdo a kdy)
// lastSeen se zapisuje jen při přečtení nových zpráv od ostatních, takže u poslední zprávy je čas přečtení přesný
function whenRead(t){ const d = new Date(t), n = new Date(now()); return d.toDateString() === n.toDateString() ? hm(t) : `${DOW_S[d.getDay()]} ${hm(t)}`; }
function statusLine(t, m, isLast){
  if (!m || m.smazano) return "";
  if (m._pend) return "Odesílá se…";
  const at = ms(m.at), ls = (t && t.lastSeen) || {};
  const others = !t ? [] : t.typ === "vsichni" ? Object.keys(ls).filter(c => c !== String(O.me)) : (t.clenove || []).map(String).filter(c => c !== String(O.me));
  const seen = others.filter(c => ms(ls[c]) >= at);
  const sent = `Doručeno ${whenRead(at)}`;
  if (!seen.length) return sent;
  if (t.typ === "dm") return isLast ? `Přečteno ${whenRead(ms(ls[seen[0]]))}` : "Přečteno";
  return "Přečetli: " + seen.map(c => surname(nameOf(c)) + (isLast ? " " + whenRead(ms(ls[c])) : "")).join(", ");
}
function renderMsgs(autoscroll, keepScroll){
  const box = $("chMsgs"); if (!box) return;
  const t = thread(S.tid), group = !t || t.typ !== "dm";
  const nearBottom = S.atBottom !== false;
  if (!nearBottom && S.lastCount != null && S.msgs.length > S.lastCount){
    S.newBelow = (S.newBelow || 0) + S.msgs.slice(S.lastCount).filter(m => String(m.od) !== String(O.me)).length;
  }
  S.lastCount = S.msgs.length;
  const q = norm(S.searchOn ? S.search.trim() : "");
  let html = "", lastDay = "", lastFrom = null, hits = 0;
  if (S.err) html += `<p class="ch-err">${esc(S.err)}</p>`;
  if (!S.msgs.length) html += document.documentElement.classList.contains("ui2")
    ? `<div class="ch-none u2e">${typeof ikona === "function" ? ikona("chat") : ""}<b>Zatím žádné zprávy</b><span>${S.tid && S.tid.startsWith("dm_") ? "Napiš první zprávu, nebo kolegu vyzvi na hru ikonou vpravo nahoře." : "Napiš první zprávu."}</span></div>`
    : `<div class="ch-none">${t ? "Zatím žádné zprávy." : "Napiš první zprávu."}</div>`;
  const lastMine = [...S.msgs].reverse().find(m => String(m.od) === String(O.me) && !m.smazano);
  // po sobě jdoucí fotky odeslané najednou (stejná „skupina“) se zobrazí jako jedna zpráva s mřížkou
  const items = [];
  S.msgs.forEach(m => {
    const p = items[items.length - 1];
    if (m.skupina && p && p.g === m.skupina && String(p.od) === String(m.od)) p.list.push(m);
    else items.push({g:m.skupina || null, od:m.od, list:[m]});
  });
  S.gal = {}; S.groupOf = {};
  items.forEach(it => {
    const m = it.list[0], lastM = it.list[it.list.length - 1];
    const at = ms(m.at), dl = dayLabel(at);
    if (dl !== lastDay){ html += `<div class="ch-day">${dl}</div>`; lastDay = dl; lastFrom = null; }
    const mine = String(m.od) === String(O.me);
    const hit = q && norm(m.text).includes(q); if (hit) hits++;
    const rx = Object.entries(m.reakce || {}).filter(([, a]) => a && a.length).map(([k, a]) => `<button type="button" class="${a.map(String).includes(String(O.me)) ? "my" : ""}" data-chrx="${k}" data-mid="${m.id}" title="${esc(a.map(c => surname(nameOf(c))).join(", "))}">${REAKCE_EMO[k] || "?"} ${a.length}</button>`).join("");
    const imgs = it.list.filter(x => !x.smazano && x.image);
    const allDel = it.list.every(x => x.smazano);
    S.groupOf[m.id] = it.list.map(x => x.id);
    if (imgs.length) S.gal[m.id] = imgs.map(x => x.image);
    let pics = "";
    if (imgs.length === 1 && it.list.length === 1) pics = `<img src="${imgs[0].image}" alt="Fotka" data-chgal="${m.id}" data-i="0" loading="lazy">`;
    else if (imgs.length){
      const show = imgs.slice(0, 4), more = imgs.length - show.length;
      pics = `<div class="ch-grid n${Math.min(imgs.length, 4)}">${show.map((x, i) => `<button type="button" data-chgal="${m.id}" data-i="${i}" aria-label="Fotka ${i + 1} z ${imgs.length}"><img src="${x.image}" alt="" loading="lazy">${i === 3 && more > 0 ? `<span class="more">+${more}</span>` : ""}</button>`).join("")}</div>`;
    }
    const isPk = !!((m.hra || m.lode || m.pexeso || m.sachy || m.sudoku) && !m.smazano), isPoll = !!(m.anketa && !m.smazano);
    const body = isPoll ? (m.image && !m.smazano ? `<img class="pq-img" src="${m.image}" alt="Fotka k anketě" data-chgal="${m.id}" data-i="0" loading="lazy">` : "") + pollHTML(m) : isPk ? (m.lode ? ldoCardHTML(m.lode, m) : m.pexeso ? pxCardHTML(m.pexeso, m) : m.sachy ? shCardHTML(m.sachy, m) : m.sudoku ? sdCardHTML(m.sudoku, m) : pkCardHTML(m.hra, m)) : allDel ? `<span class="ch-del">${it.list.length > 1 ? "Fotky byly smazány" : "Zpráva byla smazána"}</span>` : `${m.preposlano ? `<span class="ch-fwd">${ic(ICO.fwd, 14)}Přeposláno od ${esc(m.preposlano.jmeno || "")}</span>` : ""}${m.replyTo ? `<button type="button" class="ch-q" data-chgo="${esc(m.replyTo.id)}"><b>${esc(m.replyTo.jmeno || "")}</b>${esc(m.replyTo.text || "📷 Fotka")}</button>` : ""}${pics}${m.oznameni && !m.smazano ? oznHead(m) : ""}${m.adresa && !m.smazano ? adrHTML(m.adresa) + `<span class="ozn-nad">${esc((m.oznameni && m.oznameni.druh) || "Oznámení")}</span>` : ""}${m.oznameni && !m.smazano ? oznFoot(m) : ""}${m.text && !m.smazano ? linkify(m.text) : ""}`;
    html += `<div class="ch-m${mine ? " mine" : ""}${hit ? " hit" : ""}${isPk ? " pk" : ""}" data-mid="${m.id}">${group && !mine && lastFrom !== m.od ? `<span class="ch-who">${esc(m.jmeno || nameOf(m.od))}</span>` : ""}
      <div class="ch-bub">${body}<div class="ch-meta">${imgs.length > 1 ? `${imgs.length} ${imgs.length < 5 ? "fotky" : "fotek"} · ` : ""}${m.upraveno && !m.smazano ? "upraveno · " : ""}${hm(ms(lastM.at))}</div></div>${rx ? `<div class="ch-rx">${rx}</div>` : ""}${allDel ? "" : `<button type="button" class="ch-more" data-chmore="${m.id}" aria-label="Možnosti zprávy">⋯</button>`}</div>`;
    const stM = it.list.includes(lastMine) ? lastMine : (mine && it.list.some(x => x.id === S.infoMid) ? lastM : null);
    if (stM){ const sl = statusLine(t, stM, stM === lastMine); if (sl) html += `<div class="ch-seen">${esc(sl)}</div>`; }
    lastFrom = m.od;
  });
  const prev = box.scrollTop;
  box.innerHTML = html;
  const qn = $("chQn"); if (qn) qn.textContent = q ? `${hits} ${hits === 1 ? "výsledek" : hits >= 2 && hits <= 4 ? "výsledky" : "výsledků"}` : "";
  if (q && hits && keepScroll){ const f = box.querySelector(".ch-m.hit"); if (f) f.scrollIntoView({block:"center"}); return; }
  if (S.firstScroll || nearBottom){
    box.scrollTop = box.scrollHeight; S.atBottom = true; if (S.msgs.length) S.firstScroll = false;
    box.querySelectorAll("img").forEach(im => { if (!im.complete) im.addEventListener("load", stickBottom, {once:true}); });
  }
  else box.scrollTop = prev;
  renderTyping(); updDown();
}
function renderTyping(){
  const el = $("chTyping"); if (!el) return;
  const t = thread(S.tid); if (!t){ el.textContent = ""; return; }
  const n = now(), who = Object.entries(t.typing || {}).filter(([c, v]) => c !== String(O.me) && n - ms(v) < 7000).map(([c]) => surname(nameOf(c)));
  el.textContent = who.length ? `${who.join(", ")} ${who.length > 1 ? "píšou" : "píše"}…` : "";
  if (who.length){ clearTimeout(S.typT); S.typT = setTimeout(renderTyping, 3000); }
}
/* ---------- fotky připravené k odeslání (náhledy nad polem pro text) ---------- */
const STAGE_MAX = 10;
function addStage(files){
  if (S.edit){ S.edit = null; renderBar(); }
  files.filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(f.name)).forEach(f => {
    if (S.stage.length < STAGE_MAX) S.stage.push({file:f, url:URL.createObjectURL(f)});
  });
  renderStage(); stickBottom();
}
function clearStage(){ (S.stage || []).forEach(x => URL.revokeObjectURL(x.url)); S.stage = []; }
function renderStage(){
  const el = $("chStage"); if (!el) return;
  const ta = $("chText");
  if (!S.stage.length){ el.innerHTML = ""; if (ta) ta.placeholder = "Zpráva"; return; }
  el.innerHTML = `<div class="ch-stage">${S.stage.map((x, i) => `<span class="ch-sth"><img src="${x.url}" alt=""><button type="button" data-chunstage="${i}" aria-label="Odebrat fotku">✕</button></span>`).join("")}
    ${S.stage.length < STAGE_MAX ? `<button type="button" class="ch-stadd" data-chphoto aria-label="Přidat další fotku"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>` : ""}</div>
    <div class="ch-stinfo">${S.stage.length} ${S.stage.length === 1 ? "fotka" : S.stage.length < 5 ? "fotky" : "fotek"} připraveno – můžeš připsat text a odeslat<button type="button" data-chunstage="all">Zrušit</button></div>`;
  if (ta) ta.placeholder = "Text k fotkám (nepovinné)";
  updDown();
}
/* ---------- šipka dolů na poslední zprávu ---------- */
function updDown(){
  const b = $("chDown"); if (!b) return;
  const show = S.atBottom === false;
  b.hidden = !show;
  if (show){ const inn = $("chIn"), ty = $("chTyping"); b.style.bottom = ((inn ? inn.offsetHeight : 60) + (ty ? ty.offsetHeight : 0) + 12) + "px"; }
  const n = $("chDownN"); if (n){ n.hidden = !S.newBelow; n.textContent = S.newBelow > 99 ? "99+" : S.newBelow || ""; }
}
function renderBar(){
  const b = $("chBar"); if (!b) return;
  if (S.edit) b.innerHTML = `<div class="ch-bar"><span>${ic(ICO.edit, 16)} Upravuješ zprávu</span><button type="button" data-chcancel aria-label="Zrušit úpravu">✕</button></div>`;
  else if (S.reply) b.innerHTML = `<div class="ch-bar"><span>${ic(ICO.reply, 16)} <b>${esc(S.reply.jmeno)}:</b> ${esc(S.reply.text || "📷 Fotka")}</span><button type="button" data-chcancel aria-label="Zrušit odpověď">✕</button></div>`;
  else b.innerHTML = "";
  if (S.adr && S.adr._t !== S.tid) S.adr = null;
  if (!S.adr && S.adrSug && S.adrSug._t === S.tid) b.innerHTML += adrSugHTML(S.adrSug);
  if (S.adr) b.innerHTML += `<div class="ch-bar adr">${ADR_ICO}<span><b>${esc(S.adr.adresa)}</b>${S.adr.patro ? ` · ${esc(S.adr.patro)}` : ""}<small>Dopiš text a odešli – ve zprávě bude tlačítko Navigovat</small></span><button type="button" data-chadrx aria-label="Odebrat adresu">✕</button></div>`;
}
function showErr(msg){ const e = $("chErr"); if (e){ e.textContent = msg; e.hidden = !msg; } }

/* ---------- zápisy ---------- */
function FV(){ return O.firebase.firestore.FieldValue; }
function tref(tid){ return O.db.collection("chaty").doc(tid || S.tid); }
function threadBase(tid){
  if (tid.startsWith("dm_")){ const c = tid.split("_").slice(1); return {typ:"dm", clenove:c}; }
  return {};
}
let seenBusy = false;
function markSeen(){
  if (!S.open || S.view !== "thread" && !S.two || !S.tid || document.visibilityState !== "visible") return;
  const t = thread(S.tid); if (!t) return;
  const need = (t.videno || {})[O.me] !== (t.pocet || 0);
  const fromOthers = S.msgs.filter(m => String(m.od) !== String(O.me));
  const lastAt = fromOthers.length ? ms(fromOthers[fromOthers.length - 1].at) : 0;
  const seenAt = ms((t.lastSeen || {})[O.me]);
  if (!need && seenAt >= lastAt) return;
  if (seenBusy) return; seenBusy = true;
  tref().set({videno:{[O.me]:t.pocet || 0}, lastSeen:{[O.me]:FV().serverTimestamp()}}, {merge:true}).catch(() => {}).then(() => { seenBusy = false; });
}
function typingPing(){
  const t = now(); if (t - S.typingAt < 3000 || !thread(S.tid)) return;
  S.typingAt = t;
  tref().set({typing:{[O.me]:FV().serverTimestamp()}}, {merge:true}).catch(() => {});
  try { localStorage.setItem("chDraft_" + S.tid, $("chText").value); } catch(e){}
}
function preview(text, image){ return image ? (text ? "📷 " + text : "📷 Fotka") : String(text).slice(0, 140); }
async function writeMsg(data, tid){
  tid = tid || S.tid; const fv = FV(), ref = tref(tid), m = ref.collection("zpravy").doc();
  const b = O.db.batch();
  b.set(m, {od:String(O.me), jmeno:meName(), at:fv.serverTimestamp(), ...data});
  b.set(ref, {...threadBase(tid), pocet:fv.increment(1), videno:{[O.me]:fv.increment(1)},
    typing:{[O.me]:fv.delete()}, posledni:{text:preview(data.adresa ? `📍 ${data.adresa.adresa}${data.text ? " – " + data.text : ""}` : data.text || "", data.image), od:String(O.me), jmeno:meName(), at:fv.serverTimestamp()}}, {merge:true});
  await b.commit();
}
async function send(){
  const ta = $("chText"); if (!ta || S.sending) return;
  if (S.stage && S.stage.length){
    const files = S.stage.map(x => x.file), text = ta.value.trim().slice(0, 2000);
    clearStage(); renderStage(); ta.value = ""; grow(ta);
    try { localStorage.removeItem("chDraft_" + S.tid); } catch(e){}
    S.atBottom = true; stickBottom();
    sendPhotos(files, text); return;
  }
  const text = ta.value.trim(), adr = S.adr; if (!text && !adr) return;
  S.sending = true; showErr(""); S.adr = null; S.adrSug = null; if (S.adrW) S.adrW.reset();
  // pole se vyprázdní hned (zpráva se ve vlákně objeví okamžitě jako „Odesílá se…“), při chybě se text vrátí
  const edit = S.edit, reply = S.reply;
  ta.value = ""; grow(ta); S.edit = null; S.reply = null; renderBar();
  if (adr) ta.blur(); // zpráva s adresou: zavřít klávesnici, ať je vidět mapka a Navigovat
  try { localStorage.removeItem("chDraft_" + S.tid); } catch(e){}
  S.atBottom = true; stickBottom();
  try {
    if (edit) await tref().collection("zpravy").doc(edit).update({text, upraveno:FV().serverTimestamp()});
    else {
      const data = {text};
      if (adr){ const {_t, ...a} = adr; data.adresa = a; }
      if (reply) data.replyTo = {id:reply.id, jmeno:reply.jmeno, text:String(reply.text || "").slice(0, 120)};
      const p = writeMsg(data); S.sending = false; ensureMsgSub(); await p;
    }
  } catch (e){
    if (!ta.value){ ta.value = text; grow(ta); S.edit = edit; S.reply = reply; S.adr = adr; renderBar(); }
    showErr(e.code === "permission-denied" ? "Odeslání zamítnuto pravidly Firestore." : "Zprávu se nepodařilo odeslat.");
  } finally { S.sending = false; }
}
async function sendPhotos(files, cap){
  if (!files.length) return;
  const ta = $("chText"); let text = cap != null ? cap : ta ? ta.value.trim().slice(0, 300) : "";
  const btn = document.querySelector("[data-chphoto]");
  const gid = files.length > 1 ? Date.now().toString(36) + Math.random().toString(36).slice(2, 6) : null; // fotky poslané najednou = jedna zpráva s mřížkou
  for (let i = 0; i < files.length; i++){
    if (btn) btn.textContent = files.length > 1 ? `${i + 1}/${files.length}` : "…";
    try {
      const image = await compress(files[i]);
      const data = {image, text};
      if (gid){ data.skupina = gid; data.skupinaN = files.length; }
      if (S.reply){ data.replyTo = {id:S.reply.id, jmeno:S.reply.jmeno, text:String(S.reply.text || "").slice(0, 120)}; S.reply = null; }
      await writeMsg(data); text = "";
    } catch (e){ showErr(e.code === "permission-denied" ? "Odeslání zamítnuto pravidly Firestore." : "Fotku se nepodařilo odeslat."); }
  }
  if (ta && cap == null){ ta.value = ""; grow(ta); }
  renderThread();
}
function compress(file){
  // zmenšení fotky na text (JPEG) do ~700 kB – ukládá se přímo do zprávy, bez úložiště souborů
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const tries = [[1280, .6], [1000, .55], [800, .45], [640, .35], [480, .3]];
      for (const [dim, q] of tries){
        const k = Math.min(1, dim / Math.max(img.width, img.height));
        const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        const d = c.toDataURL("image/jpeg", q);
        if (d.length <= 700 * 1024) return res(d);
      }
      rej(new Error("velká fotka"));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("fotka")); };
    img.src = url;
  });
}
function msgById(id){ return S.msgs.find(m => m.id === id); }
function toggleRx(mid, key){
  const m = msgById(mid); if (!m) return;
  const has = ((m.reakce || {})[key] || []).map(String).includes(String(O.me));
  const fv = FV();
  tref().collection("zpravy").doc(mid).update({["reakce." + key]: has ? fv.arrayRemove(String(O.me)) : fv.arrayUnion(String(O.me))}).catch(() => {});
}

/* ---------- nabídka u zprávy ---------- */
function closeSheet(){ const s = document.querySelector(".ch-sheet"); if (s) s.remove(); }
/* dlouhé podržení konverzace v seznamu: ztlumit / připnout (připnout jen soukromé) */
function openRowSheet(tid){
  const t = thread(tid), mut = isMuted(t), dm = tid.startsWith("dm_"), pin = (S.pinT || []).includes(tid);
  closeSheet();
  const s = document.createElement("div"); s.className = "ch-sheet";
  s.innerHTML = `<div role="dialog" aria-label="Možnosti konverzace"><h3>${esc(titleOf(tid, t))}</h3>
    ${t ? `<button type="button" class="ch-act" data-chr="mute">${ic(mut ? ICO.bell : ICO.bellOff)}<span>${mut ? "Zrušit ztlumení" : "Ztlumit konverzaci"}<small>${mut ? "upozornění se znovu zapnou" : "nepřijdou upozornění na nové zprávy"}</small></span></button>` : ""}
    ${dm ? `<button type="button" class="ch-act" data-chr="pin">${ic(pin ? ICO.unpin : ICO.pin)}<span>${pin ? "Odepnout konverzaci" : "Připnout konverzaci"}<small>${pin ? "vrátí se mezi ostatní podle času" : "zůstane nahoře v soukromých zprávách"}</small></span></button>` : ""}
    <button type="button" class="ch-act" data-chr="x">${ic(ICO.close)}Zavřít</button></div>`;
  s.addEventListener("click", e => {
    if (e.target === s){ closeSheet(); return; }
    const a = e.target.closest("[data-chr]"); if (!a) return;
    const act = a.dataset.chr; closeSheet();
    if (act === "mute") tref(tid).set({muted:{[O.me]:!mut}}, {merge:true}).then(() => toast(mut ? "Upozornění zapnutá" : "Konverzace ztlumena")).catch(() => toast("Nepodařilo se uložit."));
    else if (act === "pin"){
      const fv = FV(); S.pinT = pin ? S.pinT.filter(x => x !== tid) : [...S.pinT, tid]; renderList();
      O.db.collection("poznamky").doc(String(O.me)).set({chatPripnute: pin ? fv.arrayRemove(tid) : fv.arrayUnion(tid)}, {merge:true}).catch(() => toast("Nepodařilo se uložit."));
    }
  });
  document.body.appendChild(s);
}
function openSheet(mid){
  const m = msgById(mid); if (!m || m.smazano) return;
  const t = thread(S.tid), ro = t && t.typ === "hlidka" && hState(t) === "archiv";
  const mine = String(m.od) === String(O.me), pinned = t && t.pinned && t.pinned.id === mid;
  closeSheet();
  const s = document.createElement("div"); s.className = "ch-sheet";
  s.innerHTML = `<div role="dialog" aria-label="Možnosti zprávy">
    ${ro ? "" : `<div class="ch-emo">${REAKCE.map(([k, e]) => `<button type="button" data-chsrx="${k}" class="${((m.reakce || {})[k] || []).map(String).includes(String(O.me)) ? "my" : ""}" aria-label="Reakce ${e}">${e}</button>`).join("")}</div>`}
    ${ro ? "" : `<button type="button" class="ch-act" data-chs="reply">${ic(ICO.reply)}Odpovědět</button>`}
    <button type="button" class="ch-act" data-chs="fwd">${ic(ICO.fwd)}Přeposlat</button>
    ${m.text ? `<button type="button" class="ch-act" data-chs="copy">${ic(ICO.copy)}Kopírovat text</button>` : ""}
    ${t && !ro ? `<button type="button" class="ch-act" data-chs="pin">${ic(pinned ? ICO.unpin : ICO.pin)}${pinned ? "Odepnout" : "Připnout nahoru"}</button>` : ""}
    ${mine && m.text && !ro && !m.anketa ? `<button type="button" class="ch-act" data-chs="edit">${ic(ICO.edit)}Upravit</button>` : ""}
    ${mine && !ro ? `<button type="button" class="ch-act red" data-chs="del">${ic(ICO.del)}Smazat</button>` : ""}
    <button type="button" class="ch-act" data-chs="x">${ic(ICO.close)}Zavřít</button></div>`;
  s.addEventListener("click", async e => {
    if (e.target === s){ closeSheet(); return; }
    const rx = e.target.closest("[data-chsrx]"); if (rx){ toggleRx(mid, rx.dataset.chsrx); closeSheet(); return; }
    const a = e.target.closest("[data-chs]"); if (!a) return;
    const act = a.dataset.chs; closeSheet();
    if (act === "reply"){ S.edit = null; S.reply = {id:mid, jmeno:m.jmeno || nameOf(m.od), text:m.text || ""}; renderBar(); const ta = $("chText"); if (ta) ta.focus(); }
    else if (act === "fwd") openFwd(mid);
    else if (act === "copy"){ try { await navigator.clipboard.writeText(m.text); } catch(_){ prompt("Zkopíruj text:", m.text); } }
    else if (act === "pin"){ tref().set({pinned: pinned ? FV().delete() : {id:mid, text:(m.text || "📷 Fotka").slice(0, 140), jmeno:m.jmeno || nameOf(m.od)}}, {merge:true}).catch(() => {}); }
    else if (act === "edit"){ S.reply = null; S.edit = mid; renderBar(); const ta = $("chText"); if (ta){ ta.value = m.text; grow(ta); ta.focus(); } }
    else if (act === "del"){
      const ids = (S.groupOf && S.groupOf[mid]) || [mid];
      if (!confirm(ids.length > 1 ? `Smazat všech ${ids.length} ${ids.length < 5 ? "fotky" : "fotek"}?` : "Smazat tuto zprávu?")) return;
      ids.forEach(id => tref().collection("zpravy").doc(id).update({smazano:true, text:"", image:FV().delete(), upraveno:FV().serverTimestamp()}).catch(() => {}));
    }
  });
  document.body.appendChild(s);
}
/* ---------- přeposlání zprávy (u fotek celé skupiny) do jiného vlákna ---------- */
function fwdTargets(){
  const out = [], seen = new Set();
  const hl = Object.entries(S.threads).filter(([id, t]) => t.typ === "hlidka" && id !== S.tid && ["brzy", "probiha", "skoncila"].includes(hState(t)))
    .sort((a, b) => ms(a[1].start) - ms(b[1].start));
  hl.forEach(([id, t]) => out.push({sec:"Hlídky", id, title:hTitle(t), sub:hTimes(t)}));
  if (S.tid !== "vsichni") out.push({sec:"Společné", id:"vsichni", title:"Zpráva všem", av:avHTML("vsichni", "VŠ", "all")});
  const dms = Object.entries(S.threads).filter(([, t]) => t.typ === "dm").sort((a, b) => ms(b[1].posledni && b[1].posledni.at) - ms(a[1].posledni && a[1].posledni.at));
  dms.forEach(([id, t]) => { seen.add(id); if (id !== S.tid){ const pc = id.split("_").slice(1).find(c => c !== String(O.me)) || String(O.me); out.push({sec:"Soukromé zprávy", id, title:titleOf(id, t), av:avHTML(pc, initials(titleOf(id, t)))}); } });
  Object.entries(officers()).filter(([, c]) => String(c) !== String(O.me) && allowedNo(c)).sort((a, b) => a[0].localeCompare(b[0], "cs"))
    .forEach(([n, c]) => { const id = dmId(O.me, c); if (!seen.has(id) && id !== S.tid) out.push({sec:"Soukromé zprávy", id, title:n, av:avHTML(String(c), initials(n))}); });
  return out;
}
function openFwd(mid){
  const list = fwdTargets(); closeSheet();
  const s = document.createElement("div"); s.className = "ch-sheet";
  let html = "", sec = "";
  list.forEach(x => { if (x.sec !== sec){ html += `<div class="ch-fs">${x.sec}</div>`; sec = x.sec; }
    html += `<button type="button" class="ch-act" data-chf="${esc(x.id)}">${x.av || ic(ICO.fwd)}<span>${esc(x.title)}${x.sub ? `<small>${esc(x.sub)}</small>` : ""}</span></button>`; });
  s.innerHTML = `<div role="dialog" aria-label="Přeposlat zprávu"><h3>Přeposlat do…</h3><div class="ch-fl">${html || `<p class="ch-empty">Není kam přeposlat.</p>`}</div>
    <button type="button" class="ch-act" data-chf="">${ic(ICO.close)}Zrušit</button></div>`;
  s.addEventListener("click", e => {
    if (e.target === s){ closeSheet(); return; }
    const b = e.target.closest("[data-chf]"); if (!b) return;
    closeSheet(); if (b.dataset.chf) forward(mid, b.dataset.chf, b.querySelector(":scope > span:last-child").firstChild.textContent);
  });
  document.body.appendChild(s);
}
async function forward(mid, tid, title){
  const ids = (S.groupOf && S.groupOf[mid]) || [mid];
  const list = ids.map(msgById).filter(x => x && !x.smazano && (x.text || x.image));
  if (!list.length) return;
  const gid = list.length > 1 ? Date.now().toString(36) + Math.random().toString(36).slice(2, 6) : null;
  try {
    for (const x of list){
      const data = {text:x.text || "", preposlano:{jmeno:(x.preposlano && x.preposlano.jmeno) || x.jmeno || nameOf(x.od)}};
      if (x.image) data.image = x.image;
      if (gid){ data.skupina = gid; data.skupinaN = list.length; }
      await writeMsg(data, tid);
    }
    toast(`Přeposláno – ${title}`, "Otevřít", () => CH.openThread(tid));
  } catch (e){ toast(e.code === "permission-denied" ? "Přeposlání zamítnuto pravidly." : "Přeposlání se nepovedlo."); }
}
function toast(text, act, fn){
  const old = document.querySelector(".ch-toast"); if (old) old.remove();
  const t = document.createElement("button"); t.type = "button"; t.className = "ch-toast";
  t.innerHTML = `<span>${esc(text)}</span>${act ? `<u>${esc(act)}</u>` : ""}`;
  t.addEventListener("click", () => { t.remove(); if (fn) fn(); });
  document.body.appendChild(t); setTimeout(() => t.remove(), 4000);
}

/* ---------- uložení fotky do telefonu ---------- */
function saveImage(dataUrl, k){
  const d = new Date(now()), p = n => String(n).padStart(2, "0");
  const name = `sluzby-foto-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}-${k + 1}.jpg`;
  let file = null;
  try {
    const [head, b64] = dataUrl.split(","), mime = (head.match(/data:([^;]+)/) || [])[1] || "image/jpeg";
    const bin = atob(b64), arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    file = new File([arr], name, {type:mime});
  } catch(e){}
  // iPhone: systémová nabídka sdílení → „Uložit obrázek“ (fotka jde do Fotek); jinde se fotka stáhne
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (ios && file && navigator.canShare && navigator.canShare({files:[file]})){
    navigator.share({files:[file]}).catch(() => {}); return;
  }
  const a = document.createElement("a"); a.href = file ? URL.createObjectURL(file) : dataUrl; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  if (file) setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast("Fotka uložena do Stažených souborů");
}
function goTo(mid){
  const el = document.querySelector(`.ch-m[data-mid="${CSS.escape(mid)}"]`); if (!el) return;
  el.scrollIntoView({block:"center", behavior:"smooth"}); el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 1600);
}

/* ---------- prohlížeč fotek (listování šipkami nebo přejetím prstem) ---------- */
function openGallery(list, i){
  if (!list.length) return;
  const old = document.querySelector(".ch-view"); if (old) old.remove();
  const v = document.createElement("div"); v.className = "ch-view"; v.setAttribute("role", "dialog"); v.setAttribute("aria-label", "Fotky");
  let k = i;
  const draw = () => {
    v.innerHTML = `<img src="${list[k]}" alt="Fotka ${k + 1} z ${list.length}">
      <button type="button" class="ch-vx" data-v="x" aria-label="Zavřít">${ic(ICO.close, 24)}</button>
      ${list.length > 1 ? `<button type="button" class="ch-vb l" data-v="-1" aria-label="Předchozí fotka" ${k === 0 ? "disabled" : ""}>${ic('<path d="M15 5l-7 7 7 7"/>', 26)}</button>
      <button type="button" class="ch-vb r" data-v="1" aria-label="Další fotka" ${k === list.length - 1 ? "disabled" : ""}>${ic('<path d="M9 5l7 7-7 7"/>', 26)}</button>
      <span class="ch-vn">${k + 1} / ${list.length}</span>` : ""}
      <button type="button" class="ch-vs" data-v="save">${ic(ICO.save, 20)}Uložit</button>`;
  };
  const go = d => { const n = k + d; if (n < 0 || n >= list.length) return; k = n; z = 1; tx = 0; ty = 0; draw(); };
  v.addEventListener("click", e => {
    const b = e.target.closest("[data-v]");
    if (b){ if (b.dataset.v === "x") close(); else if (b.dataset.v === "save") saveImage(list[k], k); else go(+b.dataset.v); return; }
    if (e.target === v && Date.now() - lastTouch > 700) close();
  });
  /* zvětšování jen fotky (dva prsty, dvojklik/dvojí ťuknutí, kolečko myši) – stránka se nezvětšuje */
  let z = 1, tx = 0, ty = 0, pinch = null, pan = null, sw = null, lastTap = 0, moved = false, lastTouch = 0;
  const img = () => v.querySelector("img");
  const clamp = () => {
    const el = img(); if (!el) return; if (z <= 1.01){ z = 1; tx = 0; ty = 0; return; }
    const mx = Math.max(0, (el.offsetWidth * z - v.clientWidth) / 2), my = Math.max(0, (el.offsetHeight * z - v.clientHeight) / 2);
    tx = Math.min(mx, Math.max(-mx, tx)); ty = Math.min(my, Math.max(-my, ty));
  };
  const apply = anim => { const el = img(); if (!el) return; el.style.transition = anim ? "transform .2s ease" : "none"; el.style.transform = `translate(${tx}px,${ty}px) scale(${z})`; };
  const zoomAt = (nz, cx, cy) => { // přiblížení kolem bodu (cx, cy) na obrazovce
    const el = img(); if (!el) return; nz = Math.min(5, Math.max(1, nz));
    const r = v.getBoundingClientRect(), ox = cx - r.left - r.width / 2, oy = cy - r.top - r.height / 2;
    tx = ox - (ox - tx) * nz / z; ty = oy - (oy - ty) * nz / z; z = nz; clamp();
  };
  const reset = () => { z = 1; tx = 0; ty = 0; };
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const mid = t => [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2];
  v.addEventListener("touchstart", e => {
    lastTouch = Date.now();
    if (e.target.closest("[data-v]")) return;
    e.preventDefault(); moved = false;
    if (e.touches.length === 2){ pinch = {d:dist(e.touches), z, m:mid(e.touches), tx, ty}; pan = null; sw = null; return; }
    const t = e.touches[0];
    if (z > 1) pan = {x:t.clientX, y:t.clientY, tx, ty}; else sw = {x:t.clientX, y:t.clientY};
  }, {passive:false});
  v.addEventListener("touchmove", e => {
    if (e.target.closest("[data-v]")) return;
    e.preventDefault();
    if (pinch && e.touches.length === 2){
      moved = true; const m = mid(e.touches);
      z = pinch.z; tx = pinch.tx + (m[0] - pinch.m[0]); ty = pinch.ty + (m[1] - pinch.m[1]);
      zoomAt(pinch.z * dist(e.touches) / pinch.d, m[0], m[1]); apply(false); return;
    }
    const t = e.touches[0];
    if (pan){ moved = true; tx = pan.tx + t.clientX - pan.x; ty = pan.ty + t.clientY - pan.y; clamp(); apply(false); }
    else if (sw && Math.hypot(t.clientX - sw.x, t.clientY - sw.y) > 10) moved = true;
  }, {passive:false});
  v.addEventListener("touchend", e => {
    if (e.target.closest("[data-v]")) return;
    if (pinch){ if (e.touches.length < 2){ pinch = null; clamp(); apply(true); if (e.touches.length === 1 && z > 1){ const t = e.touches[0]; pan = {x:t.clientX, y:t.clientY, tx, ty}; } } return; }
    if (e.touches.length) return;
    const t = e.changedTouches[0];
    if (sw && moved){ const dx = t.clientX - sw.x, dy = t.clientY - sw.y;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
      else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) close(); // přejetí dolů zavře
    }
    if (!moved){ // ťuknutí: dvojí ťuknutí přiblíží / oddálí, ťuknutí vedle fotky zavře
      const now = Date.now();
      if (now - lastTap < 300){ lastTap = 0; if (z > 1) reset(); else zoomAt(2.5, t.clientX, t.clientY); apply(true); }
      else { lastTap = now; const onImg = e.target === img(); setTimeout(() => { if (lastTap === now && !onImg && z === 1) close(); }, 300); }
    }
    pan = null; sw = null;
  });
  v.addEventListener("dblclick", e => { if (e.target.closest("[data-v]")) return; if (z > 1) reset(); else zoomAt(2.5, e.clientX, e.clientY); apply(true); });
  v.addEventListener("wheel", e => { e.preventDefault(); zoomAt(z * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY); apply(false); }, {passive:false});
  let md = null; // posun přiblížené fotky myší
  v.addEventListener("mousedown", e => { if (z > 1 && e.target === img()){ e.preventDefault(); md = {x:e.clientX, y:e.clientY, tx, ty}; } });
  const mm = e => { if (!md) return; tx = md.tx + e.clientX - md.x; ty = md.ty + e.clientY - md.y; clamp(); apply(false); }, mu = () => { md = null; };
  window.addEventListener("mousemove", mm); window.addEventListener("mouseup", mu);
  ["gesturestart", "gesturechange"].forEach(ev => v.addEventListener(ev, e => e.preventDefault())); // iOS: nezvětšovat stránku
  const key = e => { if (e.key === "ArrowLeft") go(-1); else if (e.key === "ArrowRight") go(1); };
  function close(){ v.remove(); document.removeEventListener("keydown", key); window.removeEventListener("mousemove", mm); window.removeEventListener("mouseup", mu); }
  document.addEventListener("keydown", key);
  draw(); document.body.appendChild(v);
}

/* ---------- události ---------- */
let lpT = null, lpFired = false, lpXY = null;
function bind(root){
  root.addEventListener("click", e => {
    if (lpFired){ lpFired = false; e.preventDefault(); e.stopPropagation(); return; }
    const c = x => e.target.closest(x);
    if (c("[data-chclose]")){ CH.close(); return; }
    if (c("[data-chback]")){ backToList(); return; }
    if (c("[data-chback-list]")){ if (S.pickHra && S.pkView){ S.pickHra = false; renderList(); return; } S.archive = false; S.pick = false; S.pickHra = false; S.pkView = false; renderList(); return; }
    if (c("[data-chpkhub]")){ S.pkView = true; renderList(); $("chList").scrollTop = 0; return; }
    const tb = c("[data-chtab]"); if (tb){ S.hubTab = tb.dataset.chtab; renderList(); return; }
    if (c("[data-chldai]")){ ldOpen(); return; }
    const ldo = c("[data-chldo]"); if (ldo){ ldoOpen(ldo.dataset.chldo); return; }
    const ldd = c("[data-chlddm]"); if (ldd){ S.pickHra = false; ldoChallenge(ldd.dataset.chlddm); return; }
    if (c("[data-chldpick]")){ S.pickHra = "ld"; S.pkView = true; renderList(); $("chList").scrollTop = 0; return; }
    const gms = c("[data-chgames]"); if (gms){ openGameSheet(gms.dataset.chgames); return; }
    const hgo = c("[data-chhg]"); if (hgo){ const [k, id] = hgo.dataset.chhg.split(":"); HG_OPEN[k](id); return; }
    const gdm = c("[data-chgdm]"); if (gdm){ S.pickHra = false; hgChallenge(gdm.dataset.chgdm, gdm.dataset.c, null, S.sdLv || "m"); return; }
    const gpk = c("[data-chgpick]"); if (gpk){ S.pickHra = gpk.dataset.chgpick; S.pkView = true; renderList(); $("chList").scrollTop = 0; return; }
    if (c("[data-chpxai]")){ pxOpenAI(); return; }
    const sdo = c("[data-chsd]"); if (sdo){ sdOpen(sdo.dataset.chsd); return; }
    const sdl = c("[data-chsdlv]"); if (sdl){ S.sdLv = sdl.dataset.chsdlv; renderList(); return; }
    if (c("[data-chsdnew]")){ const a = sdLoad(); if (a.solo && !a.solo.done && [...a.solo.cells].filter(x => x !== "0").length > [...a.solo.puzzle].filter(x => x !== "0").length && !confirm("Rozehraná hra o samotě se zahodí. Nová hra?")) return; sdNewSolo(S.sdLv || "m"); sdOpen("sam"); return; }
    if (c("[data-chshai]")){ shOpenAI(); return; }
    if (c("[data-charch]")){ S.archive = true; renderList(); $("chList").scrollTop = 0; return; }
    if (c("[data-chnew]")){ S.pick = true; renderList(); return; }
    const pkd = c("[data-chpkdm]"); if (pkd){ S.pickHra = false; pkChallenge(pkd.dataset.chpkdm); return; }
    const pkg = c("[data-chpk]"); if (pkg){ pkOpen(pkg.dataset.chpk); return; }
    if (c("[data-chpkai]")){ pkOpenAI(); return; }
    if (c("[data-chpkpick]")){ S.pickHra = true; S.pkView = true; renderList(); $("chList").scrollTop = 0; return; }
    const dm = c("[data-chdm]"); if (dm){ S.pick = false; CH.openThread(dmId(O.me, dm.dataset.chdm)); return; }
    const th = c("[data-cht]"); if (th){ CH.openThread(th.dataset.cht); return; }
    const vt = c("[data-chvote]"); if (vt){ const [mid, i] = vt.dataset.chvote.split(":"); pollVote(mid, +i); return; }
    const pe = c("[data-chpollend]"); if (pe){ pollEnd(pe.dataset.chpollend); return; }
    if (c("[data-chpoll]")){ openPollSheet(); return; }
    if (c("[data-chmap]")){ openAdrSheet(); return; }
    if (c("[data-chadrx]")){ S.adr = null; renderBar(); return; }
    if (c("[data-sgok]") && S.adrSug){ const {_t, ...a} = S.adrSug; S.adr = {...a, _t:S.tid}; S.adrSug = null; renderBar(); return; }
    if (c("[data-sgx]")){ const a = S.adrSug; S.adrSug = null; if (S.adrW) S.adrW.dismiss(a); renderBar(); return; }
    const ul = c("[data-chul]"); if (ul){ ulOpen(ul.dataset.chul); return; }
    const uln = c("[data-chuln]"); if (uln){ const nx = ulNext(+uln.dataset.chuln); if (nx) ulOpen(nx); return; }
    const sb = c("[data-chsend]"); if (sb){ if (sb.dataset.tt){ delete sb.dataset.tt; return; } send(); return; }
    if (c("[data-chphoto]")){ const f = $("chFile"); if (f) f.click(); return; }
    const us = c("[data-chunstage]");
    if (us){ const v = us.dataset.chunstage; if (v === "all") clearStage(); else { const x = S.stage.splice(+v, 1)[0]; if (x) URL.revokeObjectURL(x.url); } renderStage(); updDown(); return; }
    if (c("[data-chdown]")){ const mb = $("chMsgs"); if (mb){ mb.scrollTo({top:mb.scrollHeight, behavior:"smooth"}); } S.atBottom = true; S.newBelow = 0; updDown(); return; }
    if (c("[data-chcancel]")){ if (S.edit){ const ta = $("chText"); if (ta){ ta.value = ""; grow(ta); } } S.edit = null; S.reply = null; renderBar(); return; }
    if (c("[data-chmute]")){ const t = thread(S.tid); tref().set({muted:{[O.me]:!isMuted(t)}}, {merge:true}).catch(() => {}); return; }
    if (c("[data-chunpin]")){ tref().set({pinned:FV().delete()}, {merge:true}).catch(() => {}); return; }
    if (c("[data-chsearch]")){ S.searchOn = !S.searchOn; if (!S.searchOn) S.search = ""; renderHead(); renderMsgs(false); return; }
    const go = c("[data-chgo]"); if (go){ goTo(go.dataset.chgo); return; }
    const rx = c("[data-chrx]"); if (rx){ toggleRx(rx.dataset.mid, rx.dataset.chrx); return; }
    const mo = c("[data-chmore]"); if (mo){ openSheet(mo.dataset.chmore); return; }
    const own = c(".ch-m.mine .ch-bub"); if (own && !c("[data-chgal],a,.ch-q,.ch-rx")){ const mid = own.closest(".ch-m").dataset.mid; S.infoMid = S.infoMid === mid ? null : mid; renderMsgs(false); return; }
    const gl = c("[data-chgal]"); if (gl){ openGallery(S.gal[gl.dataset.chgal] || [], +gl.dataset.i || 0); return; }
  });
  // tlačítko odeslat nesmí vzít poli pro psaní fokus – jinak první klepnutí na iPhonu jen schová klávesnici
  // a okno se posune, takže se zpráva odešle až napodruhé; takhle zůstane klávesnice otevřená a odešle se hned
  ["pointerdown","mousedown","touchstart"].forEach(t => root.addEventListener(t, e => {
    if (e.target.closest("[data-chsend]") && document.activeElement && document.activeElement.id === "chText"){
      e.preventDefault();
      if (t === "touchstart"){ const sb = e.target.closest("[data-chsend]"); sb.dataset.tt = "1"; setTimeout(() => { delete sb.dataset.tt; }, 700); send(); }
    }
  }, {passive:false}));
  // dlouhé podržení zprávy = nabídka (mobil), pravé tlačítko = nabídka (počítač)
  root.addEventListener("pointerdown", e => {
    const rw = e.target.closest("#chList [data-cht]");
    if (rw){ lpFired = false; lpXY = [e.clientX, e.clientY]; rw.classList.add("hold");
      lpT = setTimeout(() => { lpFired = true; lpT = null; rw.classList.remove("hold"); if (navigator.vibrate) navigator.vibrate(12); openRowSheet(rw.dataset.cht); }, 480); return; }
    const m = e.target.closest(".ch-m[data-mid]"); if (!m || e.target.closest("button:not([data-chgal]),a")) return;
    lpFired = false; lpXY = [e.clientX, e.clientY];
    lpT = setTimeout(() => { lpFired = true; lpT = null; if (navigator.vibrate) navigator.vibrate(12); openSheet(m.dataset.mid); }, 480);
  });
  root.addEventListener("pointermove", e => { if (lpT && lpXY && Math.hypot(e.clientX - lpXY[0], e.clientY - lpXY[1]) > 10){ clearTimeout(lpT); lpT = null; } });
  ["pointerup","pointercancel","pointerleave"].forEach(t => root.addEventListener(t, () => { if (lpT){ clearTimeout(lpT); lpT = null; } document.querySelectorAll("#chList .hold").forEach(x => x.classList.remove("hold")); }));
  root.addEventListener("contextmenu", e => { if (e.target.closest("textarea,input")) return; e.preventDefault();
    const rw = e.target.closest("#chList [data-cht]"); if (rw){ if (!lpFired) openRowSheet(rw.dataset.cht); return; } const m = e.target.closest(".ch-m[data-mid]"); if (m && !lpFired) openSheet(m.dataset.mid); });
  root.addEventListener("selectstart", e => { if (!e.target.closest || !e.target.closest("textarea,input")) e.preventDefault(); });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && $("pkOv")){ pkClose(); return; }
    if (e.key === "Escape" && $("ldOv")){ ldClose(); return; }
    if (e.key === "Escape" && $("pxOv")){ pxClose(); return; }
    if (e.key === "Escape" && $("shOv")){ if (S.shPromo){ S.shPromo = null; shRender(); return; } shClose(); return; }
    if (e.key !== "Escape" || !S || !S.open) return;
    if (document.querySelector(".ch-view")){ document.querySelector(".ch-view").remove(); return; }
    if (document.querySelector(".ch-sheet")){ closeSheet(); return; }
    if (S.edit || S.reply){ S.edit = null; S.reply = null; renderBar(); return; }
    if (S.view === "thread" && !S.two){ backToList(); return; }
    CH.close();
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") markSeen(); beat(); hraBeat(); });
  window.addEventListener("pagehide", () => { if (S && S.hraKey){ S.hraKey = undefined; hraBeat(true); } });
  // administrace (HTML vkládá stránka, kliky se chytají tady)
  document.addEventListener("change", e => {
    const t = e.target.closest("[data-chadm-t]"); if (!t || !O || !O.isAdmin) return;
    const c = String(t.dataset.chadmT), list = testeri().filter(x => x !== c);
    if (t.checked) list.push(c);
    O.db.collection("nastaveni").doc("chat").set({testeri:list}, {merge:true}).catch(() => alert("Uložení zamítnuto pravidly Firestore."));
  });
  document.addEventListener("click", e => {
    const fx = e.target.closest("[data-chfx]");
    if (fx && O && O.isAdmin){
      if (!confirm("Odebrat fotku?")) return;
      O.db.collection("nastaveni").doc("chatFoto").set({fotky:{[fx.dataset.chfx]:FV().delete()}}, {merge:true}).catch(() => alert("Uložení zamítnuto pravidly Firestore."));
      return;
    }
    const fp = e.target.closest("[data-chfp]");
    if (fp && O && O.isAdmin){
      const key = fp.dataset.chfp, inp = document.createElement("input");
      inp.type = "file"; inp.accept = "image/*";
      inp.onchange = () => { const f = inp.files && inp.files[0]; if (!f) return;
        avatarFrom(f).then(url => O.db.collection("nastaveni").doc("chatFoto").set({fotky:{[key]:url}}, {merge:true}))
          .catch(err => alert(err && err.code === "permission-denied" ? "Uložení zamítnuto pravidly Firestore." : "Fotku se nepodařilo načíst.")); };
      inp.click(); return;
    }
    const b = e.target.closest("[data-chadm]"); if (!b || !O || !O.isAdmin) return;
    const v = b.dataset.chadm;
    if (v === "vsem" && !confirm("Spustit chat pro všechny strážníky?")) return;
    O.db.collection("nastaveni").doc("chat").set({vsem: v === "vsem"}, {merge:true}).catch(() => alert("Uložení zamítnuto pravidly Firestore."));
  });
}

/* ---------- administrace ---------- */
function avatarFrom(file){ // čtvercový výřez ze středu, 160 × 160 px JPEG (~10 kB)
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const side = Math.min(img.width, img.height), N = 160, c = document.createElement("canvas"); c.width = c.height = N;
      // u portrétů je obličej spíš v horní části – výřez se bere z horní třetiny
      const sx = (img.width - side) / 2, sy = img.height > img.width ? Math.min((img.height - side) / 3, img.height - side) : 0;
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, N, N); g.drawImage(img, sx, sy, side, side, 0, 0, N, N);
      res(c.toDataURL("image/jpeg", .82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("fotka")); };
    img.src = url;
  });
}
CH.adminHTML = function(){
  if (!O || !O.isAdmin) return "";
  if (S.set === undefined) return `<section class="ch-adm"><h3>Chat</h3><p>Načítám nastavení…</p></section>`;
  if (!S.set) return `<section class="ch-adm"><h3>Chat</h3><p>Nastavení chatu ještě není vytvořené (vytvoří se samo po načtení seznamu strážníků). Pokud se nevytvoří, chybí pravidla pro <code>nastaveni</code> ve Firestore.</p></section>`;
  const t = testeri(), list = Object.entries(officers()).sort((a, b) => a[0].localeCompare(b[0], "cs"));
  return `<section class="ch-adm"><h3>Chat</h3>
    <p>Stav: <b>${S.set.vsem ? "spuštěno pro všechny" : "testovací provoz – jen testeři"}</b></p>
    ${S.set.vsem ? `<button type="button" class="ch-ab sec" data-chadm="test">Vrátit jen testerům</button>` : `<button type="button" class="ch-ab" data-chadm="vsem">Spustit pro všechny</button>`}
    <p style="margin-top:12px">Testeři${S.set.vsem ? " (při spuštění pro všechny nehrají roli)" : ""}:</p>
    <div class="ch-tg">${list.map(([n, c]) => `<label><input type="checkbox" data-chadm-t="${esc(c)}" ${t.includes(String(c)) ? "checked" : ""}> ${esc(n)}</label>`).join("")}</div></section>
    <section class="ch-adm"><h3>Fotky v chatu</h3>
    <p>Klepni na kroužek a vyber fotku – ořízne se na čtverec a zmenší. Kdo fotku nemá, zůstanou mu iniciály.</p>
    <div class="ch-fg">${[["Zpráva všem", "vsichni"], ...list].map(([n, c]) => { const k = String(c), has = S.fotky && S.fotky[k];
      return `<div>${has ? `<span class="ch-av img" data-chfp="${esc(k)}" role="button" style="background-image:url('${has}')"></span><button type="button" class="ch-fx" data-chfx="${esc(k)}" aria-label="Odebrat fotku">✕</button>` : `<span class="ch-av${k === "vsichni" ? " all" : ""}" data-chfp="${esc(k)}" role="button">${esc(k === "vsichni" ? "VŠ" : initials(n))}</span>`}${esc(n)}</div>`; }).join("")}</div></section>`;
};

/* ================= piškvorky =================
   Hra s kolegou: piskvorky/{id}  hraci[č,č], x (kdo hraje ✕ a začíná), tah (kdo je na tahu), plocha (225 znaků . x o),
                  pocet, posledni, stav hraje|konec, vitez, vyhra[], vzdal, jmena{č:jméno}, vlakno, vytvoreno, zmeneno
   Výzva = zpráva v soukromém vlákně s polem hra:<id>; karta ve vlákně se kreslí z dokumentu hry.
   Hra proti počítači běží jen v telefonu (localStorage). */
var PK_ON = () => !!O; // hry vidí každý, kdo má povolený chat
const PN = 15, PNN = PN * PN, PK_EMPTY = ".".repeat(PNN);
// ikona Her (ovladač) – tmavá na žlutém kolečku, čitelná ve světlém i tmavém vzhledu
const GM_ICO = n => `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 7h10a4.5 4.5 0 0 1 4.4 5.4l-1 4.6a2.6 2.6 0 0 1-4.5 1.2L14 16h-4l-1.9 2.2a2.6 2.6 0 0 1-4.5-1.2l-1-4.6A4.5 4.5 0 0 1 7 7Z"/><path d="M7.5 9.8v4.4M5.3 12h4.4"/><circle cx="15.6" cy="10.8" r="1.2" fill="currentColor" stroke="none"/><circle cx="17.8" cy="13.2" r="1.2" fill="currentColor" stroke="none"/></svg>`;
const PK_ICO = (n, sw) => `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><path d="M12 2.5v19M2.5 12h19" stroke-width="${sw ? 1.4 : 1.2}" opacity=".55"/><path d="M4.6 4.6l3.8 3.8M8.4 4.6l-3.8 3.8" stroke-width="${sw ? 2.2 : 2}"/><circle cx="17.5" cy="17.5" r="2.4" stroke-width="${sw ? 2.2 : 2}"/></svg>`;
const PK_LVL = {1:"lehká", 2:"střední", 3:"těžká"};
const pkCol = i => String.fromCharCode(65 + (i % PN)), pkRow = i => Math.floor(i / PN) + 1;
const pkPos = i => `${pkCol(i)}${pkRow(i)}`;
function pkWin(b, i, s){
  const r = Math.floor(i / PN), c = i % PN;
  for (const [dr, dc] of [[0,1],[1,0],[1,1],[1,-1]]){
    const line = [i];
    for (let k = 1; k < 5; k++){ const rr = r + dr * k, cc = c + dc * k; if (rr < 0 || rr >= PN || cc < 0 || cc >= PN || b[rr * PN + cc] !== s) break; line.push(rr * PN + cc); }
    for (let k = 1; k < 5; k++){ const rr = r - dr * k, cc = c - dc * k; if (rr < 0 || rr >= PN || cc < 0 || cc >= PN || b[rr * PN + cc] !== s) break; line.unshift(rr * PN + cc); }
    if (line.length >= 5) return line;
  }
  return null;
}
/* počítač: každé volné pole u kamenů se ohodnotí podle všech pětic, do kterých patří (útok i obrana) */
const PK_W = [0, 1, 14, 160, 3000, 1e6];
function pkVal(b, i, s){
  const o = s === "x" ? "o" : "x", r = Math.floor(i / PN), c = i % PN; let sc = 0, fours = 0, threes = 0;
  for (const [dr, dc] of [[0,1],[1,0],[1,1],[1,-1]]){
    let best = 0;
    for (let k = -4; k <= 0; k++){
      let n = 1, ok = true;
      for (let j = 0; j < 5; j++){
        const rr = r + dr * (k + j), cc = c + dc * (k + j);
        if (rr < 0 || rr >= PN || cc < 0 || cc >= PN){ ok = false; break; }
        const v = b[rr * PN + cc];
        if (v === o){ ok = false; break; }
        if (v === s && (k + j) !== 0) n++;
      }
      if (ok){ sc += PK_W[n]; best = Math.max(best, n); }
    }
    if (best === 4) fours++; else if (best === 3) threes++;
  }
  if (fours >= 2 || (fours && threes)) sc += 5e4;   // dvojitá hrozba
  else if (threes >= 2) sc += 8e3;
  return sc;
}
function pkCands(b){
  const out = [];
  for (let i = 0; i < PNN; i++){
    if (b[i] !== ".") continue;
    const r = Math.floor(i / PN), c = i % PN; let near = false;
    for (let dr = -2; dr <= 2 && !near; dr++) for (let dc = -2; dc <= 2; dc++){
      const rr = r + dr, cc = c + dc; if (rr >= 0 && rr < PN && cc >= 0 && cc < PN && b[rr * PN + cc] !== "."){ near = true; break; }
    }
    if (near) out.push(i);
  }
  return out;
}
function pkAI(b, lvl){
  const me = "o", op = "x", cand = pkCands(b);
  if (!cand.length) return 7 * PN + 7;
  const sc = cand.map(i => { const a = pkVal(b, i, me), d = pkVal(b, i, op);
    return {i, a, d, v: lvl === 1 ? a + d * 0.6 : a * 1.08 + d}; }).sort((x, y) => y.v - x.v);
  const win = sc.find(x => x.a >= 1e6); if (win) return win.i;
  const block = sc.filter(x => x.d >= 1e6).sort((x, y) => y.a - x.a)[0];
  if (block && lvl > 1) return block.i;
  if (lvl === 1){ // lehká: občas nevidí nejlepší tah
    const top = sc.slice(0, 5); if (block && Math.random() < 0.75) return block.i;
    return top[Math.floor(Math.random() * Math.min(top.length, Math.random() < 0.5 ? 2 : 5))].i;
  }
  if (lvl === 3){ // těžká: u nejlepších tahů počítá i soupeřovu nejlepší odpověď
    const arr = b.slice ? b.slice() : [...b];
    let best = sc[0], bestV = -Infinity;
    sc.slice(0, 9).forEach(x => {
      arr[x.i] = me;
      let rep = 0; pkCands(arr).forEach(j => { const v = pkVal(arr, j, op) + pkVal(arr, j, me) * 0.5; if (v > rep) rep = v; });
      arr[x.i] = ".";
      const v = x.v - rep * 0.7;
      if (v > bestV){ bestV = v; best = x; }
    });
    return best.i;
  }
  const top = sc.filter(x => x.v >= sc[0].v * 0.97);
  return top[Math.floor(Math.random() * top.length)].i;
}
/* stav her s kolegy */
function pkMyTurn(g){ return g && g.stav === "hraje" && String(g.tah) === String(O.me); }
function pkPeer(g){ return (g.hraci || []).map(String).find(c => c !== String(O.me)) || ""; }
function pkSym(g, c){ return String(g.x) === String(c) ? "x" : "o"; }
function pkTurnCount(){ if (!PK_ON()) return 0; return Object.values(S.games || {}).filter(pkMyTurn).length; }
function pkActive(){ return Object.entries(S.games || {}).filter(([, g]) => g.stav === "hraje").sort((a, b) => (pkMyTurn(b[1]) - pkMyTurn(a[1])) || ms(b[1].zmeneno) - ms(a[1].zmeneno)); }
function pkGameWith(peer){ return pkActive().find(([, g]) => pkPeer(g) === String(peer)); }
function pkStatus(g){
  const peer = surname(nameOf(pkPeer(g)));
  if (g.stav === "konec"){
    if (!g.vitez) return "Remíza – plocha je plná";
    const me = String(g.vitez) === String(O.me);
    if (g.vzdal) return me ? `${peer} to vzdal – vyhrál jsi` : "Vzdal jsi";
    return me ? "Vyhrál jsi! 🏆" : `Vyhrál ${peer}`;
  }
  if (!g.pocet) return pkMyTurn(g) ? "Začínáš – jsi na tahu" : `Začíná ${peer}`;
  return pkMyTurn(g) ? "Jsi na tahu" : `Na tahu je ${peer}`;
}
function pkMini(b, last, win){
  let h = ""; for (let i = 0; i < PNN; i++){ const v = b[i]; h += `<i class="${v === "x" ? "X" : v === "o" ? "O" : ""}${i === last ? " l" : ""}${win && win.includes(i) ? " w" : ""}"></i>`; }
  return `<div class="pk-mini">${h}</div>`;
}
function pkCardHTML(id, m){
  const g = S.games && S.games[id];
  if (!g) return `<div class="pk-card"><b>${PK_ICO(18)} Piškvorky</b><small>Hra se načítá nebo už není k dispozici.</small></div>`;
  const xp = String(g.x), op = (g.hraci || []).map(String).find(c => c !== xp) || "";
  const nm = c => surname(nameOf(c));
  const title = g.stav === "konec" ? "Piškvorky – konec" : g.pocet ? `Piškvorky · tah ${g.pocet}` : "Piškvorky – výzva";
  const by = String(m.od), to = (g.hraci || []).map(String).find(c => c !== by) || "";
  const line = g.pocet ? `${nm(g.pocet % 2 ? xp : op)} táhl ${pkPos(g.posledni)} · ` : `${nm(by)} vs. ${nm(to)} · plocha 15×15, pět v řadě, začíná ${nm(xp)} (✕). `;
  const hot = pkMyTurn(g);
  return `<div class="pk-card"><b>${PK_ICO(18)} ${title}</b>${g.pocet ? pkMini(g.plocha, g.posledni, g.vyhra) : ""}
    <small>${esc(line)}<span class="${hot ? "hot" : ""}">${esc(pkStatus(g))}</span></small>
    <button type="button" class="pk-go" data-chpk="${esc(id)}">${g.stav === "konec" ? "Zobrazit hru" : hot ? (g.pocet ? "Pokračovat ve hře" : "Hrát") : "Otevřít hru"}</button></div>`;
}
function pkListHTML(){
  const act = pkActive(), ai = pkAIload();
  const rows = act.map(([id, g]) => `<button type="button" class="pk-row" data-chpk="${esc(id)}"><span>✕○ vs <b>${esc(shortName(nameOf(pkPeer(g))))}</b></span>${pkMyTurn(g) ? `<em>Jsi na tahu</em>` : `<small>na tahu je ${esc(surname(nameOf(pkPeer(g))))}</small>`}</button>`).join("")
    + (ai && ai.stav === "hraje" && ai.pocet ? `<button type="button" class="pk-row" data-chpkai><span>🖥️ <b>Počítač</b> · ${PK_LVL[ai.lvl] || "střední"}</span><small>tah ${ai.pocet}</small></button>` : "");
  return `<div class="ch-sec">Rozehrané hry</div><div class="pk-box">${rows || `<p class="ch-empty" style="margin:0 0 6px">Žádná rozehraná hra.</p>`}
    <div class="pk-btns"><button type="button" class="pk-b" data-chpkai>Hrát proti počítači</button><button type="button" class="pk-b sec" data-chpkpick>Výzva…</button></div></div>`;
}
const pkResOf = g => !g.vitez ? "r" : String(g.vitez) === String(O.me) ? "v" : "p";
const PK_RES = {v:"Výhra", p:"Prohra", r:"Remíza", z:"Vzdáno"};
function pkDate(t){ const d = new Date(t); return `${DOW_S[d.getDay()]} ${d.getDate()}. ${d.getMonth() + 1}.`; }
// celý přehled piškvorek (otevírá ikona v pravém horním rohu chatu): rozehrané, statistiky, odehrané hry
function pkHubHTML(){
  const done = Object.entries(S.games || {}).filter(([, g]) => g.stav === "konec").sort((a, b) => ms(b[1].zmeneno) - ms(a[1].zmeneno));
  const tot = {v:0, p:0, r:0}, per = {};
  done.forEach(([, g]) => { const r = pkResOf(g), c = pkPeer(g); tot[r]++; (per[c] = per[c] || {v:0, p:0, r:0})[r]++; });
  const ai = pkAIload() || {}, bl = ai.bl || {}, hist = ai.hist || [];
  const score = x => `<b class="pk-sv">${x.v}</b> : <b class="pk-sp">${x.p}</b>${x.r ? ` <small>(remízy ${x.r})</small>` : ""}`;
  const colleagues = done.length ? `<div class="pk-stat"><div class="pk-big"><span><b>${done.length}</b>odehráno</span><span class="v"><b>${tot.v}</b>výher</span><span class="p"><b>${tot.p}</b>proher</span><span><b>${tot.r}</b>remíz</span></div>
      ${Object.entries(per).sort((a, b) => (b[1].v + b[1].p + b[1].r) - (a[1].v + a[1].p + a[1].r)).map(([c, x]) => `<div class="pk-sr"><span>${avHTML(c, initials(nameOf(c)))}${esc(nameOf(c))}</span><span>${score(x)}</span></div>`).join("")}</div>`
    : `<p class="ch-empty">Zatím žádná dohraná hra s kolegou.</p>`;
  const levels = [1, 2, 3].filter(l => bl[l] && (bl[l].v + bl[l].p + bl[l].r));
  const old = ai.bil && (ai.bil.v + ai.bil.p) && !levels.length;
  const pc = levels.length || old
    ? `<div class="pk-stat">${levels.length ? levels.map(l => `<div class="pk-sr"><span>🖥️ ${PK_LVL[l]}</span><span>${score(bl[l])}</span></div>`).join("") : `<div class="pk-sr"><span>🖥️ celkem</span><span>${score({v:ai.bil.v, p:ai.bil.p, r:0})}</span></div>`}</div>`
    : `<p class="ch-empty">Zatím žádná dohraná hra proti počítači.</p>`;
  const games = [
    ...done.map(([id, g]) => ({at:ms(g.zmeneno), html:`<button type="button" class="pk-h" data-chpk="${esc(id)}"><span><b>${esc(shortName(nameOf(pkPeer(g))))}</b><small>${pkDate(ms(g.zmeneno))} · ${g.pocet || 0} tahů${g.vzdal ? " · vzdáno" : ""}</small></span><i class="r-${pkResOf(g)}">${PK_RES[pkResOf(g)]}</i></button>`})),
    ...hist.map(h => ({at:h.at, html:`<div class="pk-h"><span><b>🖥️ Počítač · ${PK_LVL[h.lvl] || ""}</b><small>${pkDate(h.at)} · ${h.n} tahů</small></span><i class="r-${h.r === "z" ? "p" : h.r}">${PK_RES[h.r]}</i></div>`}))
  ].sort((a, b) => b.at - a.at).slice(0, 30);
  return pkListHTML()
    + `<div class="ch-sec">Statistiky – proti kolegům</div>${colleagues}`
    + `<div class="ch-sec">Statistiky – proti počítači</div>${pc}`
    + `<div class="ch-sec">Odehrané hry</div>${games.length ? `<div class="pk-hist">${games.map(x => x.html).join("")}</div>` : `<p class="ch-empty">Zatím žádné.</p>`}`;
}
/* výzva a tahy */
async function pkChallenge(peer){
  peer = String(peer);
  const ex = pkGameWith(peer); if (ex){ pkOpen(ex[0]); return; }
  const tid = dmId(O.me, peer), ref = O.db.collection("piskvorky").doc(), fv = FV();
  const g = {hraci:[String(O.me), peer], x:String(O.me), tah:String(O.me), plocha:PK_EMPTY, pocet:0, posledni:-1, stav:"hraje", vitez:null, vyhra:[],
    jmena:{[String(O.me)]:meName(), [peer]:nameOf(peer)}, vlakno:tid, vytvoreno:fv.serverTimestamp(), zmeneno:fv.serverTimestamp()};
  try {
    await ref.set(g);
    S.games = {...(S.games || {}), [ref.id]:{...g, vytvoreno:now(), zmeneno:now()}};
    await writeMsg({text:"🎮 Vyzývám tě na piškvorky", hra:ref.id}, tid);
    CH.openThread(tid); pkOpen(ref.id);
  } catch (e){ toast(e.code === "permission-denied" ? "Hru nejde založit – chybí pravidla Firestore pro piškvorky." : "Výzvu se nepodařilo odeslat."); }
}
async function pkRematch(id){
  const g = S.games[id]; if (!g) return;
  const peer = pkPeer(g), tid = dmId(O.me, peer), ref = O.db.collection("piskvorky").doc(), fv = FV();
  const x = String(g.x) === String(O.me) ? peer : String(O.me); // v odvetě začíná druhý hráč
  const n = {hraci:[String(O.me), peer], x, tah:x, plocha:PK_EMPTY, pocet:0, posledni:-1, stav:"hraje", vitez:null, vyhra:[],
    jmena:{[String(O.me)]:meName(), [peer]:nameOf(peer)}, vlakno:tid, odveta:id, vytvoreno:fv.serverTimestamp(), zmeneno:fv.serverTimestamp()};
  try {
    await ref.set(n); S.games = {...S.games, [ref.id]:{...n, vytvoreno:now(), zmeneno:now()}};
    await writeMsg({text:"🎮 Odveta v piškvorkách!", hra:ref.id}, tid);
    pkOpen(ref.id);
  } catch (e){ toast("Odvetu se nepodařilo založit."); }
}
async function pkMove(id, i){
  const ref = O.db.collection("piskvorky").doc(id), me = String(O.me);
  S.pkBusy = true; pkRender();
  try {
    let res = null;
    await O.db.runTransaction(async tx => {
      const s = await tx.get(ref); const g = s.data();
      if (!g || g.stav !== "hraje" || String(g.tah) !== me) throw new Error("tah");
      const b = g.plocha.split(""); if (b[i] !== ".") throw new Error("obsazeno");
      const sym = pkSym(g, me); b[i] = sym;
      const w = pkWin(b, i, sym), full = !b.includes(".");
      res = {plocha:b.join(""), posledni:i, pocet:(g.pocet || 0) + 1, tah:w || full ? null : pkPeer(g),
        stav:w || full ? "konec" : "hraje", vitez:w ? me : null, vyhra:w || [], zmeneno:FV().serverTimestamp()};
      tx.update(ref, res);
    });
    if (res) S.games[id] = {...S.games[id], ...res, zmeneno:now()};
    S.pkSel = null;
  } catch (e){ toast(e.message === "tah" ? "Teď nejsi na tahu." : e.message === "obsazeno" ? "Pole je obsazené." : "Tah se nepodařilo uložit."); }
  S.pkBusy = false; pkRender(); updBadge(); if (S.open){ renderList(); if (S.tid) renderMsgs(false); }
}
async function pkResign(id){
  const g = S.games[id]; if (!g || g.stav !== "hraje") return;
  if (!confirm("Opravdu to vzdát?")) return;
  const upd = {stav:"konec", tah:null, vitez:pkPeer(g), vzdal:String(O.me), zmeneno:FV().serverTimestamp()};
  try { await O.db.collection("piskvorky").doc(id).update(upd); S.games[id] = {...g, ...upd}; pkRender(); updBadge(); } catch (e){ toast("Nepodařilo se uložit."); }
}
/* hra proti počítači – jen v tomto zařízení */
function pkAIload(){ try { return JSON.parse(localStorage.getItem("pkAI") || "null"); } catch (e){ return null; } }
function pkAIsave(g){ try { localStorage.setItem("pkAI", JSON.stringify(g)); } catch (e){} }
function pkAInew(lvl){ const old = pkAIload() || {}; return {plocha:PK_EMPTY, pocet:0, posledni:-1, stav:"hraje", vitez:null, vyhra:[], lvl:lvl || old.lvl || 2,
  bil:old.bil || {v:0, p:0}, bl:old.bl || {}, hist:old.hist || [], ty:old.ty === "x" ? "o" : "x"}; }
// zápis výsledku hry proti počítači: v = výhra, p = prohra, r = remíza, z = vzdáno (počítá se jako prohra)
function pkAIrec(g, r){
  g.bil = g.bil || {v:0, p:0}; g.bl = g.bl || {}; g.hist = g.hist || [];
  const L = g.bl[g.lvl] = g.bl[g.lvl] || {v:0, p:0, r:0};
  if (r === "v"){ g.bil.v++; L.v++; } else if (r === "r"){ L.r++; g.bil.r = (g.bil.r || 0) + 1; } else { g.bil.p++; L.p++; }
  g.hist.unshift({at:Date.now(), lvl:g.lvl, r, n:g.pocet}); g.hist = g.hist.slice(0, 40);
}
function pkAIstep(g){ // počítač táhne (hraje „o“)
  const b = g.plocha.split(""), i = pkAI(b, g.lvl); b[i] = "o";
  const w = pkWin(b, i, "o");
  Object.assign(g, {plocha:b.join(""), posledni:i, pocet:g.pocet + 1});
  if (w){ g.stav = "konec"; g.vitez = "pc"; g.vyhra = w; pkAIrec(g, "p"); }
  else if (!b.includes(".")){ g.stav = "konec"; g.vitez = null; pkAIrec(g, "r"); }
}
function pkAImove(i){
  const g = S.pkAI; if (!g || g.stav !== "hraje" || g.plocha[i] !== "." || S.pkBusy) return;
  const b = g.plocha.split(""); b[i] = "x";
  const w = pkWin(b, i, "x");
  Object.assign(g, {plocha:b.join(""), posledni:i, pocet:g.pocet + 1}); S.pkSel = null;
  if (w){ g.stav = "konec"; g.vitez = "ty"; g.vyhra = w; pkAIrec(g, "v"); pkAIsave(g); pkRender(); return; }
  if (!b.includes(".")){ g.stav = "konec"; pkAIrec(g, "r"); pkAIsave(g); pkRender(); return; }
  S.pkBusy = true; pkAIsave(g); pkRender();
  setTimeout(() => { pkAIstep(g); S.pkBusy = false; pkAIsave(g); pkRender(); }, 380);
}
/* hrací okno */
function pkOpen(id){ S.pkId = id; S.pkSel = null; pkMount(); pkRender(); hraBeat(); }
function pkOpenAI(){
  let g = pkAIload(); if (!g || g.stav !== "hraje") g = pkAInew(); // „ty“: x = začínáš ty, o = začíná počítač (střídá se)
  S.pkAI = g; S.pkId = "ai"; S.pkSel = null;
  if (g.pocet === 0 && g.ty === "o"){ pkAIstep(g); pkAIsave(g); }
  pkMount(); pkRender();
}
function pkClose(){ const v = $("pkOv"); if (v) v.remove(); document.querySelectorAll(".pk-cel").forEach(x => x.remove()); presStop(); S.pkId = null; S.pkSel = null; hraBeat(); if (S.open && S.view === "list") renderList(); }
function pkMount(){
  if ($("pkOv")) return;
  const v = document.createElement("div"); v.className = "pk-ov" + (O.desk ? " desk" : ""); v.id = "pkOv";
  v.setAttribute("role", "dialog"); v.setAttribute("aria-label", "Piškvorky");
  document.body.appendChild(v);
  v.addEventListener("click", e => {
    const c = x => e.target.closest(x);
    if (c("[data-pkx]")){ pkClose(); return; }
    const cell = c("[data-pki]");
    if (cell){ const i = +cell.dataset.pki, g = pkCur(); if (!g || !pkCanMove(g) || g.plocha[i] !== ".") return;
      if (O.desk || S.pkSel === i){ pkDo(i); return; } // na počítači tah hned, na telefonu druhým klepnutím nebo tlačítkem
      S.pkSel = i; pkRender(); return; }
    if (c("[data-pkmove]")){ if (S.pkSel != null) pkDo(S.pkSel); return; }
    if (c("[data-pkresign]")){ pkResign(S.pkId); return; }
    if (c("[data-pkre]")){ pkRematch(S.pkId); return; }
    if (c("[data-pkchat]")){ const g = S.games[S.pkId]; pkClose(); if (g) CH.openThread(g.vlakno || dmId(O.me, pkPeer(g))); return; }
    const lv = c("[data-pklvl]"); if (lv){ const g = S.pkAI; if (g.pocet && g.stav === "hraje" && !confirm("Změnou obtížnosti začne nová hra. Pokračovat?")) return;
      S.pkAI = pkAInew(+lv.dataset.pklvl); S.pkAI.ty = g.ty; if (S.pkAI.ty === "o") pkAIstep(S.pkAI); pkAIsave(S.pkAI); S.pkSel = null; pkRender(); return; }
    if (c("[data-pknew]")){ const g = S.pkAI; if (g.stav === "hraje" && g.pocet > 1 && !confirm("Rozehraná hra se zahodí. Nová hra?")) return;
      if (g.stav === "hraje" && g.pocet > 1){ pkAIrec(g, "z"); pkAIsave(g); }
      S.pkAI = pkAInew(g.lvl); if (S.pkAI.ty === "o") pkAIstep(S.pkAI); pkAIsave(S.pkAI); S.pkSel = null; pkRender(); return; }
  });
}
function pkCur(){ return S.pkId === "ai" ? S.pkAI : S.games && S.games[S.pkId]; }
function pkCanMove(g){ return !S.pkBusy && g.stav === "hraje" && (S.pkId === "ai" ? true : pkMyTurn(g)); }
function pkDo(i){ if (S.pkId === "ai") pkAImove(i); else pkMove(S.pkId, i); }
/* vítězná pětice: čára přes kameny (u obou hráčů) + oslava s pohárem jen u vítěze, jednou na hru */
function pkCelLoad(){ try { return JSON.parse(localStorage.getItem("pkCel") || "[]"); } catch (e){ return []; } }
function pkLineSVG(g, ai){
  const w = (g.vyhra || []).map(Number).sort((a, b) => a - b); if (g.stav !== "konec" || w.length < 5) return "";
  const P = i => [i % PN + .5, Math.floor(i / PN) + .5], a = P(w[0]), b = P(w[w.length - 1]), dx = (b[0] - a[0]) * .1, dy = (b[1] - a[1]) * .1;
  const won = ai ? g.vitez === "ty" : String(g.vitez) === String(O.me);
  const key = (ai ? "ai" : S.pkId) + ":" + w.join("."), fresh = !pkCelLoad().includes(key);
  if (fresh) setTimeout(() => pkCelebrate(key, won), 0);
  return `<svg class="pk-line${won ? " won" : ""}${fresh ? " anim" : ""}" viewBox="0 0 ${PN} ${PN}" preserveAspectRatio="none" aria-hidden="true"><line x1="${a[0] - dx}" y1="${a[1] - dy}" x2="${b[0] + dx}" y2="${b[1] + dy}" pathLength="1"/></svg>`;
}
function pkFreshWin(g, ai){
  const w = (g.vyhra || []).map(Number).sort((a, b) => a - b); if (g.stav !== "konec" || w.length < 5) return false;
  return (ai ? g.vitez === "ty" : String(g.vitez) === String(O.me)) && !pkCelLoad().includes((ai ? "ai" : S.pkId) + ":" + w.join("."));
}
function pkCelebrate(key, won){
  const L = pkCelLoad(); if (L.includes(key)) return;
  L.push(key); try { localStorage.setItem("pkCel", JSON.stringify(L.slice(-60))); } catch (e){}
  const v = $("pkOv"); if (!v || !won) return;
  const d = document.createElement("div"); d.className = "pk-cel";
  d.innerHTML = `<div class="pk-cel-in"><div class="pk-rays">${Array.from({length:12}, (_, i) => `<i style="transform:rotate(${i * 30}deg)"></i>`).join("")}</div>
    <svg class="pk-tro" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M10 17h4v3h-4z"/></svg><b>Vyhrál jsi!</b></div>`;
  const off = () => { d.classList.add("off"); setTimeout(() => d.remove(), 450); };
  d.addEventListener("click", off); document.body.appendChild(d); setTimeout(off, 3200);
}
function pkRender(){
  const v = $("pkOv"); if (!v) return;
  const ai = S.pkId === "ai", g = pkCur();
  if (!g){ v.innerHTML = `<div class="pk-top"><button type="button" class="pk-back" data-pkx aria-label="Zavřít">‹</button><b>Piškvorky</b></div><p class="pk-st">Hra se načítá…</p>`; return; }
  const me = String(O.me), peer = ai ? null : pkPeer(g);
  const mySym = ai ? "x" : pkSym(g, me);
  const turnMe = ai ? g.stav === "hraje" && !S.pkBusy : pkMyTurn(g);
  const pl = (sym, name, on) => `<span class="pk-p${on ? " on" : ""}"><span class="${sym === "x" ? "X" : "O"}">${sym === "x" ? "✕" : "O"}</span>${esc(name)}</span>`;
  const left = ai ? pl("x", "Ty", turnMe) : pl(mySym, `${surname(meName())} (ty)`, turnMe);
  const right = ai ? pl("o", "🖥️ Počítač", g.stav === "hraje" && S.pkBusy) : pl(mySym === "x" ? "o" : "x", surname(nameOf(peer)), g.stav === "hraje" && !turnMe);
  let st;
  if (ai) st = g.stav === "konec" ? (g.vitez === "ty" ? "Vyhrál jsi! 🏆" : g.vitez === "pc" ? "Vyhrál počítač" : "Remíza") : S.pkBusy ? "Počítač přemýšlí…" : "Jsi na tahu";
  else st = S.pkBusy ? "Ukládám tah…" : pkStatus(g);
  const win = g.vyhra || [], can = pkCanMove(g);
  let cells = "";
  for (let i = 0; i < PNN; i++){
    const x = g.plocha[i], sel = S.pkSel === i && x === ".";
    cells += `<button type="button" class="pk-c${i === g.posledni ? " last" : ""}${win.includes(i) ? " win" : ""}${sel ? " sel" : ""}" data-pki="${i}" aria-label="${pkPos(i)}${x === "x" ? " křížek" : x === "o" ? " kolečko" : ""}"${!can || x !== "." ? " tabindex=\"-1\"" : ""}>${x === "x" ? `<span class="X">✕</span>` : x === "o" ? `<span class="O">O</span>` : sel ? `<span class="${mySym === "x" ? "X" : "O"} ghost">${mySym === "x" ? "✕" : "O"}</span>` : ""}</button>`;
  }
  const cap = ai ? `Obtížnost: ${[1,2,3].map(l => `<button type="button" class="pk-l${g.lvl === l ? " on" : ""}" data-pklvl="${l}">${PK_LVL[l]}</button>`).join(" · ")}<br>Bilance (${PK_LVL[g.lvl]}) ${((g.bl || {})[g.lvl] || {v:0}).v} : ${((g.bl || {})[g.lvl] || {p:0}).p}`
    : g.stav === "hraje" ? (O.desk ? "Klepni na pole a tah se zahraje. Žlutě je poslední tah." : "Klepni na pole a potvrď <b>Táhnout</b> (nebo klepni na stejné pole ještě jednou). Žlutě je poslední tah.") : "";
  const btns = ai ? `<button type="button" class="pk-b sec" data-pkx>Zpět</button>${g.stav === "hraje" && !O.desk ? `<button type="button" class="pk-b" data-pkmove ${S.pkSel == null || !can ? "disabled" : ""}>Táhnout</button>` : ""}<button type="button" class="pk-b${g.stav === "konec" ? "" : " sec"}" data-pknew>Nová hra</button>`
    : g.stav === "hraje" ? `<button type="button" class="pk-b sec" data-pkresign>Vzdát</button><button type="button" class="pk-b sec" data-pkchat>Chat</button>${O.desk ? "" : `<button type="button" class="pk-b" data-pkmove ${S.pkSel == null || !can ? "disabled" : ""}>Táhnout</button>`}`
    : `<button type="button" class="pk-b sec" data-pkchat>Chat</button><button type="button" class="pk-b" data-pkre>Odveta</button>`;
  v.innerHTML = `<div class="pk-in"><div class="pk-top"><button type="button" class="pk-back" data-pkx aria-label="Zavřít hru">‹</button><b>${ai ? "Piškvorky · počítač" : "Piškvorky"}</b><span class="pk-n">tah ${g.pocet || 0}</span></div>
    <div class="pk-pl">${left}${right}</div>${ai ? "" : presHTML(peer, "pisk:" + S.pkId)}
    <p class="pk-st${(ai ? g.vitez === "ty" : String(g.vitez) === me) ? " win" : ""}">${esc(st)}</p>
    <div class="pk-board${can ? " can" : ""}${pkFreshWin(g, ai) ? " cel" : ""}">${cells}${pkLineSVG(g, ai)}</div>
    <p class="pk-cap">${cap}</p>
    <div class="pk-btns">${btns}</div></div>`;
}

/* ================= lodě (proti počítači) =================
   Plocha 10×10, flotila 5 lodí (21 polí), lodě se nesmí dotýkat ani rohem. Kdo trefí, střílí znovu.
   Stav hry je jen v tomto zařízení (localStorage „ldAI“). Výstřely: . neznámé, w voda, h zásah, s potopená loď. */
const LN = 10, LNN = 100, LCOL = "ABCDEFGHIJ";
const LD_SHIPS = [
  {id:"L", nazev:"Letadlová loď", cells:[[1,0],[1,1],[1,2],[1,3],[1,4],[0,1],[0,3]]},
  {id:"T", nazev:"Bitevní loď", cells:[[1,0],[1,1],[1,2],[0,1]]},
  {id:"K", nazev:"Křižník", cells:[[0,0],[0,1],[0,2],[0,3]]},
  {id:"C", nazev:"Ponorka", cells:[[0,0],[0,1],[1,0],[1,1]]},
  {id:"Č", nazev:"Člun", cells:[[0,0],[0,1]]}
];
const ldPos = i => `${LCOL[i % LN]}${Math.floor(i / LN) + 1}`;
function ldNorm(cells){ const r0 = Math.min(...cells.map(c => c[0])), c0 = Math.min(...cells.map(c => c[1])); return cells.map(([r, c]) => [r - r0, c - c0]).sort((a, b) => a[0] - b[0] || a[1] - b[1]); }
// všechny 4 otočení tvaru (bez duplicit)
function ldRots(cells){
  const out = []; let cur = ldNorm(cells);
  for (let k = 0; k < 4; k++){ const key = JSON.stringify(cur); if (!out.some(x => JSON.stringify(x) === key)) out.push(cur); cur = ldNorm(cur.map(([r, c]) => [c, -r])); }
  return out;
}
const LD_ROTS = Object.fromEntries(LD_SHIPS.map(s => [s.id, ldRots(s.cells)]));
function ldCellsAt(shape, at){ // at = index levého horního rohu
  const r0 = Math.floor(at / LN), c0 = at % LN, out = [];
  for (const [r, c] of shape){ const rr = r0 + r, cc = c0 + c; if (rr < 0 || rr >= LN || cc < 0 || cc >= LN) return null; out.push(rr * LN + cc); }
  return out;
}
function ldNear(i){ const r = Math.floor(i / LN), c = i % LN, o = [];
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++){ const rr = r + dr, cc = c + dc; if ((dr || dc) && rr >= 0 && rr < LN && cc >= 0 && cc < LN) o.push(rr * LN + cc); }
  return o; }
// může loď stát na těchto polích? (v ploše, nepřekrývá a nedotýká se jiných lodí)
function ldFree(fleet, cells, skipId){
  const taken = new Set(); fleet.forEach(s => { if (s.id !== skipId && s.cells) s.cells.forEach(i => taken.add(i)); });
  return cells.every(i => !taken.has(i) && ldNear(i).every(j => !taken.has(j)));
}
function ldRandomFleet(){
  for (let attempt = 0; attempt < 200; attempt++){
    const fleet = []; let ok = true;
    for (const s of LD_SHIPS){
      let placed = false;
      for (let t = 0; t < 400 && !placed; t++){
        const rot = Math.floor(Math.random() * LD_ROTS[s.id].length), cells = ldCellsAt(LD_ROTS[s.id][rot], Math.floor(Math.random() * LNN));
        if (cells && ldFree(fleet, cells)){ fleet.push({id:s.id, rot, cells}); placed = true; }
      }
      if (!placed){ ok = false; break; }
    }
    if (ok) return fleet;
  }
  return null;
}
/* výstřel na flotilu: vrátí {res:"w"|"h"|"s", ship} a zapíše do řetězce výstřelů (včetně vody kolem potopené lodi) */
function ldFire(shots, fleet, i){
  const a = shots.split(""), ship = fleet.find(s => s.cells.includes(i));
  if (!ship){ a[i] = "w"; return {shots:a.join(""), res:"w"}; }
  a[i] = "h";
  if (ship.cells.every(j => a[j] === "h" || a[j] === "s")){
    ship.cells.forEach(j => { a[j] = "s"; ldNear(j).forEach(k => { if (a[k] === ".") a[k] = "w"; }); });
    return {shots:a.join(""), res:"s", ship};
  }
  return {shots:a.join(""), res:"h", ship};
}
const ldAllSunk = (shots, fleet) => fleet.every(s => s.cells.every(i => shots[i] === "s"));
/* počítač: lehká = náhodně; střední = po zásahu dobíjí okolí, jinak šachovnice; těžká = hustota možných poloh zbývajících lodí */
function ldAIshot(shots, lvl, sunkIds){
  const unk = []; for (let i = 0; i < LNN; i++) if (shots[i] === ".") unk.push(i);
  const hits = []; for (let i = 0; i < LNN; i++) if (shots[i] === "h") hits.push(i);
  const pick = a => a[Math.floor(Math.random() * a.length)];
  if (lvl === 1) return pick(unk);
  if (lvl === 2){
    if (hits.length){
      const nb = new Set(); hits.forEach(h => { const r = Math.floor(h / LN), c = h % LN;
        [[1,0],[-1,0],[0,1],[0,-1]].forEach(([dr, dc]) => { const rr = r + dr, cc = c + dc; if (rr >= 0 && rr < LN && cc >= 0 && cc < LN && shots[rr * LN + cc] === ".") nb.add(rr * LN + cc); }); });
      if (nb.size) return pick([...nb]);
    }
    const par = unk.filter(i => (Math.floor(i / LN) + i % LN) % 2 === 0);
    return pick(par.length ? par : unk);
  }
  const score = new Array(LNN).fill(0), left = LD_SHIPS.filter(s => !sunkIds.includes(s.id));
  for (const s of left) for (const shape of LD_ROTS[s.id]) for (let at = 0; at < LNN; at++){
    const cells = ldCellsAt(shape, at); if (!cells) continue;
    let bad = false, nh = 0;
    for (const i of cells){ const v = shots[i]; if (v === "w" || v === "s"){ bad = true; break; } if (v === "h") nh++; }
    if (bad) continue;
    const w = nh ? 1 + nh * 40 : 1;
    for (const i of cells) if (shots[i] === ".") score[i] += w;
  }
  let best = -1, cand = [];
  unk.forEach(i => { if (score[i] > best){ best = score[i]; cand = [i]; } else if (score[i] === best) cand.push(i); });
  return pick(cand.length ? cand : unk);
}
/* stav */
function ldLoad(){ try { return JSON.parse(localStorage.getItem("ldAI") || "null"); } catch (e){ return null; } }
function ldSave(g){ if (g && g.online){ ldoLocalSave(g.online, {my:g.my, sel:g.sel, rot:g.rot}); return; } try { localStorage.setItem("ldAI", JSON.stringify(g)); } catch (e){} }
function ldNew(lvl){
  const o = ldLoad() || {};
  return {faze:"rozmisteni", lvl:lvl || o.lvl || 2, my:[], pc:[], myShots:".".repeat(LNN), pcShots:".".repeat(LNN), tah:"ty",
    zacina:o.zacina === "ty" ? "pc" : "ty", n:0, zas:0, last:-1, pcLast:-1, vitez:null, sel:"L", rot:{},
    bl:o.bl || {}, hist:o.hist || []};
}
function ldRec(g, r){
  const L = g.bl[g.lvl] = g.bl[g.lvl] || {v:0, p:0, s:0, z:0};
  if (r === "v") L.v++; else L.p++;
  L.s += g.n; L.z += g.zas;
  g.hist.unshift({at:Date.now(), lvl:g.lvl, r, n:g.n, z:g.zas}); g.hist = g.hist.slice(0, 40);
}
const ldSunkIds = (shots, fleet) => fleet.filter(s => s.cells.every(i => shots[i] === "s")).map(s => s.id);
/* okno hry */
function ldOpen(){
  let g = ldLoad(); if (!g || g.faze === "konec" || !g.faze) g = ldNew();
  S.ld = g; S.ldSel = null; S.ldMsg = "";
  if (!$("ldOv")){
    const v = document.createElement("div"); v.className = "pk-ov ld" + (O.desk ? " desk" : ""); v.id = "ldOv";
    v.setAttribute("role", "dialog"); v.setAttribute("aria-label", "Lodě");
    document.body.appendChild(v); v.addEventListener("click", ldClick);
  }
  ldRender();
  if (g.faze === "hra" && g.tah === "pc" && !S.ldBusy) ldPcTurn(); // hra zavřená během tahu počítače
}
function ldClose(){ const v = $("ldOv"); if (v) v.remove(); presStop(); S.ld = null; S.ldoBusy = false; clearTimeout(S.ldoT); hraBeat(); if (S.open && S.view === "list") renderList(); }
function ldClick(e){
  const c = x => e.target.closest(x), g = S.ld; if (!g) return;
  if (c("[data-ldx]")){ ldClose(); return; }
  if (g.online){
    const og = (S.lodeG || {})[g.online];
    if (c("[data-ldchat]")){ const t = og && og.vlakno; ldClose(); if (t) CH.openThread(t); return; }
    if (g.faze === "online"){
      const cell = c("[data-lde]");
      if (cell){ const i = +cell.dataset.lde, sh = ((og && og.strely) || {})[ldoMe()] || ".".repeat(LNN); if (!ldoMyTurn(og) || S.ldoBusy || sh[i] !== ".") return;
        if (O.desk || S.ldSel === i){ ldoShoot(i); return; } S.ldSel = i; ldRender(); return; }
      if (c("[data-ldfire]")){ if (S.ldSel != null) ldoShoot(S.ldSel); return; }
      if (c("[data-ldgiveup]")){ ldoGiveUp(); return; }
      if (c("[data-ldre]") && og){ const p = ldoOpp(og); ldClose(); ldoChallenge(p, g.online); return; }
      return;
    }
  }
  if (g.faze === "rozmisteni"){
    const sh = c("[data-ldship]"); if (sh){ g.sel = sh.dataset.ldship; S.ldMsg = ""; ldSave(g); ldRender(); return; }
    if (c("[data-ldrot]")){ ldRotate(); return; }
    if (c("[data-ldrnd]")){ const f = ldRandomFleet(); if (f){ g.my = f; g.sel = null; S.ldMsg = ""; ldSave(g); ldRender(); } return; }
    if (c("[data-ldclr]")){ g.my = []; g.sel = "L"; S.ldMsg = ""; ldSave(g); ldRender(); return; }
    if (c("[data-ldgo]")){ if (g.online) ldoReady(); else ldStart(); return; }
    const cell = c("[data-ldm]"); if (cell){ ldPlace(+cell.dataset.ldm); return; }
    const lv = c("[data-ldlvl]"); if (lv){ g.lvl = +lv.dataset.ldlvl; ldSave(g); ldRender(); return; }
    return;
  }
  if (g.faze === "hra"){
    const cell = c("[data-lde]");
    if (cell){ const i = +cell.dataset.lde; if (g.tah !== "ty" || S.ldBusy || g.myShots[i] !== ".") return;
      if (O.desk || S.ldSel === i){ ldShoot(i); return; } S.ldSel = i; ldRender(); return; }
    if (c("[data-ldfire]")){ if (S.ldSel != null) ldShoot(S.ldSel); return; }
    if (c("[data-ldgiveup]")){ ldGiveUp(); return; }
    return;
  }
  if (c("[data-ldnew]")){ S.ld = ldNew(g.lvl); S.ld.bl = g.bl; S.ld.hist = g.hist; S.ld.zacina = g.zacina === "ty" ? "pc" : "ty"; ldSave(S.ld); S.ldSel = null; ldRender(); }
}
function ldRotate(){
  const g = S.ld, id = g.sel; if (!id) return;
  const n = LD_ROTS[id].length, cur = (g.rot[id] || 0), nx = (cur + 1) % n; g.rot[id] = nx;
  const placed = g.my.find(s => s.id === id);
  if (placed){ // otočit položenou loď na místě, když se vejde
    const m = Math.min(...placed.cells), col = m % LN - LD_ROTS[id][nx][0][1];
    const cells = col >= 0 ? ldCellsAt(LD_ROTS[id][nx], m - LD_ROTS[id][nx][0][1]) : null;
    const cells2 = cells && ldFree(g.my, cells, id) ? cells : null;
    if (cells2){ placed.cells = cells2; placed.rot = nx; S.ldMsg = ""; } else S.ldMsg = "Otočená se sem nevejde – klepni na jiné místo a položí se otočená.";
  }
  ldSave(g); ldRender();
}
function ldPlace(i){
  const g = S.ld;
  const hit = g.my.find(s => s.cells.includes(i));
  if (hit && hit.id !== g.sel){ g.sel = hit.id; S.ldMsg = `Vybraná ${LD_SHIPS.find(s => s.id === hit.id).nazev.toLowerCase()} – klepni, kam ji přesunout, nebo ji otoč.`; ldRender(); return; }
  const id = g.sel; if (!id){ S.ldMsg = "Nejdřív vyber loď dole pod plochou."; ldRender(); return; }
  const shape = LD_ROTS[id][g.rot[id] || 0];
  // klepnuté pole = první buňka tvaru (u lodí, které nezačínají v levém rohu, posunout)
  const at = i - shape[0][1];
  const cells = i % LN - shape[0][1] >= 0 ? ldCellsAt(shape, at) : null;
  if (!cells){ S.ldMsg = "Loď by přesahovala okraj plochy."; ldRender(); return; }
  if (!ldFree(g.my, cells, id)){ S.ldMsg = "Lodě se nesmí dotýkat ani rohem."; ldRender(); return; }
  g.my = g.my.filter(s => s.id !== id).concat({id, rot:g.rot[id] || 0, cells});
  const next = LD_SHIPS.find(s => !g.my.some(m => m.id === s.id));
  g.sel = next ? next.id : null; S.ldMsg = ""; ldSave(g); ldRender();
}
function ldStart(){
  const g = S.ld; if (g.my.length !== LD_SHIPS.length) return;
  g.pc = ldRandomFleet(); if (!g.pc) return; g.faze = "hra"; g.tah = g.zacina; g.n = 0; g.zas = 0;
  ldSave(g); ldRender();
  if (g.tah === "pc") ldPcTurn();
}
function ldShoot(i){
  const g = S.ld, r = ldFire(g.myShots, g.pc, i);
  g.myShots = r.shots; g.n++; g.last = i; S.ldSel = null;
  if (r.res !== "w") g.zas++;
  S.ldMsg = r.res === "w" ? `${ldPos(i)} – voda.` : r.res === "s" ? `${ldPos(i)} – potopeno! (${r.ship.id === "L" ? "letadlová loď" : LD_SHIPS.find(s => s.id === r.ship.id).nazev.toLowerCase()}) Střílíš znovu.` : `${ldPos(i)} – zásah! Střílíš znovu.`;
  if (ldAllSunk(g.myShots, g.pc)){ g.faze = "konec"; g.vitez = "ty"; ldRec(g, "v"); S.ldMsg = ""; ldSave(g); ldRender(); return; }
  if (r.res === "w"){ g.tah = "pc"; ldSave(g); ldRender(); ldPcTurn(); return; }
  ldSave(g); ldRender();
}
function ldPcTurn(){
  const g = S.ld; S.ldBusy = true; ldRender();
  const step = () => {
    if (S.ld !== g || g.faze !== "hra"){ S.ldBusy = false; return; }
    const i = ldAIshot(g.pcShots, g.lvl, ldSunkIds(g.pcShots, g.my)), r = ldFire(g.pcShots, g.my, i);
    g.pcShots = r.shots; g.pcLast = i;
    S.ldMsg = `Počítač střílel ${ldPos(i)} – ${r.res === "w" ? "voda" : r.res === "s" ? "potopil ti loď" : "zásah"}.`;
    if (ldAllSunk(g.pcShots, g.my)){ g.faze = "konec"; g.vitez = "pc"; ldRec(g, "p"); S.ldBusy = false; ldSave(g); ldRender(); return; }
    if (r.res === "w"){ g.tah = "ty"; S.ldBusy = false; ldSave(g); ldRender(); return; }
    ldSave(g); ldRender(); setTimeout(step, 650);
  };
  setTimeout(step, 600);
}
function ldGiveUp(){
  const g = S.ld; if (!g || g.faze !== "hra") return;
  if (!S.ldGiveUpAsk){ S.ldGiveUpAsk = true; S.ldMsg = "Opravdu to vzdát? Klepni na Vzdát ještě jednou."; ldRender(); setTimeout(() => { S.ldGiveUpAsk = false; }, 4000); return; }
  S.ldGiveUpAsk = false; g.faze = "konec"; g.vitez = "pc"; g.vzdano = true; ldRec(g, "p"); S.ldMsg = ""; ldSave(g); ldRender();
}
function ldShipIcon(id, cls){
  const sh = LD_ROTS[id][0], w = Math.max(...sh.map(c => c[1])) + 1, h = Math.max(...sh.map(c => c[0])) + 1;
  return `<span class="ld-ico ${cls || ""}" style="grid-template-columns:repeat(${w},9px);grid-template-rows:repeat(${h},9px)">${sh.map(([r, c]) => `<i style="grid-row:${r + 1};grid-column:${c + 1}"></i>`).join("")}</span>`;
}
function ldBoard(fn, attr){
  let h = "";
  for (let i = 0; i < LNN; i++){ const x = fn(i); h += `<button type="button" class="ld-c ${x.c || ""}" ${attr}="${i}" aria-label="${ldPos(i)}${x.l ? " " + x.l : ""}"${x.off ? ' tabindex="-1"' : ""}></button>`; }
  return `<div class="ld-b"><span></span><div class="ld-cols">${[...LCOL].map(c => `<span>${c}</span>`).join("")}</div><div class="ld-rows">${[...Array(LN)].map((_, r) => `<span>${r + 1}</span>`).join("")}</div><div class="ld-g">${h}</div></div>`;
}
function ldSmall(fleet, shots, last){
  const own = new Set(); fleet.forEach(s => s.cells.forEach(i => own.add(i)));
  let h = ""; for (let i = 0; i < LNN; i++){ const v = shots[i], sh = own.has(i);
    h += `<i class="${sh ? "s" : ""}${v === "w" ? " w" : v === "h" ? " h" : v === "s" ? " k" : ""}${i === last ? " last" : ""}"></i>`; }
  return `<div class="ld-sm">${h}</div>`;
}
function ldRender(){
  const v = $("ldOv"), g = S.ld; if (!v || !g) return;
  if (g.online && g.faze !== "rozmisteni"){ ldoRender(v); return; }
  const top = (t, n) => `<div class="pk-top"><button type="button" class="pk-back" data-ldx aria-label="Zavřít hru">‹</button><b>${t}</b><span class="pk-n">${n || ""}</span></div>`;
  const lvls = [1, 2, 3].map(l => `<button type="button" class="pk-l${g.lvl === l ? " on" : ""}" data-ldlvl="${l}">${PK_LVL[l]}</button>`).join(" · ");
  if (g.faze === "rozmisteni"){
    const own = {}; g.my.forEach(s => s.cells.forEach(i => { own[i] = s.id; }));
    const done = g.my.length === LD_SHIPS.length;
    v.innerHTML = `<div class="pk-in">${top(g.online ? "Lodě – rozmísti flotilu" : "Rozmísti lodě")}
      <p class="pk-cap" style="margin:0 6px 10px">Vyber loď dole, klepni na pole, kde má začít (její levý horní díl). <b>Otočit</b> ji natočí. Lodě se nesmí dotýkat ani rohem. Položenou loď přesuneš klepnutím na ni.</p>
      ${ldBoard(i => ({c:own[i] ? `s${own[i] === g.sel ? " sel" : ""}` : "", l:own[i] ? "loď" : ""}), "data-ldm")}
      <div class="ld-fleet">${LD_SHIPS.map(s => `<button type="button" class="ld-sh${g.sel === s.id ? " on" : ""}${g.my.some(m => m.id === s.id) ? " done" : ""}" data-ldship="${s.id}" aria-label="${s.nazev}">${ldShipIcon(s.id)}<small>${s.nazev}</small></button>`).join("")}</div>
      <p class="ld-msg">${esc(S.ldMsg || (done ? "Flotila je rozmístěná. Můžeš začít." : g.sel ? `Pokládáš: ${LD_SHIPS.find(s => s.id === g.sel).nazev.toLowerCase()}` : ""))}</p>
      <div class="pk-btns"><button type="button" class="pk-b sec" data-ldrnd>🎲 Náhodně</button><button type="button" class="pk-b sec" data-ldrot ${g.sel ? "" : "disabled"}>↻ Otočit</button><button type="button" class="pk-b" data-ldgo ${done ? "" : "disabled"}>Hotovo</button></div>
      <p class="pk-cap">${g.online ? ldoPlaceCap(g.online) : `Obtížnost počítače: ${lvls}<br>${g.zacina === "pc" ? "Tuto hru začíná počítač." : "Tuto hru začínáš ty."}`}</p></div>`;
    return;
  }
  const end = g.faze === "konec", pcOwn = new Set(); g.pc.forEach(s => s.cells.forEach(i => pcOwn.add(i)));
  const can = !end && g.tah === "ty" && !S.ldBusy;
  const sunkPc = ldSunkIds(g.myShots, g.pc).length, sunkMy = ldSunkIds(g.pcShots, g.my).length;
  const hitsOnMe = [...g.pcShots].filter(x => x === "h" || x === "s").length;
  const st = end ? (g.vitez === "ty" ? "Vyhrál jsi! 🏆" : g.vzdano ? "Vzdal jsi" : "Vyhrál počítač") : S.ldBusy || g.tah === "pc" ? "Střílí počítač…" : "Jsi na tahu – střílej";
  v.innerHTML = `<div class="pk-in">${top("Lodě · počítač", `výstřel ${g.n}`)}
    <div class="pk-pl"><span class="pk-p${can ? " on" : ""}">⚓ Ty</span><span class="pk-p${!end && !can ? " on" : ""}">🖥️ Počítač · ${PK_LVL[g.lvl]}</span></div>
    <p class="pk-st${end && g.vitez === "ty" ? " win" : ""}">${st}</p>
    ${ldBoard(i => { const x = g.myShots[i]; let c = x === "w" ? "w" : x === "h" ? "h" : x === "s" ? "k" : "";
      if (end && x === "." && pcOwn.has(i)) c = "rev"; if (i === g.last) c += " last"; if (S.ldSel === i && x === ".") c += " sel";
      return {c, off:!can || x !== ".", l:x === "w" ? "voda" : x === "h" ? "zásah" : x === "s" ? "potopená" : ""}; }, "data-lde")}
    <div class="ld-leg"><span><i class="w"></i>voda</span><span><i class="h"></i>zásah</span><span><i class="k"></i>potopená</span>${end ? `<span><i class="rev"></i>nenalezená</span>` : ""}</div>
    <p class="ld-msg">${esc(S.ldMsg || "")}</p>
    <div class="ld-me">${ldSmall(g.my, g.pcShots, g.pcLast)}<div><b>Tvoje flotila</b><br>Zásahy počítače: ${hitsOnMe}<br>Potopeno: ${sunkMy} z 5<br><span>Počítači zbývá: ${5 - sunkPc} ${5 - sunkPc === 1 ? "loď" : 5 - sunkPc >= 2 && 5 - sunkPc <= 4 ? "lodě" : "lodí"}</span><br><span>Přesnost: ${g.n ? Math.round(g.zas / g.n * 100) : 0} %</span></div></div>
    <div class="pk-btns">${end ? `<button type="button" class="pk-b sec" data-ldx>Zpět</button><button type="button" class="pk-b" data-ldnew>Nová hra</button>`
      : `<button type="button" class="pk-b sec" data-ldgiveup>Vzdát</button>${O.desk ? "" : `<button type="button" class="pk-b" data-ldfire ${S.ldSel == null || !can ? "disabled" : ""}>${S.ldSel != null ? `Pal na ${ldPos(S.ldSel)}` : "Pal"}</button>`}`}</div></div>`;
}
/* záložka Lodě v přehledu her */
function ldHubHTML(){
  const g = ldLoad() || {}, bl = g.bl || {}, hist = g.hist || [];
  const run = g.faze && g.faze !== "konec";
  const levels = [1, 2, 3].filter(l => bl[l] && (bl[l].v + bl[l].p));
  const acc = x => x.s ? Math.round(x.z / x.s * 100) + " %" : "–";
  return `<div class="ch-sec">Rozehrané hry</div><div class="pk-box">${ldoHubRows()}${run ? `<button type="button" class="pk-row" data-chldai><span>🖥️ <b>Počítač</b> · ${PK_LVL[g.lvl] || ""}</span><small>${g.faze === "rozmisteni" ? "rozmisťuješ lodě" : `výstřel ${g.n}`}</small></button>` : ldoActive().length ? "" : `<p class="ch-empty" style="margin:0 0 6px">Žádná rozehraná hra.</p>`}
      <div class="pk-btns"><button type="button" class="pk-b" data-chldai>${run ? "Počítač – pokračovat" : "Hrát proti počítači"}</button><button type="button" class="pk-b sec" data-chldpick>Výzva…</button></div></div>${ldoHubExtra()}
    <div class="ch-sec">Statistiky – proti počítači</div>${levels.length ? `<div class="pk-stat">${levels.map(l => `<div class="pk-sr"><span>🖥️ ${PK_LVL[l]}</span><span><b class="pk-sv">${bl[l].v}</b> : <b class="pk-sp">${bl[l].p}</b> <small>· přesnost ${acc(bl[l])}</small></span></div>`).join("")}</div>` : `<p class="ch-empty">Zatím žádná dohraná hra.</p>`}
    <div class="ch-sec">Odehrané hry</div>${hist.length || ldoDone().length ? `<div class="pk-hist">${[...ldoDone().map(([id, x]) => ({at:ms(x.zmeneno), html:ldoHistRow(id, x)})), ...hist.slice(0, 30).map(h => ({at:h.at, html:`<div class="pk-h"><span><b>🖥️ Počítač · ${PK_LVL[h.lvl] || ""}</b><small>${pkDate(h.at)} · ${h.n} výstřelů · přesnost ${h.n ? Math.round(h.z / h.n * 100) : 0} %</small></span><i class="r-${h.r}">${h.r === "v" ? "Výhra" : "Prohra"}</i></div>`}))].sort((a, b) => b.at - a.at).slice(0, 40).map(x => x.html).join("")}</div>` : `<p class="ch-empty">Zatím žádné.</p>`}`;
}

/* ================= lodě s kolegou =================
   Stav hry je v lode/{id} (vidí oba), vlastní flotila v lodeFlotily/{id}_{č} (vidí jen majitel) a kopie v telefonu.
   Výstřel = zápis vystrel{od,i}; zásah/vodu vyhodnotí server a zapíše do strely, tah, potopene. */
const ldoMe = () => String(O.me);
const ldoOpp = g => (g.hraci || []).map(String).find(c => c !== ldoMe()) || "";
const ldoMyTurn = g => g && g.faze === "hra" && String(g.tah) === ldoMe();
const ldoNeedsPlace = g => g && g.faze === "rozmisteni" && !(g.pripraven || {})[ldoMe()];
function ldoTurnCount(){ return Object.values(S.lodeG || {}).filter(g => ldoMyTurn(g) || ldoNeedsPlace(g)).length; }
function ldoActive(){ return Object.entries(S.lodeG || {}).filter(([, g]) => g.faze !== "konec").sort((a, b) => ((ldoMyTurn(b[1]) || ldoNeedsPlace(b[1])) - (ldoMyTurn(a[1]) || ldoNeedsPlace(a[1]))) || ms(b[1].zmeneno) - ms(a[1].zmeneno)); }
function ldoWith(peer){ return ldoActive().find(([, g]) => ldoOpp(g) === String(peer)); }
function ldoLocal(id){ try { return JSON.parse(localStorage.getItem("ldo_" + id) || "null"); } catch (e){ return null; } }
function ldoLocalSave(id, v){ try { localStorage.setItem("ldo_" + id, JSON.stringify(v)); } catch (e){} }
function ldoStatus(g){
  const p = surname(nameOf(ldoOpp(g)));
  if (g.faze === "konec"){
    if (g.vzdal) return String(g.vzdal) === ldoMe() ? "Vzdal jsi" : `${p} to vzdal – vyhrál jsi`;
    return String(g.vitez) === ldoMe() ? "Vyhrál jsi! 🏆" : `Vyhrál ${p}`;
  }
  if (g.faze === "rozmisteni") return ldoNeedsPlace(g) ? "Rozmísti lodě" : `Čeká se, až ${p} rozmístí lodě`;
  return ldoMyTurn(g) ? "Jsi na tahu – střílej" : `Střílí ${p}`;
}
/* výzva a odveta */
async function ldoChallenge(peer, odveta){
  peer = String(peer);
  const ex = ldoWith(peer); if (ex){ ldoOpen(ex[0]); return; } // s jedním kolegou vždy jen jedna rozehraná hra
  const tid = dmId(O.me, peer), ref = O.db.collection("lode").doc(), fv = FV();
  const g = {hraci:[ldoMe(), peer], jmena:{[ldoMe()]:meName(), [peer]:nameOf(peer)}, faze:"rozmisteni", pripraven:{}, zacina:odveta ? peer : ldoMe(),
    tah:null, strely:{}, n:{}, zas:{}, posledni:{}, potopene:{}, vitez:null, vlakno:tid, ...(odveta ? {odveta} : {}), vytvoreno:fv.serverTimestamp(), zmeneno:fv.serverTimestamp()};
  try {
    await ref.set(g);
    S.lodeG = {...(S.lodeG || {}), [ref.id]:{...g, vytvoreno:now(), zmeneno:now()}};
    await writeMsg({text:odveta ? "⚓ Odveta v lodích!" : "⚓ Vyzývám tě na lodě", lode:ref.id}, tid);
    if (!odveta) CH.openThread(tid);
    ldoOpen(ref.id);
  } catch (e){ toast(e.code === "permission-denied" ? "Hru nejde založit – chybí pravidla Firestore pro lodě." : "Výzvu se nepodařilo odeslat."); }
}
/* okno hry s kolegou – rozmístění používá stejné ovládání jako hra proti počítači (S.ld s polem online) */
function ldoOpen(id){
  const g = S.lodeG && S.lodeG[id]; if (!g){ toast("Hra se načítá…"); return; }
  const loc = ldoLocal(id) || {};
  S.ld = {online:id, faze:ldoNeedsPlace(g) ? "rozmisteni" : "online", my:loc.my || [], sel:loc.my && loc.my.length === LD_SHIPS.length ? null : (loc.sel || "L"), rot:loc.rot || {}, lvl:2};
  S.ldSel = null; S.ldMsg = ""; S.ldoBusy = false;
  if (!$("ldOv")){
    const v = document.createElement("div"); v.className = "pk-ov ld" + (O.desk ? " desk" : ""); v.id = "ldOv";
    v.setAttribute("role", "dialog"); v.setAttribute("aria-label", "Lodě");
    document.body.appendChild(v); v.addEventListener("click", ldClick);
  }
  if (!ldoNeedsPlace(g)) ldoLoadFleet(id);
  ldRender(); hraBeat();
}
// vlastní flotila: z telefonu, jinak ze serveru (jiné zařízení)
function ldoLoadFleet(id){
  const loc = ldoLocal(id); if (loc && loc.my && loc.my.length === LD_SHIPS.length && loc.hotovo){ S.ld.my = loc.my; return; }
  O.db.collection("lodeFlotily").doc(`${id}_${ldoMe()}`).get().then(s => {
    if (s.exists && S.ld && S.ld.online === id){ S.ld.my = s.data().flotila || []; ldoLocalSave(id, {my:S.ld.my, hotovo:true}); ldRender(); }
  }).catch(() => {});
}
async function ldoReady(){
  const id = S.ld.online, my = S.ld.my.map(s => ({id:s.id, cells:s.cells}));
  if (my.length !== LD_SHIPS.length) return;
  S.ldMsg = "Ukládám flotilu…"; ldRender();
  try {
    await O.db.collection("lodeFlotily").doc(`${id}_${ldoMe()}`).set({hra:id, cislo:ldoMe(), flotila:my, at:FV().serverTimestamp()});
    await O.db.collection("lode").doc(id).update({["pripraven." + ldoMe()]:true, zmeneno:FV().serverTimestamp()});
    ldoLocalSave(id, {my, hotovo:true});
    const g = S.lodeG[id]; if (g){ g.pripraven = {...(g.pripraven || {}), [ldoMe()]:true}; }
    S.ld.faze = "online"; S.ldMsg = "";
  } catch (e){ S.ldMsg = e.code === "permission-denied" ? "Flotilu nejde uložit – chybí pravidla Firestore pro lodě." : "Flotilu se nepodařilo uložit, zkus to znovu."; }
  ldRender();
}
async function ldoShoot(i){
  const id = S.ld.online, g = S.lodeG[id]; if (!ldoMyTurn(g) || S.ldoBusy) return;
  const shots = (g.strely || {})[ldoMe()] || ".".repeat(LNN); if (shots[i] !== ".") return;
  S.ldoBusy = true; S.ldoShot = i; S.ldSel = null; S.ldMsg = `Pálíš na ${ldPos(i)}…`; ldRender();
  try { await O.db.collection("lode").doc(id).update({vystrel:{od:ldoMe(), i, at:Date.now()}, zmeneno:FV().serverTimestamp()}); }
  catch (e){ S.ldoBusy = false; S.ldMsg = "Výstřel se nepodařilo odeslat."; ldRender(); return; }
  clearTimeout(S.ldoT); S.ldoT = setTimeout(() => { if (S.ldoBusy){ S.ldoBusy = false; S.ldMsg = "Server zatím neodpověděl – zkus to za chvíli znovu."; ldRender(); } }, 20000);
}
async function ldoGiveUp(){
  const id = S.ld.online, g = S.lodeG[id]; if (!g || g.faze === "konec") return;
  if (!S.ldGiveUpAsk){ S.ldGiveUpAsk = true; S.ldMsg = "Opravdu to vzdát? Klepni na Vzdát ještě jednou."; ldRender(); setTimeout(() => { S.ldGiveUpAsk = false; }, 4000); return; }
  S.ldGiveUpAsk = false;
  try { await O.db.collection("lode").doc(id).update({faze:"konec", vitez:ldoOpp(g), vzdal:ldoMe(), tah:null, zmeneno:FV().serverTimestamp()}); }
  catch (e){ toast("Nepodařilo se uložit."); }
}
// po změně stavu hry ze serveru
function ldoOnUpdate(){
  const L = S.ld; if (!L || !L.online) return;
  const g = S.lodeG[L.online]; if (!g) return;
  if (S.ldoBusy && !g.vystrel){
    S.ldoBusy = false; clearTimeout(S.ldoT);
    const i = S.ldoShot, v = ((g.strely || {})[ldoMe()] || "")[i];
    S.ldMsg = v === "w" ? `${ldPos(i)} – voda.` : v === "s" ? `${ldPos(i)} – potopeno! Střílíš znovu.` : v === "h" ? `${ldPos(i)} – zásah! Střílíš znovu.` : "";
    if (g.faze === "konec") S.ldMsg = "";
  } else if (!S.ldoBusy){
    const op = ldoOpp(g), j = (g.posledni || {})[op];
    if (j != null && g.faze === "hra"){ const v = ((g.strely || {})[op] || "")[j]; S.ldMsg = `${surname(nameOf(op))} střílel ${ldPos(j)} – ${v === "w" ? "voda" : v === "s" ? "potopil ti loď" : "zásah"}.`; }
  }
  if (L.faze === "rozmisteni" && !ldoNeedsPlace(g)) L.faze = "online";
  if (L.faze === "online" && (!L.my || L.my.length !== LD_SHIPS.length)) ldoLoadFleet(L.online);
  ldRender();
}
function ldoRender(v){
  const id = S.ld.online, g = S.lodeG[id];
  if (!g){ v.innerHTML = `<div class="pk-in"><div class="pk-top"><button type="button" class="pk-back" data-ldx aria-label="Zavřít">‹</button><b>Lodě</b></div><p class="pk-st">Hra se načítá…</p></div>`; return; }
  const me = ldoMe(), op = ldoOpp(g), opN = surname(nameOf(op));
  const mine = (g.strely || {})[me] || ".".repeat(LNN), theirs = (g.strely || {})[op] || ".".repeat(LNN);
  const end = g.faze === "konec", can = ldoMyTurn(g) && !S.ldoBusy;
  const rev = new Set(); if (end && g.odhaleno && g.odhaleno[op]) g.odhaleno[op].forEach(s => s.cells.forEach(i => rev.add(i)));
  const sunkOpp = ((g.potopene || {})[me] || []).length, sunkMe = ((g.potopene || {})[op] || []).length;
  const n = (g.n || {})[me] || 0, z = (g.zas || {})[me] || 0;
  const waiting = g.faze === "rozmisteni";
  const top = `<div class="pk-top"><button type="button" class="pk-back" data-ldx aria-label="Zavřít hru">‹</button><b>Lodě</b><span class="pk-n">${waiting ? "" : `výstřel ${n}`}</span></div>`;
  const pl = `<div class="pk-pl"><span class="pk-p${can ? " on" : ""}">⚓ ${esc(surname(meName()))} (ty)</span><span class="pk-p${!end && !waiting && !ldoMyTurn(g) ? " on" : ""}">${esc(opN)}</span></div>${presHTML(op, "lode:" + id)}`;
  const st = S.ldoBusy ? "Vyhodnocuji výstřel…" : ldoStatus(g);
  const win = end && String(g.vitez) === me;
  const myBoard = S.ld.my && S.ld.my.length ? ldSmall(S.ld.my, theirs, (g.posledni || {})[op]) : `<div class="ld-sm"></div>`;
  if (waiting){
    v.innerHTML = `<div class="pk-in">${top}${pl}<p class="pk-st">${esc(st)}</p>
      <p class="pk-cap">Tvoje flotila je připravená. Až ${esc(opN)} rozmístí lodě, hra začne a přijde ti upozornění.</p>
      <div class="ld-me" style="justify-content:center">${myBoard}</div>
      <div class="pk-btns"><button type="button" class="pk-b sec" data-ldchat>Chat</button><button type="button" class="pk-b sec" data-ldx>Zavřít</button></div></div>`;
    return;
  }
  v.innerHTML = `<div class="pk-in">${top}${pl}
    <p class="pk-st${win ? " win" : ""}">${esc(st)}</p>
    ${ldBoard(i => { const x = mine[i]; let c = x === "w" ? "w" : x === "h" ? "h" : x === "s" ? "k" : "";
      if (end && x === "." && rev.has(i)) c = "rev"; if (i === (g.posledni || {})[me]) c += " last";
      if ((S.ldSel === i || (S.ldoBusy && S.ldoShot === i)) && x === ".") c += " sel";
      return {c, off:!can || x !== ".", l:x === "w" ? "voda" : x === "h" ? "zásah" : x === "s" ? "potopená" : ""}; }, "data-lde")}
    <div class="ld-leg"><span><i class="w"></i>voda</span><span><i class="h"></i>zásah</span><span><i class="k"></i>potopená</span>${end ? `<span><i class="rev"></i>nenalezená</span>` : ""}</div>
    <p class="ld-msg">${esc(S.ldMsg || "")}</p>
    <div class="ld-me">${myBoard}<div><b>Tvoje flotila</b><br>Zásahy soupeře: ${[...theirs].filter(x => x === "h" || x === "s").length}<br>Potopeno: ${sunkMe} z 5<br><span>Soupeři zbývá: ${5 - sunkOpp} ${5 - sunkOpp === 1 ? "loď" : 5 - sunkOpp >= 2 && 5 - sunkOpp <= 4 ? "lodě" : "lodí"}</span><br><span>Přesnost: ${n ? Math.round(z / n * 100) : 0} %</span></div></div>
    <div class="pk-btns">${end ? `<button type="button" class="pk-b sec" data-ldchat>Chat</button><button type="button" class="pk-b" data-ldre>Odveta</button>`
      : `<button type="button" class="pk-b sec" data-ldgiveup>Vzdát</button><button type="button" class="pk-b sec" data-ldchat>Chat</button>${O.desk ? "" : `<button type="button" class="pk-b" data-ldfire ${S.ldSel == null || !can ? "disabled" : ""}>${S.ldSel != null ? `Pal na ${ldPos(S.ldSel)}` : "Pal"}</button>`}`}</div></div>`;
}
function ldoPlaceCap(id){
  const g = (S.lodeG || {})[id]; if (!g) return "";
  const op = ldoOpp(g), opN = surname(nameOf(op)), rdy = !!(g.pripraven || {})[op];
  return `Hra proti: <b>${esc(nameOf(op))}</b> – ${rdy ? "soupeř už má lodě rozmístěné" : "soupeř ještě rozmisťuje"}.<br>${String(g.zacina) === ldoMe() ? "Střílet začínáš ty." : `Střílet začíná ${esc(opN)}.`} Po potvrzení už lodě přesunout nejde.`;
}
const ldoRes = g => String(g.vitez) === ldoMe() ? "v" : "p";
function ldoHistRow(id, g){
  const me = ldoMe(), n = (g.n || {})[me] || 0, z = (g.zas || {})[me] || 0, r = ldoRes(g);
  return `<button type="button" class="pk-h" data-chldo="${esc(id)}"><span><b>⚓ ${esc(shortName(nameOf(ldoOpp(g))))}</b><small>${pkDate(ms(g.zmeneno))} · ${n} výstřelů · přesnost ${n ? Math.round(z / n * 100) : 0} %${g.vzdal ? " · vzdáno" : ""}</small></span><i class="r-${r}">${r === "v" ? "Výhra" : "Prohra"}</i></button>`;
}
function ldoHubExtra(){
  const per = {};
  ldoDone().forEach(([, g]) => { const op = ldoOpp(g), x = per[op] = per[op] || {v:0, p:0, s:0, z:0}; x[ldoRes(g)]++; x.s += (g.n || {})[ldoMe()] || 0; x.z += (g.zas || {})[ldoMe()] || 0; });
  const rows = Object.entries(per).sort((a, b) => (b[1].v + b[1].p) - (a[1].v + a[1].p));
  if (!rows.length) return "";
  return `<div class="ch-sec">Statistiky – proti kolegům</div><div class="pk-stat">${rows.map(([c, x]) => `<div class="pk-sr"><span>⚓ ${esc(shortName(nameOf(c)))}</span><span><b class="pk-sv">${x.v}</b> : <b class="pk-sp">${x.p}</b> <small>· přesnost ${x.s ? Math.round(x.z / x.s * 100) + " %" : "–"}</small></span></div>`).join("")}</div>`;
}
/* karta hry ve vlákně */
function ldoCardHTML(id, m){
  const g = S.lodeG && S.lodeG[id];
  if (!g) return `<div class="pk-card"><b>⚓ Lodě</b><small>Hra se načítá nebo už není k dispozici.</small></div>`;
  const me = ldoMe(), mine = (g.strely || {})[me] || ".".repeat(LNN), n = (g.n || {})[me] || 0;
  const title = g.faze === "konec" ? "Lodě – konec" : g.faze === "rozmisteni" ? "Lodě – výzva" : `Lodě · výstřel ${n}`;
  const by = String(m.od), to = (g.hraci || []).map(String).find(c => c !== by) || "";
  const hot = ldoMyTurn(g) || ldoNeedsPlace(g);
  let mini = ""; if (g.faze !== "rozmisteni"){ for (let i = 0; i < LNN; i++){ const x = mine[i]; mini += `<i class="${x === "w" ? "w" : x === "h" ? "h" : x === "s" ? "k" : ""}"></i>`; } mini = `<div class="ld-sm card">${mini}</div>`; }
  const line = g.faze === "rozmisteni" ? `${surname(nameOf(by))} vs. ${surname(nameOf(to))} · plocha 10×10, 5 lodí (21 polí). ` : "";
  return `<div class="pk-card"><b>⚓ ${title}</b>${mini}<small>${esc(line)}<span class="${hot ? "hot" : ""}">${esc(ldoStatus(g))}</span></small>
    <button type="button" class="pk-go" data-chldo="${esc(id)}">${g.faze === "konec" ? "Zobrazit hru" : ldoNeedsPlace(g) ? "Rozmístit lodě" : ldoMyTurn(g) ? "Střílet" : "Otevřít hru"}</button></div>`;
}
/* záložka Lodě – hry s kolegy */
function ldoHubRows(){
  return ldoActive().map(([id, g]) => `<button type="button" class="pk-row" data-chldo="${esc(id)}"><span>⚓ vs <b>${esc(shortName(nameOf(ldoOpp(g))))}</b></span>${ldoMyTurn(g) ? `<em>Jsi na tahu</em>` : ldoNeedsPlace(g) ? `<em>Rozmísti lodě</em>` : `<small>${g.faze === "rozmisteni" ? "soupeř rozmisťuje" : `střílí ${esc(surname(nameOf(ldoOpp(g))))}`}</small>`}</button>`).join("");
}
function ldoDone(){ return Object.entries(S.lodeG || {}).filter(([, g]) => g.faze === "konec").sort((a, b) => ms(b[1].zmeneno) - ms(a[1].zmeneno)); }
// výběr hry v soukromém vlákně (ikona v hlavičce)
function openGameSheet(peer){
  closeSheet();
  const s = document.createElement("div"); s.className = "ch-sheet";
  const pk = pkGameWith(peer), ld = ldoWith(peer);
  s.innerHTML = `<div role="dialog" aria-label="Hry"><h3>Hra s ${esc(nameOf(peer))}</h3>
    <button type="button" class="ch-act" data-chg="pk"><span style="font-size:20px;width:22px;text-align:center">✕</span><span>Piškvorky<small>${pk ? "rozehraná hra – otevřít" : "plocha 15×15, pět v řadě"}</small></span></button>
    <button type="button" class="ch-act" data-chg="ld"><span style="font-size:20px;width:22px;text-align:center">⚓</span><span>Lodě<small>${ld ? "rozehraná hra – otevřít" : "plocha 10×10, 5 lodí"}</small></span></button>
    <button type="button" class="ch-act" data-chg="px"><span style="font-size:20px;width:22px;text-align:center">🃏</span><span>Pexeso<small>${hgWith("px", peer) ? "rozehraná hra – otevřít" : "18 párů, kdo najde víc"}</small></span></button>
    <button type="button" class="ch-act" data-chg="sh"><span style="font-size:22px;width:22px;text-align:center;font-family:'DejaVu Sans','Segoe UI Symbol',sans-serif">♞</span><span>Šachy<small>${hgWith("sh", peer) ? "rozehraná hra – otevřít" : "klasická pravidla, vyzývající hraje bílými"}</small></span></button>
    <button type="button" class="ch-act" data-chg="sd"><span style="width:22px;display:flex;justify-content:center">${SD_IC}</span><span>Sudoku – závod<small>${hgWith("sd", peer) ? "rozehraný závod – otevřít" : "stejné zadání, rozhoduje čas"}</small></span></button>
    <button type="button" class="ch-act" data-chg="x">${ic(ICO.close)}Zavřít</button></div>`;
  s.addEventListener("click", e => {
    if (e.target === s){ closeSheet(); return; }
    const a = e.target.closest("[data-chg],[data-chsdz]"); if (!a) return;
    if (a.dataset.chg === "sd" && !hgWith("sd", peer)){
      s.querySelector("[role=dialog]").innerHTML = `<h3>Sudoku – závod s ${esc(nameOf(peer))}</h3>${Object.entries(SD_LV).map(([k, v]) => `<button type="button" class="ch-act" data-chsdz="${k}"><span style="width:22px;display:flex;justify-content:center">${SD_IC}</span><span>${v.name}<small>${v.clues} čísel v zadání</small></span></button>`).join("")}<button type="button" class="ch-act" data-chg="x">${ic(ICO.close)}Zavřít</button>`;
      return;
    }
    closeSheet();
    if (a.dataset.chsdz){ hgChallenge("sd", peer, null, a.dataset.chsdz); return; }
    if (a.dataset.chg === "pk") pkChallenge(peer); else if (a.dataset.chg === "ld") ldoChallenge(peer); else if (HG[a.dataset.chg]) hgChallenge(a.dataset.chg, peer);
  });
  document.body.appendChild(s);
}

/* ================= šachy – pravidla =================
   Plocha: pole 64 znaků, index 0 = a8 … 63 = h1. Bílé figury velkými (PNBRQK), černé malými, prázdné „.“.
   Stav: {b, w (bílý na tahu), c (rošády „KQkq“), ep (pole pro braní mimochodem, -1), h (půltahy pro pravidlo 50 tahů), f (číslo tahu)} */
const SH_START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const shSq = n => (8 - +n[1]) * 8 + "abcdefgh".indexOf(n[0]);
const shName = i => "abcdefgh"[i & 7] + (8 - (i >> 3));
const shIsW = p => p !== "." && p === p.toUpperCase();
function shParse(fen){
  const [p, t, c, e, h, f] = (fen || SH_START).split(" "), b = [];
  for (const ch of p){ if (ch === "/") continue; if (ch >= "1" && ch <= "8") for (let i = 0; i < +ch; i++) b.push("."); else b.push(ch); }
  return {b, w:t === "w", c:c === "-" ? "" : c, ep:e && e !== "-" ? shSq(e) : -1, h:+h || 0, f:+f || 1};
}
function shFen(s){
  let o = "";
  for (let r = 0; r < 8; r++){ let n = 0;
    for (let c = 0; c < 8; c++){ const p = s.b[r * 8 + c]; if (p === "."){ n++; continue; } if (n){ o += n; n = 0; } o += p; }
    if (n) o += n; if (r < 7) o += "/"; }
  return `${o} ${s.w ? "w" : "b"} ${s.c || "-"} ${s.ep >= 0 ? shName(s.ep) : "-"} ${s.h} ${s.f}`;
}
const shKey = fen => fen.split(" ").slice(0, 4).join(" "); // pozice pro opakování
const SH_N = [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
const SH_K = [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];
const SH_D = [[-1,-1],[-1,1],[1,-1],[1,1]], SH_O = [[-1,0],[1,0],[0,-1],[0,1]];
// je pole i napadené stranou byW?
function shAttacked(b, i, byW){
  const r = i >> 3, c = i & 7, at = (rr, cc) => rr >= 0 && rr < 8 && cc >= 0 && cc < 8 ? b[rr * 8 + cc] : null;
  const P = byW ? "P" : "p", N = byW ? "N" : "n", K = byW ? "K" : "k", B = byW ? "B" : "b", R = byW ? "R" : "r", Q = byW ? "Q" : "q";
  const pr = byW ? r + 1 : r - 1;
  if (at(pr, c - 1) === P || at(pr, c + 1) === P) return true;
  for (const [dr, dc] of SH_N) if (at(r + dr, c + dc) === N) return true;
  for (const [dr, dc] of SH_K) if (at(r + dr, c + dc) === K) return true;
  for (const [dr, dc] of SH_D){ let rr = r + dr, cc = c + dc, x; while ((x = at(rr, cc)) !== null){ if (x !== "."){ if (x === B || x === Q) return true; break; } rr += dr; cc += dc; } }
  for (const [dr, dc] of SH_O){ let rr = r + dr, cc = c + dc, x; while ((x = at(rr, cc)) !== null){ if (x !== "."){ if (x === R || x === Q) return true; break; } rr += dr; cc += dc; } }
  return false;
}
const shKing = (b, w) => b.indexOf(w ? "K" : "k");
const shInCheck = s => shAttacked(s.b, shKing(s.b, s.w), !s.w);
// pseudolegální tahy {f, t, p, x, pr, ep, ro}
function shPseudo(s){
  const b = s.b, w = s.w, out = [], own = p => p !== "." && shIsW(p) === w, foe = p => p !== "." && shIsW(p) !== w;
  const add = (f, t, extra) => out.push(Object.assign({f, t, p:b[f], x:b[t]}, extra || {}));
  for (let f = 0; f < 64; f++){
    const p = b[f]; if (!own(p)) continue;
    const r = f >> 3, c = f & 7, u = p.toUpperCase();
    if (u === "P"){
      const d = w ? -1 : 1, r1 = r + d, last = w ? 0 : 7, home = w ? 6 : 1;
      const push = (t, ex) => { if ((t >> 3) === last) for (const q of "QRBN") add(f, t, Object.assign({pr:w ? q : q.toLowerCase()}, ex)); else add(f, t, ex); };
      if (r1 >= 0 && r1 < 8 && b[r1 * 8 + c] === "."){ push(r1 * 8 + c);
        if (r === home && b[(r + 2 * d) * 8 + c] === ".") add(f, (r + 2 * d) * 8 + c); }
      for (const dc of [-1, 1]){ const cc = c + dc; if (cc < 0 || cc > 7 || r1 < 0 || r1 > 7) continue; const t = r1 * 8 + cc;
        if (foe(b[t])) push(t); else if (t === s.ep) add(f, t, {ep:true, x:w ? "p" : "P"}); }
    } else if (u === "N" || u === "K"){
      for (const [dr, dc] of (u === "N" ? SH_N : SH_K)){ const rr = r + dr, cc = c + dc; if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue; const t = rr * 8 + cc; if (!own(b[t])) add(f, t); }
      if (u === "K"){
        const cs = s.c, row = w ? 7 : 0, k = row * 8 + 4;
        if (f === k && !shAttacked(b, k, !w)){
          if (cs.includes(w ? "K" : "k") && b[k + 1] === "." && b[k + 2] === "." && b[k + 3] === (w ? "R" : "r") && !shAttacked(b, k + 1, !w) && !shAttacked(b, k + 2, !w)) add(f, k + 2, {ro:"K"});
          if (cs.includes(w ? "Q" : "q") && b[k - 1] === "." && b[k - 2] === "." && b[k - 3] === "." && b[k - 4] === (w ? "R" : "r") && !shAttacked(b, k - 1, !w) && !shAttacked(b, k - 2, !w)) add(f, k - 2, {ro:"Q"});
        }
      }
    } else {
      const dirs = u === "B" ? SH_D : u === "R" ? SH_O : SH_D.concat(SH_O);
      for (const [dr, dc] of dirs){ let rr = r + dr, cc = c + dc;
        while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8){ const t = rr * 8 + cc; if (own(b[t])) break; add(f, t); if (b[t] !== ".") break; rr += dr; cc += dc; } }
    }
  }
  return out;
}
function shMake(s, m){
  const b = s.b.slice(), w = s.w;
  b[m.t] = m.pr || m.p; b[m.f] = ".";
  if (m.ep) b[m.t + (w ? 8 : -8)] = ".";
  if (m.ro){ const row = w ? 7 : 0; if (m.ro === "K"){ b[row * 8 + 5] = b[row * 8 + 7]; b[row * 8 + 7] = "."; } else { b[row * 8 + 3] = b[row * 8]; b[row * 8] = "."; } }
  let c = s.c;
  const lose = (i, ch) => { if (m.f === i || m.t === i) c = c.replace(ch, ""); };
  if (m.p === "K") c = c.replace("K", "").replace("Q", ""); if (m.p === "k") c = c.replace("k", "").replace("q", "");
  lose(63, "K"); lose(56, "Q"); lose(7, "k"); lose(0, "q");
  const u = m.p.toUpperCase();
  const ep = u === "P" && Math.abs(m.t - m.f) === 16 ? (m.f + m.t) / 2 : -1;
  return {b, w:!w, c, ep, h:u === "P" || m.x !== "." ? 0 : s.h + 1, f:s.f + (w ? 0 : 1)};
}
function shLegal(s){ return shPseudo(s).filter(m => { const n = shMake(s, m); return !shAttacked(n.b, shKing(n.b, s.w), !s.w); }); }
// konec hry: {typ:"mat"|"pat"|"material"|"50"|"opakovani", vitez:"w"|"b"|null}
function shEnd(s, poz){
  if (!shLegal(s).length) return shInCheck(s) ? {typ:"mat", vitez:s.w ? "b" : "w"} : {typ:"pat", vitez:null};
  const fig = s.b.filter(p => p !== "." && p.toUpperCase() !== "K");
  if (!fig.length || (fig.length === 1 && "NBnb".includes(fig[0]))) return {typ:"material", vitez:null};
  if (s.h >= 100) return {typ:"50", vitez:null};
  if (poz && poz.length){ const k = poz[poz.length - 1]; if (poz.filter(x => x === k).length >= 3) return {typ:"opakovani", vitez:null}; }
  return null;
}
// česká notace: K král, D dáma, V věž, S střelec, J jezdec
const SH_CZ = {K:"K", Q:"D", R:"V", B:"S", N:"J", P:""};
function shSan(s, m, all){
  if (m.ro) return m.ro === "K" ? "O-O" : "O-O-O";
  const u = m.p.toUpperCase(); let o = SH_CZ[u];
  if (u === "P"){ if (m.x !== ".") o += shName(m.f)[0]; }
  else { const same = (all || shLegal(s)).filter(x => x !== m && x.p === m.p && x.t === m.t && x.f !== m.f);
    if (same.length){ const fc = same.some(x => (x.f & 7) === (m.f & 7)), fr = same.some(x => (x.f >> 3) === (m.f >> 3));
      o += !fc ? shName(m.f)[0] : !fr ? shName(m.f)[1] : shName(m.f); } }
  if (m.x !== ".") o += "×";
  o += shName(m.t);
  if (m.pr) o += "=" + SH_CZ[m.pr.toUpperCase()];
  const n = shMake(s, m);
  if (shInCheck(n)) o += shLegal(n).length ? "+" : "#";
  return o;
}
/* --- počítač: alfa-beta s hodnocením materiálu a pozice --- */
const SH_V = {P:100, N:320, B:330, R:500, Q:900, K:0};
const SH_PST = { // z pohledu bílého, index 0 = a8
  P:[0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10, 5,5,10,25,25,10,5,5, 0,0,0,20,20,0,0,0, 5,-5,-10,0,0,-10,-5,5, 5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0],
  N:[-50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40, -30,0,10,15,15,10,0,-30, -30,5,15,20,20,15,5,-30, -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30, -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50],
  B:[-20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,10,10,5,0,-10, -10,5,5,10,10,5,5,-10, -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10, -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20],
  R:[0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0],
  Q:[-20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5, 0,0,5,5,5,5,0,-5, -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20],
  K:[-30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10, 20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20]
};
function shEval(s){ // kladné = dobré pro stranu na tahu
  let v = 0;
  for (let i = 0; i < 64; i++){ const p = s.b[i]; if (p === ".") continue; const u = p.toUpperCase(), wh = p === u;
    const x = SH_V[u] + SH_PST[u][wh ? i : (7 - (i >> 3)) * 8 + (i & 7)]; v += wh ? x : -x; }
  return s.w ? v : -v;
}
const shOrder = ms => ms.sort((a, b) => ((b.x !== "." ? SH_V[b.x.toUpperCase()] * 10 - SH_V[b.p.toUpperCase()] : 0) + (b.pr ? 800 : 0)) - ((a.x !== "." ? SH_V[a.x.toUpperCase()] * 10 - SH_V[a.p.toUpperCase()] : 0) + (a.pr ? 800 : 0)));
function shQ(s, al, be, d){
  const st = shEval(s); if (st >= be) return be; if (st > al) al = st; if (d <= 0) return al;
  for (const m of shOrder(shLegal(s).filter(m => m.x !== "." || m.pr))){ const v = -shQ(shMake(s, m), -be, -al, d - 1); if (v >= be) return be; if (v > al) al = v; }
  return al;
}
function shSearch(s, d, al, be, qd, cnt){
  if (cnt.n++ > cnt.max) return shEval(s);
  const ms = shLegal(s);
  if (!ms.length) return shInCheck(s) ? -100000 - d : 0;
  if (d <= 0) return qd ? shQ(s, al, be, qd) : shEval(s);
  for (const m of shOrder(ms)){ const v = -shSearch(shMake(s, m), d - 1, -be, -al, qd, cnt); if (v >= be) return be; if (v > al) al = v; }
  return al;
}
// lvl 1 lehká, 2 střední, 3 těžká
function shAI(s, lvl){
  const ms = shOrder(shLegal(s)); if (!ms.length) return null;
  const d = lvl === 1 ? 1 : lvl === 2 ? 2 : 3, qd = lvl === 1 ? 0 : lvl === 2 ? 2 : 4, noise = lvl === 1 ? 120 : lvl === 2 ? 25 : 4;
  const cnt = {n:0, max:lvl === 3 ? 60000 : 20000};
  let best = null, bv = -Infinity;
  for (const m of ms){
    const v = -shSearch(shMake(s, m), d - 1, -Infinity, Infinity, qd, cnt) + Math.random() * noise;
    if (v > bv){ bv = v; best = m; }
  }
  return best;
}

/* ================= společné pro hry s kolegou (pexeso, šachy) ================= */
const HG = {
  px:{col:"pexeso", key:"pexG", nazev:"Pexeso", ico:"🃏", msg:"pexeso", pref:"pex:"},
  sh:{col:"sachy", key:"sachG", nazev:"Šachy", ico:"♞", msg:"sachy", pref:"sach:"},
  sd:{col:"sudokuZavod", key:"sdG", nazev:"Sudoku", ico:"🔢", msg:"sudoku", pref:"sud:"}
};
const HG_OPEN = {px:id => pxOpen(id), sh:id => shOpen(id), sd:id => sdOpen("zavod", id)};
const hgMe = () => String(O.me);
const hgOpp = g => (g.hraci || []).map(String).find(c => c !== hgMe()) || "";
const hgMyTurn = g => !!g && g.faze === "hra" && (g.level ? !(((g.st || {})[hgMe()] || {}).done) : String(g.tah) === hgMe());
const hgGames = k => S[HG[k].key] || {};
function hgActive(k){ return Object.entries(hgGames(k)).filter(([, g]) => g.faze !== "konec").sort((a, b) => (hgMyTurn(b[1]) - hgMyTurn(a[1])) || ms(b[1].zmeneno) - ms(a[1].zmeneno)); }
function hgDone(k){ return Object.entries(hgGames(k)).filter(([, g]) => g.faze === "konec").sort((a, b) => ms(b[1].zmeneno) - ms(a[1].zmeneno)); }
const hgWith = (k, peer) => hgActive(k).find(([, g]) => hgOpp(g) === String(peer));
const hgTurnCount = k => PK_ON() ? Object.values(hgGames(k)).filter(g => hgMyTurn(g) || (g.faze === "hra" && g.remiza && String(g.remiza) !== hgMe())).length : 0;
const hgRes = g => g.vitez == null ? "r" : String(g.vitez) === hgMe() ? "v" : "p";
async function hgChallenge(k, peer, odveta, lvl){
  peer = String(peer);
  const ex = hgWith(k, peer); if (ex){ HG_OPEN[k](ex[0]); return; }
  const H = HG[k], tid = dmId(O.me, peer), ref = O.db.collection(H.col).doc(), fv = FV(), me = hgMe();
  const first = odveta ? peer : me; // odveta: začíná (u šachů bílými hraje) druhý hráč
  const base = {hraci:[me, peer], jmena:{[me]:meName(), [peer]:nameOf(peer)}, vlakno:tid, faze:"hra", tah:first, vitez:null, ...(odveta ? {odveta} : {}), vytvoreno:fv.serverTimestamp(), zmeneno:fv.serverTimestamp()};
  const sdP = k === "sd" ? sdGen(lvl || "m") : null;
  const g = k === "px" ? {...base, zacina:first, pary:{[me]:0, [peer]:0}, nalezeno:{}, prvni:null, posledni:null, tahu:0}
    : k === "sd" ? {...base, tah:null, level:SD_LV[lvl] ? lvl : "m", puzzle:sdP.puzzle, solution:sdP.solution, st:{}}
    : {...base, bily:first, fen:SH_START, tahy:[], pozice:[shKey(SH_START)], posledni:null, pocet:0, vysledek:null, remiza:null};
  try {
    await ref.set(g);
    S[H.key] = {...hgGames(k), [ref.id]:{...g, vytvoreno:now(), zmeneno:now()}};
    await writeMsg({text:`${H.ico} ${odveta ? `Odveta – ${H.nazev.toLowerCase()}!` : `Vyzývám tě na ${k === "px" ? "pexeso" : k === "sd" ? `závod v sudoku (${SD_LV[g.level].name.toLowerCase()})` : "šachy"}`}`, [H.msg]:ref.id}, tid);
    if (!odveta) CH.openThread(tid);
    HG_OPEN[k](ref.id);
  } catch (e){ toast(e.code === "permission-denied" ? "Hru nejde založit – chybí pravidla Firestore pro tuto hru." : "Výzvu se nepodařilo odeslat."); }
}
async function hgResign(k, id){
  const g = hgGames(k)[id]; if (!g || g.faze === "konec") return;
  if (!confirm("Opravdu hru vzdát?")) return;
  try { await O.db.collection(HG[k].col).doc(id).update({faze:"konec", vitez:hgOpp(g), vzdal:hgMe(), tah:null, zmeneno:FV().serverTimestamp()}); }
  catch (e){ toast("Nepodařilo se uložit."); }
}
function hgHubRows(k, status){
  return hgActive(k).map(([id, g]) => `<button type="button" class="pk-row" data-chhg="${k}:${esc(id)}"><span>${HG[k].ico} vs <b>${esc(shortName(nameOf(hgOpp(g))))}</b></span>${hgMyTurn(g) ? `<em>Jsi na tahu</em>` : g.remiza && String(g.remiza) !== hgMe() ? `<em>Nabídka remízy</em>` : `<small>${esc(status(g))}</small>`}</button>`).join("");
}
function hgHubStats(k, extra){
  const per = {};
  hgDone(k).forEach(([, g]) => { const op = hgOpp(g), x = per[op] = per[op] || {v:0, p:0, r:0, n:0, s:0}; x[hgRes(g)]++; x.n++; if (extra) x.s += extra(g); });
  const rows = Object.entries(per).sort((a, b) => b[1].n - a[1].n);
  return rows.length ? `<div class="pk-stat">${rows.map(([c, x]) => `<div class="pk-sr"><span>${HG[k].ico} ${esc(shortName(nameOf(c)))}</span><span><b class="pk-sv">${x.v}</b> : <b class="pk-sp">${x.p}</b>${x.r ? ` <small>· remízy ${x.r}</small>` : ""}${extra ? ` <small>· průměr ${String(Math.round(x.s / x.n * 10) / 10).replace(".", ",")} páru</small>` : ""}</span></div>`).join("")}</div>` : `<p class="ch-empty">Zatím žádná dohraná hra s kolegou.</p>`;
}
function hgAIStats(k, bl){
  const levels = [1, 2, 3].filter(l => bl[l] && (bl[l].v + bl[l].p + (bl[l].r || 0)));
  return levels.length ? `<div class="pk-stat">${levels.map(l => `<div class="pk-sr"><span>🖥️ ${PK_LVL[l]}</span><span><b class="pk-sv">${bl[l].v}</b> : <b class="pk-sp">${bl[l].p}</b>${bl[l].r ? ` <small>· remízy ${bl[l].r}</small>` : ""}</span></div>`).join("")}</div>` : `<p class="ch-empty">Zatím žádná dohraná hra.</p>`;
}
function hgHist(k, hist, rowOnline, rowAI){
  const all = [...hgDone(k).map(([id, g]) => ({at:ms(g.zmeneno), html:rowOnline(id, g)})), ...(hist || []).map(h => ({at:h.at, html:rowAI(h)}))].sort((a, b) => b.at - a.at).slice(0, 40);
  return all.length ? `<div class="pk-hist">${all.map(x => x.html).join("")}</div>` : `<p class="ch-empty">Zatím žádné.</p>`;
}
const HG_RES = {v:"Výhra", p:"Prohra", r:"Remíza"};
function hgMount(idv, label, onClick){
  if ($(idv)) return $(idv);
  const v = document.createElement("div"); v.className = "pk-ov" + (O.desk ? " desk" : ""); v.id = idv;
  v.setAttribute("role", "dialog"); v.setAttribute("aria-label", label);
  document.body.appendChild(v); v.addEventListener("click", onClick);
  return v;
}
const hgTop = (t, n) => `<div class="pk-top"><button type="button" class="pk-back" data-hgx aria-label="Zavřít hru">‹</button><b>${t}</b><span class="pk-n">${n || ""}</span></div>`;

/* ================= pexeso =================
   36 karet = 18 párů. S kolegou: rozložení zná jen server (pexesoKarty/{id}); hráč zapíše otoc{od,i},
   server kartu odhalí (prvni / posledni / nalezeno). Proti počítači vše v telefonu (localStorage „pxAI“). */
const PX_E = ["🚓","👮","🚨","🔦","📻","🗝️","🚔","🦺","⛑️","🧭","📟","🚲","🐕","🔒","📸","🚦","🧯","🏍️"];
const PX_N = 36, PX_P = 18;
function pxDeal(){ const a = []; for (let i = 0; i < PX_P; i++) a.push(i, i); for (let i = a.length - 1; i > 0; i--){ const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const pxPairsTxt = n => `${n} ${n === 1 ? "pár" : n >= 2 && n <= 4 ? "páry" : "párů"}`;
function pxAIload(){ try { return JSON.parse(localStorage.getItem("pxAI") || "null"); } catch (e){ return null; } }
function pxAIsave(g){ try { localStorage.setItem("pxAI", JSON.stringify(g)); } catch (e){} }
function pxAInew(lvl){ const o = pxAIload() || {}, zac = o.zacina === "ty" ? "pc" : "ty";
  return {karty:pxDeal(), nal:{}, prvni:null, tah:zac, zacina:zac, pary:{ty:0, pc:0}, mem:{}, lvl:lvl || o.lvl || 2, faze:"hra", tahu:0, posledni:null, bl:o.bl || {}, hist:o.hist || []}; }
const PX_MEM = {1:.25, 2:.6, 3:1};
function pxSee(g, i){ if (Math.random() < PX_MEM[g.lvl]) g.mem[i] = g.karty[i]; }
function pxAIrec(g, r){ const L = g.bl[g.lvl] = g.bl[g.lvl] || {v:0, p:0, r:0}; L[r]++; g.hist.unshift({at:Date.now(), lvl:g.lvl, r, ty:g.pary.ty, pc:g.pary.pc}); g.hist = g.hist.slice(0, 40); }
function pxAIend(g){
  if (g.pary.ty + g.pary.pc < PX_P) return false;
  g.faze = "konec"; g.vitez = g.pary.ty > g.pary.pc ? "ty" : g.pary.pc > g.pary.ty ? "pc" : null;
  pxAIrec(g, g.vitez === "ty" ? "v" : g.vitez === "pc" ? "p" : "r"); return true;
}
// vyhodnocení dvojice (ty i počítač)
function pxAIpair(g, who, i, j, done){
  const a = g.karty[i], b = g.karty[j], hit = a === b;
  S.pxShow = {i, j, a, b}; g.tahu++; g.posledni = {od:who, i, j, a, b, shoda:hit}; pxRender();
  setTimeout(() => {
    if (S.px !== g) return;
    S.pxShow = null; g.prvni = null;
    if (hit){ g.nal[i] = who; g.nal[j] = who; g.pary[who]++; delete g.mem[i]; delete g.mem[j]; }
    else g.tah = who === "ty" ? "pc" : "ty";
    const end = pxAIend(g); pxAIsave(g); pxRender();
    if (!end) done(hit);
  }, hit ? 700 : 1400);
}
function pxAIclick(i){
  const g = S.px; if (g.faze !== "hra" || g.tah !== "ty" || S.pxBusy || S.pxShow || g.nal[i] != null || g.prvni === i) return;
  pxSee(g, i);
  if (g.prvni == null){ g.prvni = i; pxAIsave(g); pxRender(); return; }
  S.pxBusy = true;
  pxAIpair(g, "ty", g.prvni, i, () => { S.pxBusy = false; if (g.tah === "pc") pxPcTurn(); else pxRender(); });
}
function pxPcTurn(){
  const g = S.px; if (!g || g.faze !== "hra" || g.tah !== "pc") return;
  S.pxBusy = true; pxRender();
  const open = [...Array(PX_N).keys()].filter(i => g.nal[i] == null);
  const pick = a => a[Math.floor(Math.random() * a.length)];
  setTimeout(() => {
    if (S.px !== g) return;
    const known = {}; let pair = null;
    Object.entries(g.mem).forEach(([i, v]) => { i = +i; if (g.nal[i] != null) return; if (known[v] != null && !pair) pair = [known[v], i]; else known[v] = i; });
    const unknown = open.filter(i => g.mem[i] == null);
    const i = pair ? pair[0] : pick(unknown.length ? unknown : open);
    g.prvni = i; pxSee(g, i); pxRender();
    setTimeout(() => {
      if (S.px !== g) return;
      const v = g.karty[i];
      const m = Object.entries(g.mem).find(([k, x]) => +k !== i && x === v && g.nal[+k] == null);
      const rest = open.filter(k => k !== i && g.mem[k] == null), rest2 = open.filter(k => k !== i);
      const j = m ? +m[0] : pick(rest.length ? rest : rest2);
      pxSee(g, j);
      pxAIpair(g, "pc", i, j, hit => { if (hit) pxPcTurn(); else { S.pxBusy = false; pxRender(); } });
    }, 750);
  }, 650);
}
/* s kolegem */
function pxStatus(g){
  const p = surname(nameOf(hgOpp(g))), me = hgMe(), a = (g.pary || {})[me] || 0, b = (g.pary || {})[hgOpp(g)] || 0;
  if (g.faze === "konec"){
    if (g.vzdal) return String(g.vzdal) === me ? "Vzdal jsi" : `${p} to vzdal – vyhrál jsi`;
    return g.vitez == null ? `Remíza ${a} : ${b}` : String(g.vitez) === me ? `Vyhrál jsi ${a} : ${b}! 🏆` : `Vyhrál ${p} ${b} : ${a}`;
  }
  return hgMyTurn(g) ? (g.prvni ? "Otoč druhou kartu" : "Jsi na tahu – otoč dvě karty") : `Na tahu je ${p}`;
}
async function pxFlip(i){
  const id = S.px.online, g = hgGames("px")[id]; if (!hgMyTurn(g) || S.pxBusy || S.pxShow) return;
  if ((g.nalezeno || {})[i] || (g.prvni && g.prvni.i === i)) return;
  S.pxBusy = true; S.pxWait = i; pxRender();
  try { await O.db.collection("pexeso").doc(id).update({otoc:{od:hgMe(), i, at:Date.now()}, zmeneno:FV().serverTimestamp()}); }
  catch (e){ S.pxBusy = false; S.pxWait = null; S.pxMsg = "Kartu se nepodařilo otočit."; pxRender(); return; }
  clearTimeout(S.pxT); S.pxT = setTimeout(() => { if (S.pxBusy){ S.pxBusy = false; S.pxWait = null; S.pxMsg = "Server zatím neodpověděl – zkus to za chvíli znovu."; pxRender(); } }, 20000);
}
function pxOnUpdate(){
  const P = S.px; if (!P || !P.online) return;
  const g = hgGames("px")[P.online]; if (!g) return;
  if (S.pxBusy && !g.otoc){ S.pxBusy = false; S.pxWait = null; clearTimeout(S.pxT); }
  const L = g.posledni;
  if (L && L.at && L.at !== P.seenAt){
    const first = P.seenAt == null; P.seenAt = L.at;
    if (!first && !L.shoda){ S.pxShow = {i:L.i, j:L.j, a:L.a, b:L.b}; clearTimeout(S.pxShowT); S.pxShowT = setTimeout(() => { S.pxShow = null; pxRender(); }, 1800); }
    const kdo = String(L.od) === hgMe() ? "Ty" : surname(nameOf(L.od));
    S.pxMsg = `${kdo}: ${PX_E[L.a]} a ${PX_E[L.b]} – ${L.shoda ? "pár! " + (String(L.od) === hgMe() ? "Hraješ znovu." : "Hraje znovu.") : "nepasují."}`;
  }
  pxRender();
}
function pxOpen(id){
  S.px = {online:id, seenAt:null}; S.pxShow = null; S.pxBusy = false; S.pxMsg = "";
  hgMount("pxOv", "Pexeso", pxClick); pxOnUpdate(); pxRender(); hraBeat();
}
function pxOpenAI(){
  let g = pxAIload(); if (!g || g.faze !== "hra" || !g.karty) g = pxAInew(); pxAIsave(g);
  S.px = g; S.pxShow = null; S.pxBusy = false; S.pxMsg = "";
  hgMount("pxOv", "Pexeso", pxClick); pxRender();
  if (g.tah === "pc") pxPcTurn();
}
function pxClose(){ const v = $("pxOv"); if (v) v.remove(); presStop(); S.px = null; S.pxBusy = false; S.pxShow = null; clearTimeout(S.pxT); hraBeat(); if (S.open && S.view === "list") renderList(); }
function pxClick(e){
  const c = x => e.target.closest(x), P = S.px; if (!P) return;
  if (c("[data-hgx]")){ pxClose(); return; }
  const card = c("[data-pxi]"); if (card){ const i = +card.dataset.pxi; if (P.online) pxFlip(i); else pxAIclick(i); return; }
  if (c("[data-hgchat]")){ const g = hgGames("px")[P.online]; pxClose(); if (g) CH.openThread(g.vlakno || dmId(O.me, hgOpp(g))); return; }
  if (c("[data-hgresign]")){ hgResign("px", P.online); return; }
  if (c("[data-hgre]")){ const g = hgGames("px")[P.online]; if (g){ const p = hgOpp(g), id = P.online; pxClose(); hgChallenge("px", p, id); } return; }
  const lv = c("[data-hglvl]"); if (lv && !P.online){ if (P.tahu && P.faze === "hra" && !confirm("Změnou obtížnosti začne nová hra. Pokračovat?")) return;
    S.px = pxAInew(+lv.dataset.hglvl); S.px.zacina = P.zacina; S.px.tah = P.zacina; pxAIsave(S.px); S.pxBusy = false; S.pxShow = null; pxRender(); if (S.px.tah === "pc") pxPcTurn(); return; }
  if (c("[data-hgnew]") && !P.online){ if (P.faze === "hra" && P.tahu > 2){ if (!confirm("Rozehraná hra se počítá jako prohra. Nová hra?")) return; pxAIrec(P, "p"); }
    S.px = pxAInew(P.lvl); S.px.bl = P.bl; S.px.hist = P.hist; pxAIsave(S.px); S.pxBusy = false; S.pxShow = null; pxRender(); if (S.px.tah === "pc") pxPcTurn(); return; }
}
function pxRender(){
  const v = $("pxOv"), P = S.px; if (!v || !P) return;
  const on = !!P.online, g = on ? hgGames("px")[P.online] : P;
  if (!g){ v.innerHTML = `<div class="pk-in">${hgTop("Pexeso")}<p class="pk-st">Hra se načítá…</p></div>`; return; }
  const me = hgMe(), op = on ? hgOpp(g) : null;
  const face = {}, own = {};
  if (on){ Object.entries(g.nalezeno || {}).forEach(([i, x]) => { face[i] = x.v; own[i] = String(x.od) === me ? "me" : "op"; }); if (g.prvni) face[g.prvni.i] = g.prvni.v; }
  else { Object.entries(g.nal).forEach(([i, w]) => { face[i] = g.karty[i]; own[i] = w === "ty" ? "me" : "op"; }); if (g.prvni != null) face[g.prvni] = g.karty[g.prvni]; }
  if (S.pxShow){ face[S.pxShow.i] = S.pxShow.a; face[S.pxShow.j] = S.pxShow.b; }
  const myTurn = on ? hgMyTurn(g) : g.faze === "hra" && g.tah === "ty" && !S.pxBusy;
  const can = myTurn && !S.pxBusy && !S.pxShow;
  let cards = "";
  for (let i = 0; i < PX_N; i++){
    const f = face[i], o = own[i], flip = f != null && !o;
    const cls = o ? `m ${o}` : flip ? "f" : S.pxWait === i ? "b w" : "b";
    cards += `<button type="button" class="px-c ${cls}" data-pxi="${i}" aria-label="Karta ${i + 1}${f != null ? " " + (i + 1) : ""}"${!can || o || flip ? ' tabindex="-1"' : ""}>${f != null ? PX_E[f] : ""}</button>`;
  }
  const pMe = on ? (g.pary || {})[me] || 0 : g.pary.ty, pOp = on ? (g.pary || {})[op] || 0 : g.pary.pc;
  const opN = on ? surname(nameOf(op)) : "🖥️ Počítač";
  const end = g.faze === "konec";
  let st;
  if (on) st = S.pxBusy ? "Otáčím kartu…" : pxStatus(g);
  else st = end ? (g.vitez === "ty" ? `Vyhrál jsi ${pMe} : ${pOp}! 🏆` : g.vitez === "pc" ? `Vyhrál počítač ${pOp} : ${pMe}` : `Remíza ${pMe} : ${pOp}`)
    : g.tah === "pc" ? "Hraje počítač…" : g.prvni != null ? "Otoč druhou kartu" : "Jsi na tahu – otoč dvě karty";
  let msg = S.pxMsg || "";
  if (!on && g.posledni){ const L = g.posledni; msg = `${L.od === "ty" ? "Ty" : "Počítač"}: ${PX_E[L.a]} a ${PX_E[L.b]} – ${L.shoda ? "pár!" : "nepasují."}`; }
  const left = PX_P - pMe - pOp;
  const win = on ? String(g.vitez) === me : g.vitez === "ty";
  const btns = on ? (end ? `<button type="button" class="pk-b sec" data-hgchat>Chat</button><button type="button" class="pk-b" data-hgre>Odveta</button>`
      : `<button type="button" class="pk-b sec" data-hgresign>Vzdát</button><button type="button" class="pk-b sec" data-hgchat>Chat</button>`)
    : `<button type="button" class="pk-b sec" data-hgx>Zpět</button><button type="button" class="pk-b${end ? "" : " sec"}" data-hgnew>Nová hra</button>`;
  const cap = on ? `${PX_P} párů · zbývá ${left} · po nalezení páru hraješ znovu`
    : `Obtížnost: ${[1, 2, 3].map(l => `<button type="button" class="pk-l${g.lvl === l ? " on" : ""}" data-hglvl="${l}">${PK_LVL[l]}</button>`).join(" · ")}<br>Zbývá ${pxPairsTxt(left)} · ${g.zacina === "pc" ? "tuto hru začínal počítač" : "tuto hru začínáš ty"}`;
  v.innerHTML = `<div class="pk-in">${hgTop(on ? "Pexeso" : "Pexeso · počítač", `tah ${g.tahu || 0}`)}
    <div class="pk-pl"><span class="pk-p${myTurn && !end ? " on" : ""}">🃏 ${on ? esc(surname(meName())) + " (ty)" : "Ty"}</span><span class="pk-p${!myTurn && !end ? " on" : ""}">${esc(opN)}${on ? "" : " · " + PK_LVL[g.lvl]}</span></div>${on ? presHTML(op, "pex:" + P.online) : ""}
    <div class="px-sc"><div><span class="me">${pMe}</span><small>tvoje páry</small></div><span class="px-dv">:</span><div><span class="op">${pOp}</span><small>${esc(on ? opN : "počítač")}</small></div></div>
    <p class="pk-st${win ? " win" : ""}" style="font-size:21px;margin:0 0 6px">${esc(st)}</p>
    <div class="px-g${can ? " can" : ""}">${cards}</div>
    <p class="ld-msg">${esc(msg)}</p>
    <div class="pk-btns">${btns}</div>
    <p class="pk-cap">${cap}</p></div>`;
}
function pxCardHTML(id, m){
  const g = hgGames("px")[id];
  if (!g) return `<div class="pk-card"><b>🃏 Pexeso</b><small>Hra se načítá nebo už není k dispozici.</small></div>`;
  const me = hgMe(), op = hgOpp(g), hot = hgMyTurn(g);
  return `<div class="pk-card"><b>🃏 ${g.faze === "konec" ? "Pexeso – konec" : `Pexeso · ${(g.pary || {})[me] || 0} : ${(g.pary || {})[op] || 0}`}</b>
    <small>${g.tahu ? "" : `${esc(surname(nameOf(String(m.od))))} vs. ${esc(surname(nameOf((g.hraci || []).map(String).find(c => c !== String(m.od)) || "")))} · 18 párů. `}<span class="${hot ? "hot" : ""}">${esc(pxStatus(g))}</span></small>
    <button type="button" class="pk-go" data-chhg="px:${esc(id)}">${g.faze === "konec" ? "Zobrazit hru" : hot ? "Hrát" : "Otevřít hru"}</button></div>`;
}
function pxHubHTML(){
  const ai = pxAIload() || {}, run = ai.faze === "hra" && ai.karty;
  const rows = hgHubRows("px", g => `na tahu je ${surname(nameOf(hgOpp(g)))}`);
  return `<div class="ch-sec">Rozehrané hry</div><div class="pk-box">${rows}${run ? `<button type="button" class="pk-row" data-chpxai><span>🖥️ <b>Počítač</b> · ${PK_LVL[ai.lvl] || ""}</span><small>${ai.pary.ty} : ${ai.pary.pc}</small></button>` : ""}${!rows && !run ? `<p class="ch-empty" style="margin:0 0 6px">Žádná rozehraná hra.</p>` : ""}
      <div class="pk-btns"><button type="button" class="pk-b" data-chpxai>${run ? "Počítač – pokračovat" : "Hrát proti počítači"}</button><button type="button" class="pk-b sec" data-chgpick="px">Výzva…</button></div></div>
    <div class="ch-sec">Statistiky – proti kolegům</div>${hgHubStats("px", g => (g.pary || {})[hgMe()] || 0)}
    <div class="ch-sec">Statistiky – proti počítači</div>${hgAIStats("px", ai.bl || {})}
    <div class="ch-sec">Odehrané hry</div>${hgHist("px", ai.hist,
      (id, g) => { const r = hgRes(g), me = hgMe(); return `<button type="button" class="pk-h" data-chhg="px:${esc(id)}"><span><b>🃏 ${esc(shortName(nameOf(hgOpp(g))))}</b><small>${pkDate(ms(g.zmeneno))} · ${(g.pary || {})[me] || 0} : ${(g.pary || {})[hgOpp(g)] || 0}${g.vzdal ? " · vzdáno" : ""}</small></span><i class="r-${r}">${HG_RES[r]}</i></button>`; },
      h => `<div class="pk-h"><span><b>🖥️ Počítač · ${PK_LVL[h.lvl] || ""}</b><small>${pkDate(h.at)} · ${h.ty} : ${h.pc}</small></span><i class="r-${h.r}">${HG_RES[h.r]}</i></div>`)}`;
}

/* ================= šachy – hra ================= */
const shTahu = n => `${n} ${n === 1 ? "tah" : n >= 2 && n <= 4 ? "tahy" : "tahů"}`;
// figury jako obrázky (SVG) – znaky ♟ apod. iPhone kreslí jako barevné emoji a nejde jim nastavit barva
const SH_SVG = {
  P:'<circle cx="22.5" cy="13" r="5.5"/><path d="M16.5 35 L18.5 25 Q15 22.5 17 19.5 L28 19.5 Q30 22.5 26.5 25 L28.5 35 Z"/><rect x="11.5" y="34" width="22" height="5" rx="2"/>',
  R:'<path d="M12 9 h4.5 v3.5 h3.5 v-3.5 h5 v3.5 h3.5 v-3.5 h4.5 v8.5 l-3 2.5 v13 h-15 v-13 l-3 -2.5 z"/><rect x="11" y="34" width="23" height="5" rx="2"/>',
  B:'<circle cx="22.5" cy="8" r="2.8"/><path d="M15.5 33 Q13 24.5 22.5 11.5 Q32 24.5 29.5 33 Z"/><path d="M19.5 21.5 L25.5 18" fill="none" stroke="#L"/><rect x="11.5" y="33" width="22" height="6" rx="2"/>',
  N:'<path d="M13 39 L33 39 Q35 26 30 17 Q26 9.5 19.5 9 L18 5.5 L15.8 10.2 Q11 13.5 9.5 21 Q9.2 24 12 24.5 L15.5 22.5 Q18.5 21.5 21 20 Q19.5 26 13.8 30.5 Z"/><circle cx="17.5" cy="14.5" r="1.4" fill="#L" stroke="none"/>',
  Q:'<path d="M10.5 31.5 L12 15 L17 25 L19.2 11.5 L22.5 24 L25.8 11.5 L28 25 L33 15 L34.5 31.5 Z"/><circle cx="12" cy="13.3" r="2.3"/><circle cx="19.2" cy="9.6" r="2.3"/><circle cx="25.8" cy="9.6" r="2.3"/><circle cx="33" cy="13.3" r="2.3"/><rect x="11" y="32" width="23" height="7" rx="2"/>',
  K:'<path d="M22.5 3.5 v9 M18.5 7 h8" fill="none" stroke-width="3.2"/><path d="M14 33 Q10 21 17 18.5 Q20.5 17.5 22.5 21 Q24.5 17.5 28 18.5 Q35 21 31 33 Z"/><rect x="11" y="32" width="23" height="7" rx="2"/>'
};
// bílé: bílá výplň s tmavým obrysem; černé: tmavá výplň se světlou linkou uvnitř
const shPiece = (u, w) => `<svg viewBox="0 0 45 45" aria-hidden="true"><g fill="${w ? "#FFFFFF" : "#1D2A4D"}" stroke="#1D2A4D" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">${SH_SVG[u].replace(/#L/g, w ? "#1D2A4D" : "#EEF1E6")}</g></svg>`;
const SH_G = {K:"♚", Q:"♛", R:"♜", B:"♝", N:"♞", P:"♟"};
const SH_END = {mat:"mat", pat:"pat", material:"nedostatek materiálu", "50":"pravidlo 50 tahů", opakovani:"trojí opakování", vzdal:"vzdání", remiza:"dohoda"};
function shAIload(){ try { return JSON.parse(localStorage.getItem("shAI") || "null"); } catch (e){ return null; } }
function shAIsave(g){ try { localStorage.setItem("shAI", JSON.stringify(g)); } catch (e){} }
function shAInew(lvl){ const o = shAIload() || {}, ja = o.ja === "w" ? "b" : "w";
  return {fen:SH_START, tahy:[], pozice:[shKey(SH_START)], posledni:null, ja, lvl:lvl || o.lvl || 2, faze:"hra", vitez:null, vysledek:null, bl:o.bl || {}, hist:o.hist || []}; }
function shAIrec(g, r){ const L = g.bl[g.lvl] = g.bl[g.lvl] || {v:0, p:0, r:0}; L[r]++; g.hist.unshift({at:Date.now(), lvl:g.lvl, r, n:g.tahy.length, typ:g.vysledek}); g.hist = g.hist.slice(0, 40); }
// aplikovat tah na lokální/online objekt hry → vrací změny
function shApply(g, m){
  const s = shParse(g.fen), all = shLegal(s), mm = all.find(x => x.f === m.f && x.t === m.t && (x.pr || "").toUpperCase() === (m.pr || "").toUpperCase());
  if (!mm) return null;
  const san = shSan(s, mm, all), n = shMake(s, mm), fen = shFen(n), poz = (g.pozice || []).concat(shKey(fen));
  return {fen, san, tahy:(g.tahy || []).concat(san), pozice:poz.slice(-120), posledni:[mm.f, mm.t], konec:shEnd(n, poz)};
}
function shMyColor(g){ return S.sh && !S.sh.online ? g.ja : String(g.bily) === hgMe() ? "w" : "b"; }
function shCanMove(g){ if (!g || g.faze !== "hra" || S.shBusy) return false; const s = shParse(g.fen), col = shMyColor(g); return (s.w ? "w" : "b") === col && (S.sh.online ? hgMyTurn(g) : true); }
function shCur(){ return S.sh ? (S.sh.online ? hgGames("sh")[S.sh.online] : S.sh) : null; }
function shDo(m){
  const g = shCur(); S.shSel = null; S.shPend = null; S.shPromo = null;
  if (S.sh.uloha) ulMove(m); else if (S.sh.online) shoMove(S.sh.online, m); else shAImove(m);
}
function shAImove(m){
  const g = S.sh, r = shApply(g, m); if (!r) return;
  Object.assign(g, {fen:r.fen, tahy:r.tahy, pozice:r.pozice, posledni:r.posledni});
  if (r.konec){ shAIfinish(g, r.konec); return; }
  shAIsave(g); shRender(); shPcTurn();
}
function shAIfinish(g, e){
  g.faze = "konec"; g.vysledek = e.typ; g.vitez = e.vitez ? (e.vitez === g.ja ? "ty" : "pc") : null;
  shAIrec(g, g.vitez === "ty" ? "v" : g.vitez === "pc" ? "p" : "r"); shAIsave(g); S.shBusy = false; shRender();
}
function shPcTurn(){
  const g = S.sh; if (!g || g.online || g.faze !== "hra") return;
  const s = shParse(g.fen); if ((s.w ? "w" : "b") === g.ja) return;
  S.shBusy = true; shRender();
  setTimeout(() => {
    if (S.sh !== g) return;
    const m = shAI(s, g.lvl); if (!m){ S.shBusy = false; return; }
    const r = shApply(g, m);
    Object.assign(g, {fen:r.fen, tahy:r.tahy, pozice:r.pozice, posledni:r.posledni});
    S.shBusy = false;
    if (r.konec){ shAIfinish(g, r.konec); return; }
    shAIsave(g); shRender();
  }, 350);
}
async function shoMove(id, m){
  const ref = O.db.collection("sachy").doc(id), me = hgMe();
  S.shBusy = true; shRender();
  try {
    await O.db.runTransaction(async tx => {
      const d = (await tx.get(ref)).data();
      if (!d || d.faze !== "hra" || String(d.tah) !== me) throw new Error("tah");
      const r = shApply(d, m); if (!r) throw new Error("pravidla");
      const op = (d.hraci || []).map(String).find(c => c !== me);
      const upd = {fen:r.fen, tahy:r.tahy, pozice:r.pozice, posledni:r.posledni, pocet:(d.pocet || 0) + 1, tah:op, remiza:null, zmeneno:FV().serverTimestamp()};
      if (r.konec){ upd.faze = "konec"; upd.tah = null; upd.vysledek = r.konec.typ; upd.vitez = r.konec.vitez ? (r.konec.vitez === "w" ? String(d.bily) : (String(d.bily) === me ? op : me)) : null; }
      tx.update(ref, upd);
    });
  } catch (e){ toast(e.message === "tah" ? "Teď nejsi na tahu." : e.message === "pravidla" ? "Tento tah není podle pravidel." : "Tah se nepodařilo uložit."); }
  S.shBusy = false; shRender();
}
async function shoDraw(act){
  const id = S.sh.online, g = hgGames("sh")[id]; if (!g || g.faze !== "hra") return;
  const ref = O.db.collection("sachy").doc(id), ts = FV().serverTimestamp();
  try {
    if (act === "offer"){ if (!confirm("Nabídnout soupeři remízu?")) return; await ref.update({remiza:hgMe(), zmeneno:ts}); toast("Remíza nabídnuta."); }
    else if (act === "accept") await ref.update({faze:"konec", vitez:null, vysledek:"remiza", tah:null, remiza:null, zmeneno:ts});
    else if (act === "decline") await ref.update({remiza:null, zmeneno:ts});
  } catch (e){ toast("Nepodařilo se uložit."); }
}
function shOpen(id){ S.sh = {online:id}; S.shSel = null; S.shPend = null; S.shPromo = null; S.shBusy = false; hgMount("shOv", "Šachy", shClick); shRender(); hraBeat(); }
function shOpenAI(){
  let g = shAIload(); if (!g || g.faze !== "hra" || !g.fen) g = shAInew(); shAIsave(g);
  S.sh = g; S.shSel = null; S.shPend = null; S.shPromo = null; S.shBusy = false;
  hgMount("shOv", "Šachy", shClick); shRender(); shPcTurn();
}
function shClose(){ const v = $("shOv"); if (v) v.remove(); presStop(); S.sh = null; S.shBusy = false; hraBeat(); if (S.open && S.view === "list") renderList(); }
function shClick(e){
  const c = x => e.target.closest(x), P = S.sh; if (!P) return;
  if (c("[data-hgx]")){ shClose(); return; }
  const g = shCur(); if (!g) return;
  if (P.uloha){
    if (c("[data-ulhint]")){ ulHint(); return; }
    if (c("[data-ulsol]")){ ulSolution(); return; }
    if (c("[data-ulre]")){ ulOpen(P.uloha.id); return; }
    if (c("[data-ulnext]")){ const nx = ulNext(P.uloha.n, P.uloha.id); if (nx) ulOpen(nx); return; }
    if (c("[data-shq]")){ S.ulBad = null; S.ulMsg = ""; }
  }
  const pr = c("[data-shpr]"); if (pr){ const m = S.shPromo; S.shPromo = null; if (m) shDo({...m, pr:pr.dataset.shpr}); else shRender(); return; }
  if (c("[data-shprx]")){ S.shPromo = null; shRender(); return; }
  const q = c("[data-shq]");
  if (q){ if (!shCanMove(g)) return;
    const i = +q.dataset.shq, s = shParse(g.fen), all = shLegal(s), mine = s.b[i] !== "." && shIsW(s.b[i]) === s.w;
    if (S.shSel != null){
      const ms = all.filter(m => m.f === S.shSel && m.t === i);
      if (ms.length){
        if (ms[0].pr){ S.shPromo = {f:S.shSel, t:i}; shRender(); return; }
        if (O.desk || (S.shPend && S.shPend.t === i)){ shDo({f:S.shSel, t:i}); return; }
        S.shPend = {f:S.shSel, t:i, san:shSan(s, ms[0], all)}; shRender(); return;
      }
    }
    if (mine){ S.shSel = S.shSel === i ? null : i; S.shPend = null; shRender(); return; }
    S.shSel = null; S.shPend = null; shRender(); return;
  }
  if (c("[data-shgo]")){ if (S.shPend) shDo({f:S.shPend.f, t:S.shPend.t}); return; }
  if (c("[data-hgchat]")){ const og = hgGames("sh")[P.online]; shClose(); if (og) CH.openThread(og.vlakno || dmId(O.me, hgOpp(og))); return; }
  if (c("[data-hgresign]")){ if (P.online) hgResign("sh", P.online); else if (g.faze === "hra" && confirm("Opravdu to vzdát?")){ g.vysledek = "vzdal"; g.faze = "konec"; g.vitez = "pc"; shAIrec(g, "p"); shAIsave(g); shRender(); } return; }
  const dr = c("[data-shdraw]"); if (dr){ shoDraw(dr.dataset.shdraw); return; }
  if (c("[data-hgre]")){ const og = hgGames("sh")[P.online]; if (og){ const p = hgOpp(og), id = P.online; shClose(); hgChallenge("sh", p, id); } return; }
  const lv = c("[data-hglvl]"); if (lv && !P.online){ if (g.tahy.length && g.faze === "hra" && !confirm("Změnou obtížnosti začne nová hra. Pokračovat?")) return;
    S.sh = shAInew(+lv.dataset.hglvl); S.sh.ja = g.ja; shAIsave(S.sh); S.shSel = null; shRender(); shPcTurn(); return; }
  if (c("[data-hgnew]") && !P.online){ if (g.faze === "hra" && g.tahy.length > 3){ if (!confirm("Rozehraná hra se počítá jako prohra. Nová hra?")) return; g.vysledek = "vzdal"; shAIrec(g, "p"); }
    S.sh = shAInew(g.lvl); S.sh.bl = g.bl; S.sh.hist = g.hist; shAIsave(S.sh); S.shSel = null; S.shBusy = false; shRender(); shPcTurn(); return; }
}
function shStatus(g){
  const op = hgOpp(g), p = surname(nameOf(op)), me = hgMe();
  if (g.faze === "konec"){
    if (g.vzdal) return String(g.vzdal) === me ? "Vzdal jsi" : `${p} to vzdal – vyhrál jsi`;
    if (g.vitez == null) return `Remíza – ${SH_END[g.vysledek] || "dohoda"}`;
    return String(g.vitez) === me ? "Mat – vyhrál jsi! 🏆" : `Mat – vyhrál ${p}`;
  }
  const chk = shInCheck(shParse(g.fen));
  if (g.remiza && String(g.remiza) !== me) return `${p} nabízí remízu`;
  return hgMyTurn(g) ? (chk ? "Šach! Jsi na tahu" : `Jsi na tahu – ${String(g.bily) === me ? "bílý" : "černý"}`) : (chk ? `Šach! Na tahu je ${p}` : `Na tahu je ${p}`);
}
function shCaptured(b){ // co chybí oproti začátku: {w:[…], b:[…]} – sebrané figury dané barvy
  const full = {P:8, N:2, B:2, R:2, Q:1}, cnt = {};
  b.forEach(p => { if (p !== ".") cnt[p] = (cnt[p] || 0) + 1; });
  const miss = w => Object.entries(full).flatMap(([u, n]) => Array(Math.max(0, n - (cnt[w ? u : u.toLowerCase()] || 0))).fill(u)).reverse();
  return {w:miss(true), b:miss(false)};
}
function shBoardHTML(g, can, col){
  const s = shParse(g.fen), flip = col === "b", all = can ? shLegal(s) : [];
  const tg = S.shSel != null ? all.filter(m => m.f === S.shSel) : [];
  const last = g.posledni || [], chk = shInCheck(s) ? shKing(s.b, s.w) : -1;
  let cells = "";
  for (let k = 0; k < 64; k++){
    const i = flip ? 63 - k : k, r = i >> 3, cc = i & 7, p = s.b[i];
    let cl = "sh-c " + ((r + cc) % 2 ? "d" : "l");
    if (last.includes(i)) cl += " last";
    if (i === S.shSel) cl += " sel";
    if (S.shPend && S.shPend.t === i) cl += " pend";
    if (tg.some(m => m.t === i)) cl += p !== "." || tg.some(m => m.t === i && m.ep) ? " cap" : " dot";
    if (i === chk) cl += " chk";
    cells += `<button type="button" class="${cl}" data-shq="${i}" aria-label="${shName(i)}${p !== "." ? " " + (shIsW(p) ? "bílý " : "černý ") + ({K:"král", Q:"dáma", R:"věž", B:"střelec", N:"jezdec", P:"pěšec"})[p.toUpperCase()] : ""}">${p !== "." ? shPiece(p.toUpperCase(), shIsW(p)) : ""}</button>`;
  }
  const files = flip ? "hgfedcba" : "abcdefgh", ranks = flip ? "12345678" : "87654321";
  return `<div class="sh-b">${[...ranks].map((x, n) => `<span class="lb" style="grid-row:${n + 1}">${x}</span>`).join("")}<div class="sh-g">${cells}</div><div class="sh-cols">${[...files].map(x => `<span>${x}</span>`).join("")}</div></div>`;
}
function shMovesHTML(tahy){
  if (!tahy || !tahy.length) return "";
  let o = ""; for (let k = 0; k < tahy.length; k += 2) o += `<span>${k / 2 + 1}. ${esc(tahy[k])}${tahy[k + 1] ? " " + esc(tahy[k + 1]) : ""}</span> `;
  return `<div class="sh-mv"><b>Tahy:</b> ${o}</div>`;
}
function shRender(){
  const v = $("shOv"), P = S.sh; if (!v || !P) return;
  if (P.uloha){ ulRender(v); return; }
  const on = !!P.online, g = shCur();
  if (!g){ v.innerHTML = `<div class="pk-in">${hgTop("Šachy")}<p class="pk-st">Hra se načítá…</p></div>`; return; }
  const me = hgMe(), col = shMyColor(g), s = shParse(g.fen), can = shCanMove(g), end = g.faze === "konec";
  const turnMe = !end && (s.w ? "w" : "b") === col;
  const opN = on ? surname(nameOf(hgOpp(g))) : `🖥️ Počítač · ${PK_LVL[g.lvl]}`;
  const k = c => `<span class="sh-k">${shPiece("K", c === "w")}</span>`;
  let st;
  if (on) st = S.shBusy ? "Ukládám tah…" : shStatus(g);
  else st = end ? (g.vitez === "ty" ? "Mat – vyhrál jsi! 🏆" : g.vitez === "pc" ? (g.vysledek === "vzdal" ? "Vzdal jsi" : "Mat – vyhrál počítač") : `Remíza – ${SH_END[g.vysledek] || ""}`)
    : S.shBusy || !turnMe ? "Počítač přemýšlí…" : shInCheck(s) ? "Šach! Jsi na tahu" : `Jsi na tahu – ${col === "w" ? "bílý" : "černý"}`;
  const cap = shCaptured(s.b), opCol = col === "w" ? "b" : "w";
  const capRow = (list, c) => `<div class="sh-cap">${list.map(u => shPiece(u, c === "w")).join("")}</div>`;
  const lastSan = (g.tahy || []).length ? g.tahy[g.tahy.length - 1] : "";
  let msg = "";
  if (S.shPend) msg = `Táhnout ${S.shPend.san}? Potvrď tlačítkem, nebo klepni na pole znovu.`;
  else if (S.shSel != null) msg = "Vyber pole, kam táhnout (tečky, kroužek = braní).";
  else if (lastSan && !end) msg = `Poslední tah: ${lastSan}`;
  const offer = on && !end && g.remiza && String(g.remiza) !== me, myOffer = on && !end && String(g.remiza) === me;
  const btns = on ? (end ? `<button type="button" class="pk-b sec" data-hgchat>Chat</button><button type="button" class="pk-b" data-hgre>Odveta</button>`
      : offer ? `<button type="button" class="pk-b sec" data-shdraw="decline">Odmítnout remízu</button><button type="button" class="pk-b" data-shdraw="accept">Přijmout remízu</button>`
      : `<button type="button" class="pk-b sec" data-hgresign>Vzdát</button><button type="button" class="pk-b sec" data-hgchat>Chat</button>${S.shPend && !O.desk ? `<button type="button" class="pk-b" data-shgo>Táhnout ${esc(S.shPend.san)}</button>` : `<button type="button" class="pk-b sec" data-shdraw="offer" ${myOffer ? "disabled" : ""}>${myOffer ? "Remíza nabídnuta" : "Nabídnout remízu"}</button>`}`)
    : end ? `<button type="button" class="pk-b sec" data-hgx>Zpět</button><button type="button" class="pk-b" data-hgnew>Nová hra</button>`
    : `<button type="button" class="pk-b sec" data-hgresign>Vzdát</button>${S.shPend && !O.desk ? `<button type="button" class="pk-b" data-shgo>Táhnout ${esc(S.shPend.san)}</button>` : `<button type="button" class="pk-b sec" data-hgnew>Nová hra</button>`}`;
  const capTxt = on ? "" : `<p class="pk-cap">Obtížnost: ${[1, 2, 3].map(l => `<button type="button" class="pk-l${g.lvl === l ? " on" : ""}" data-hglvl="${l}">${PK_LVL[l]}</button>`).join(" · ")}<br>Hraješ ${col === "w" ? "bílými" : "černými"} – v další hře se barvy prohodí.</p>`;
  const promo = S.shPromo ? `<div class="sh-pro" role="dialog" aria-label="Proměna pěšce"><h3>Proměna pěšce na ${shName(S.shPromo.t)} – vyber figuru</h3><div>${[["Q", "Dáma"], ["R", "Věž"], ["B", "Střelec"], ["N", "Jezdec"]].map(([u, n]) => `<button type="button" data-shpr="${u}">${shPiece(u, col === "w")}<small>${n}</small></button>`).join("")}</div><button type="button" class="pk-b sec" data-shprx style="width:100%;margin-top:10px">Zrušit</button></div>` : "";
  const win = on ? String(g.vitez) === me : g.vitez === "ty";
  v.innerHTML = `<div class="pk-in">${hgTop(on ? "Šachy" : "Šachy · počítač", `tah ${Math.floor(((g.tahy || []).length) / 2) + 1}`)}
    <div class="pk-pl"><span class="pk-p${turnMe ? " on" : ""}">${k(col)} ${on ? esc(surname(meName())) + " (ty)" : "Ty"}</span><span class="pk-p${!end && !turnMe ? " on" : ""}">${k(opCol)} ${esc(opN)}</span></div>${on ? presHTML(hgOpp(g), "sach:" + P.online) : ""}
    <p class="pk-st${win ? " win" : ""}">${esc(st)}</p>
    ${capRow(cap[opCol], opCol)}
    ${shBoardHTML(g, can, col)}
    ${capRow(cap[col], col)}
    <p class="ld-msg">${esc(msg)}</p>
    <div class="pk-btns">${btns}</div>
    ${capTxt}${shMovesHTML(g.tahy)}${promo}</div>`;
}
function shCardHTML(id, m){
  const g = hgGames("sh")[id];
  if (!g) return `<div class="pk-card"><b>♞ Šachy</b><small>Hra se načítá nebo už není k dispozici.</small></div>`;
  const hot = hgMyTurn(g) || (g.remiza && String(g.remiza) !== hgMe() && g.faze === "hra");
  const bily = surname(nameOf(String(g.bily))), cerny = surname(nameOf((g.hraci || []).map(String).find(c => c !== String(g.bily)) || ""));
  return `<div class="pk-card"><b>♞ ${g.faze === "konec" ? "Šachy – konec" : `Šachy · tah ${Math.floor((g.tahy || []).length / 2) + 1}`}</b>
    <small>${(g.tahy || []).length ? "" : `♔ ${esc(bily)} vs. ♚ ${esc(cerny)}. `}<span class="${hot ? "hot" : ""}">${esc(shStatus(g))}</span></small>
    <button type="button" class="pk-go" data-chhg="sh:${esc(id)}">${g.faze === "konec" ? "Zobrazit hru" : hot ? "Táhnout" : "Otevřít hru"}</button></div>`;
}
function shHubHTML(){
  const ai = shAIload() || {}, run = ai.faze === "hra" && ai.fen && (ai.tahy || []).length;
  const rows = hgHubRows("sh", g => `na tahu je ${surname(nameOf(hgOpp(g)))}`);
  return `<div class="ch-sec">Rozehrané hry</div><div class="pk-box">${rows}${run ? `<button type="button" class="pk-row" data-chshai><span>🖥️ <b>Počítač</b> · ${PK_LVL[ai.lvl] || ""}</span><small>tah ${Math.floor(ai.tahy.length / 2) + 1}</small></button>` : ""}${!rows && !run ? `<p class="ch-empty" style="margin:0 0 6px">Žádná rozehraná hra.</p>` : ""}
      <div class="pk-btns"><button type="button" class="pk-b" data-chshai>${run ? "Počítač – pokračovat" : "Hrát proti počítači"}</button><button type="button" class="pk-b sec" data-chgpick="sh">Výzva…</button></div></div>
    ${ulHubHTML()}
    <div class="ch-sec">Statistiky – proti kolegům</div>${hgHubStats("sh")}
    <div class="ch-sec">Statistiky – proti počítači</div>${hgAIStats("sh", ai.bl || {})}
    <div class="ch-sec">Odehrané hry</div>${hgHist("sh", ai.hist,
      (id, g) => { const r = hgRes(g); return `<button type="button" class="pk-h" data-chhg="sh:${esc(id)}"><span><b>♞ ${esc(shortName(nameOf(hgOpp(g))))}</b><small>${pkDate(ms(g.zmeneno))} · ${shTahu(Math.ceil((g.tahy || []).length / 2))} · ${g.vzdal ? "vzdáno" : SH_END[g.vysledek] || ""}</small></span><i class="r-${r}">${HG_RES[r]}</i></button>`; },
      h => `<div class="pk-h"><span><b>🖥️ Počítač · ${PK_LVL[h.lvl] || ""}</b><small>${pkDate(h.at)} · ${shTahu(Math.ceil(h.n / 2))} · ${SH_END[h.typ] || ""}</small></span><i class="r-${h.r}">${HG_RES[h.r]}</i></div>`)}`;
}

/* ================= adresa do zprávy (hlídky) =================
   Našeptávač Mapy.com (stejný klíč jako RZ scanner), náhled mapy z Mapy.com, klepnutí otevře navigaci v Google Mapách.
   Zpráva: adresa{adresa, patro, lat, lon}. */
const MAPY_KEY = "nY-91216wSSQ5waRO4ABMmtDldTuDGTPzp8kd8WcsQM";
const ADR_CASTI = ["Horní Lhota", "Dolní Lhota", "Olešná", "Hořice", "Klepačov", "Lažánky", "Obůrka", "Těchov"];
const ADR_PATRA = ["", "suterén", "přízemí", "1. patro", "2. patro", "3. patro", "4. patro", "5. patro", "6. patro", "7. patro", "8. patro", "podkroví"];
const ADR_ICO = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg>';
const adrOn = t => !!t && t.typ === "hlidka";
const adrNav = a => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(a.adresa)}&travelmode=driving&dir_action=navigate`;
const adrImg = a => `https://api.mapy.cz/v1/static/map?lon=${a.lon}&lat=${a.lat}&zoom=16&width=320&height=130&scale=2&mapset=basic&markers=${encodeURIComponent(`color:red;size:normal;${a.lon},${a.lat}`)}&apikey=${MAPY_KEY}`;
/* adresa rozpoznaná z psaného textu („ulici sladkovského číslo 5 první patro“) – ověří se přes Mapy.com */
const ADR_CACHE = new Map();
const noDia = x => String(x).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const ADR_SKIP = /^(ulice|ulici|ul\.?|cislo|c\.?|c|cp\.?|c\.p\.?|na|v|ve|do|od|u|k|ke|z|ze|pod|nad|po|pred|za|dum|domu|byt|bytu|cast|casti|obec|mistni)$/;
function adrPatro(text){
  const t = noDia(text);
  if (/\bpodkrov/.test(t)) return "podkroví";
  if (/\bsuteren|\bsklep/.test(t)) return "suterén";
  if (/\bprizem/.test(t)) return "přízemí";
  const W = {prvni:1, druhe:2, druhy:2, treti:3, ctvrte:4, ctvrty:4, pate:5, paty:5, seste:6, sedme:7, osme:8};
  let m = t.match(/\b(\d{1,2})\s*\.?\s*(patr|p\.)/); if (m && +m[1] >= 1 && +m[1] <= 12) return `${+m[1]}. patro`;
  m = t.match(/\b(prvni|druhe|druhy|treti|ctvrte|ctvrty|pate|paty|seste|sedme|osme)\s+(patr|nadzem)/); if (m) return `${W[m[1]]}. patro`;
  return "";
}
function adrCands(text){
  const out = [], re = /(\d{1,4}[a-z]?(?:\/\d{1,4}[a-z]?)?)(?!\d)(?![:.,]\d)(?![a-z]{2})(?!\s*(?::|h\b|hod|min|km|kc|let|lidi|osob|aut|vozid|patr|\.\s*patr))/gi, raw = String(text);
  let m;
  while ((m = re.exec(raw))){
    if (raw[m.index - 1] === ":" || /\d/.test(raw[m.index - 1] || "")) continue;
    const words = raw.slice(0, m.index).split(/[\s,;]+/).filter(Boolean), keep = [];
    for (let i = words.length - 1; i >= 0 && keep.length < 3; i--){
      const w = words[i].replace(/[()"„“]/g, "");
      if (ADR_SKIP.test(noDia(w))){ if (keep.length) break; continue; }
      if (!/^\p{L}[\p{L}.\-]*$/u.test(w)) break;
      keep.unshift(w);
    }
    for (let k = keep.length; k >= 1; k--) out.push({ulice:keep.slice(-k).join(" "), cislo:m[1]});
  }
  return out.slice(0, 6);
}
async function adrDetect(text){
  const c = adrCands(text); if (!c.length) return null;
  for (const x of c){
    const key = noDia(`${x.ulice} ${x.cislo}`);
    let hit = ADR_CACHE.get(key);
    if (hit === undefined){
      try {
        const r = await fetch(`https://api.mapy.cz/v1/suggest?lang=cs&limit=5&type=regional.address&locality=${encodeURIComponent("BOX(16.52,49.30,16.78,49.45)")}&query=${encodeURIComponent(x.ulice + " " + x.cislo)}&apikey=${MAPY_KEY}`);
        const j = r.ok ? await r.json() : {items:[]}, u = noDia(x.ulice), cn = noDia(x.cislo);
        const it = (j.items || []).find(i => { const n = noDia(i.name); return n.split(/[\s/]+/).includes(cn.split("/")[0]) && n.includes(u.slice(0, Math.max(4, u.length - 3))); });
        hit = it ? {adresa:`${it.name}, Blansko`, lat:it.position && it.position.lat, lon:it.position && it.position.lon} : null;
      } catch (e){ hit = null; }
      ADR_CACHE.set(key, hit);
    }
    if (hit){ const p = adrPatro(text), a = {...hit}; if (p) a.patro = p; return a; }
  }
  return null;
}
// napojení na textové pole: po chvíli bez psaní zkusí najít adresu; cb(a|null)
function adrWatch(ta, cb){
  let tmr = null, last = "", no = new Set();
  ta.addEventListener("input", () => {
    clearTimeout(tmr);
    tmr = setTimeout(async () => {
      const v = ta.value.trim(); if (v === last) return; last = v;
      if (v.length < 6){ cb(null); return; }
      const a = await adrDetect(v); if (ta.value.trim() !== v) return;
      cb(a && !no.has(a.adresa) ? a : null);
    }, 700);
  });
  return {dismiss:a => { if (a) no.add(a.adresa); cb(null); }, reset:() => { last = ""; no.clear(); }};
}
const adrSugHTML = a => `<div class="adr-sg">${ADR_ICO}<div><b>${esc(a.adresa)}</b>${a.patro ? ` · ${esc(a.patro)}` : ""}<small>Našel jsem adresu v textu</small></div><button type="button" class="adr-sg-ok" data-sgok>+ Navigace</button><button type="button" class="adr-sg-x" data-sgx aria-label="Nepřidávat">✕</button></div>`;
/* oznámení od dozorčí služby (dozorci.html): druh, oznamovatel, telefon, vyřízeno */
function oznHead(m){ return m.vyrizeno ? `<div class="ozn-h"><span class="ozn-ok">✓ vyřízeno</span></div>` : (m.adresa ? "" : `<span class="ozn-nad">${esc((m.oznameni || {}).druh || "Oznámení")}</span>`); }
function oznFoot(m){ const o = m.oznameni || {}; const x = [];
  if (o.byt) x.push(`Byt / vchod: ${esc(o.byt)}`);
  if (o.oznamovatel || o.telefon) x.push(`Oznamovatel: ${esc(o.oznamovatel || "")}${o.telefon ? ` · <a href="tel:${esc(String(o.telefon).replace(/[^\d+]/g, ""))}">${esc(o.telefon)}</a>` : ""}`);
  return x.length ? `<div class="ozn-f">${x.join("<br>")}</div>` : ""; }
function adrHTML(a){
  const nav = esc(adrNav(a));
  return `<div class="ch-adr">${a.lat != null ? `<a class="adr-map" href="${nav}" target="_blank" rel="noopener" aria-label="Otevřít v Google Mapách"><img src="${esc(adrImg(a))}" alt="" loading="lazy" onerror="this.parentNode.remove()"></a>` : ""}
    <b>${esc(a.adresa || "")}</b>${a.patro ? `<i>${esc(a.patro)}</i>` : ""}
    <a class="adr-nav" href="${nav}" target="_blank" rel="noopener"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l8 19-8-4-8 4z"/></svg> Navigovat</a></div>`;
}
function openAdrSheet(onPick){
  closeSheet();
  const s = document.createElement("div"); s.className = "ch-sheet pq adr";
  let ul = null, items = [], ctl = null, tmr = null, geo = null, gctl = null, gtmr = null;
  s.innerHTML = `<div role="dialog" aria-label="Adresa do zprávy"><h3>${ADR_ICO} Adresa do zprávy</h3>
    <label class="adr-l" for="adrQ">Ulice nebo místní část</label>
    <div class="adr-q"><input type="text" id="adrQ" autocomplete="off" placeholder="např. Stařeckého"><div class="adr-sug" id="adrSug" hidden></div></div><p class="adr-hint" id="adrHint" hidden></p>
    <div class="adr-casti">${ADR_CASTI.map(c => `<button type="button" data-adrc="${esc(c)}">${esc(c)}</button>`).join("")}</div>
    <div class="adr-row"><div><label class="adr-l" for="adrN">Číslo popisné</label><input type="text" id="adrN" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="např. 2"></div>
      <div class="adr-pz"><span class="adr-l">Patro</span><b id="adrPz">—</b></div></div>
    <div class="adr-patra" id="adrPa">${ADR_PATRA.filter(Boolean).map(p => `<button type="button" data-adrp="${esc(p)}">${esc(p.replace(" patro", ""))}</button>`).join("")}</div>
    <p class="adr-pv" id="adrPv" hidden></p>
    <p class="pq-err" id="adrErr" hidden></p>
    <div class="pq-btns"><button type="button" class="pq-b sec" data-adr="x">Zrušit</button><button type="button" class="pq-b" data-adr="ok">Vložit do zprávy</button></div></div>`;
  let patro = "";
  const $s = sel => s.querySelector(sel), q = $s("#adrQ"), num = $s("#adrN"), sug = $s("#adrSug"), pv = $s("#adrPv"), err = $s("#adrErr");
  const sErr = m => { const h = $s("#adrHint"); h.textContent = m; h.hidden = !m; };
  const api = (v, signal) => fetch(`https://api.mapy.cz/v1/suggest?lang=cs&limit=15&locality=${encodeURIComponent("BOX(16.52,49.30,16.78,49.45)")}&query=${encodeURIComponent(v)}&apikey=${MAPY_KEY}`, {signal})
    .then(r => r.ok ? r.json() : r.text().then(t => Promise.reject(new Error(r.status + " " + t.slice(0, 80)))));
  const full = () => { const u = q.value.trim().replace(/,?\s*blansko\s*$/i, ""), n = num.value.trim(); return u ? `${u}${n ? " " + n : ""}, Blansko` : ""; };
  const showPv = () => {
    const t = full(), pt = patro; pv.hidden = !t;
    pv.innerHTML = t ? `${ADR_ICO}<span>${esc(t)}${pt ? " · " + esc(pt) : ""} <small>${geo ? "✓ ověřeno" : num.value.trim() ? "hledám…" : ""}</small></span>` : "";
  };
  const draw = () => { sug.hidden = !items.length; sug.innerHTML = items.map((it, i) => `<button type="button" data-adri="${i}"><b>${esc(it.name)}</b><small>${esc(it.location || "")}</small></button>`).join(""); };
  // našeptávání ulic a místních částí
  const look = () => {
    const v = q.value.trim().replace(/,?\s*blansko\s*$/i, ""); if (ctl) ctl.abort();
    if (v.length < 2 || (ul && ul === v)){ items = []; draw(); return; }
    ctl = new AbortController();
    api(v, ctl.signal).then(j => {
      items = (j.items || []).filter(it => /^regional\.(street|municipality_part)$/.test(it.type)).slice(0, 8).map(it => ({name:it.name, location:it.location}));
      sErr(items.length ? "" : "Ulici jsem nenašel – adresu jde vložit i tak, jak je napsaná."); draw();
    }).catch(e => { if (e && e.name === "AbortError") return; items = []; draw(); sErr("Našeptávač adres nefunguje (" + (e && e.message || "chyba sítě") + ")."); });
  };
  // ověření celé adresy (ulice + číslo) kvůli mapce
  const geoLook = () => {
    geo = null; if (gctl) gctl.abort(); const u = q.value.trim().replace(/,?\s*blansko\s*$/i, ""), n = num.value.trim(); showPv();
    if (!u || !n) return;
    gctl = new AbortController();
    api(`${u} ${n}`, gctl.signal).then(j => {
      const nn = n.toLowerCase(), it = (j.items || []).find(x => x.type === "regional.address" && x.name.toLowerCase().split(/[\s/]+/).includes(nn.split("/")[0]))
        || (j.items || []).find(x => x.type === "regional.address");
      geo = it && it.position ? {lat:it.position.lat, lon:it.position.lon} : null; showPv();
    }).catch(() => { geo = null; showPv(); });
  };
  q.addEventListener("input", () => { ul = null; geo = null; err.hidden = true; showPv(); clearTimeout(tmr); tmr = setTimeout(look, 250); clearTimeout(gtmr); gtmr = setTimeout(geoLook, 500); });
  num.addEventListener("input", () => { err.hidden = true; geo = null; showPv(); clearTimeout(gtmr); gtmr = setTimeout(geoLook, 400); });
  // po dopsání čísla (Hotovo na klávesnici nebo chvíle bez psaní) zavřít klávesnici a ukázat výběr patra
  let ntmr = null;
  const toPatro = () => { if (document.activeElement === num && num.value.trim()){ num.blur(); } $s("#adrPa").classList.add("hi"); $s("#adrPa").scrollIntoView({block:"nearest", behavior:"smooth"}); };
  num.addEventListener("input", () => { clearTimeout(ntmr); if (num.value.trim()) ntmr = setTimeout(toPatro, 1400); });
  num.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); clearTimeout(ntmr); toPatro(); } });
  num.addEventListener("blur", () => { clearTimeout(ntmr); if (num.value.trim()) $s("#adrPa").classList.add("hi"); });
  const pick = name => { ul = name; q.value = name; items = []; draw(); sErr(""); showPv(); num.focus(); geoLook(); };
  s.addEventListener("click", e => {
    if (e.target === s){ closeSheet(); return; }
    const c = e.target.closest("[data-adrc]"); if (c){ pick(c.dataset.adrc); return; }
    const it = e.target.closest("[data-adri]"); if (it){ pick(items[+it.dataset.adri].name); return; }
    const pp = e.target.closest("[data-adrp]");
    if (pp){ patro = patro === pp.dataset.adrp ? "" : pp.dataset.adrp; s.querySelectorAll("[data-adrp]").forEach(x => x.classList.toggle("on", x.dataset.adrp === patro)); $s("#adrPz").textContent = patro || "—"; $s("#adrPa").classList.remove("hi"); showPv(); return; }
    const b = e.target.closest("[data-adr]"); if (!b) return;
    if (b.dataset.adr === "x"){ closeSheet(); return; }
    const t = full(); if (!t){ err.textContent = "Napiš ulici nebo vyber místní část."; err.hidden = false; q.focus(); return; }
    if (!num.value.trim()){ err.textContent = "Doplň číslo popisné."; err.hidden = false; num.focus(); return; }
    const a = {adresa:t}, pt = patro; if (pt) a.patro = pt;
    if (geo){ a.lat = geo.lat; a.lon = geo.lon; }
    if (onPick){ closeSheet(); onPick(a); return; }
    a._t = S.tid; S.adr = a; closeSheet(); renderBar(); const ta = $("chText"); if (ta) ta.focus();
  });
  document.body.appendChild(s);
  q.focus(); // hned v klepnutí – jinak iPhone neotevře klávesnici
}

/* ================= chat hlídky v kartě služby =================
   Poslední 3 zprávy, rychlá odpověď a adresa; „Celý chat“ otevře vlákno. */
const HL_ON = () => !!O;
const HL_IC = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>';
const novTxt = n => `${n} ${n === 1 ? "nová" : n < 5 ? "nové" : "nových"}`;
CH.hlidkaInfo = function(datum, kind){
  if (!S || !LIVE || !HL_ON()) return null;
  const tid = `h_${datum}_${kind}`, t = S.threads[tid];
  if (!t || t.typ !== "hlidka" || hState(t) === "skryte") return null;
  return {tid, unread:isMuted(t) ? 0 : unreadOf(t), archiv:hState(t) === "archiv"};
};
function hlBody(m){
  if (m.smazano) return `<i class="hl-del">Zpráva byla smazána</i>`;
  let h = "";
  if (m.oznameni) h += `<span class="ozn-typ">🚨 ${esc(m.oznameni.druh || "Oznámení")}</span>${m.vyrizeno ? ` <span class="ozn-ok">✓ vyřízeno</span>` : ""}`;
  if (m.adresa) h += `<span class="hl-adr"><b>${esc(String(m.adresa.adresa || "").replace(/, Blansko$/, ""))}${m.adresa.patro ? " · " + esc(m.adresa.patro) : ""}</b><a href="${esc(adrNav(m.adresa))}" target="_blank" rel="noopener"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l8 19-8-4-8 4z"/></svg> Navigovat</a></span>`;
  if (m.anketa) return h + `📊 ${esc(m.anketa.otazka || "Anketa")}`;
  if (m.hra || m.lode || m.pexeso || m.sachy || m.sudoku) return h + "🎮 Hra";
  if (m.image) h += m.text ? "📷 " : "📷 Fotka";
  return h + (m.text ? linkify(m.text) : "");
}
CH.cardChat = function(el, tid){
  const t0 = S && S.threads[tid]; if (!t0 || !HL_ON()){ el.innerHTML = ""; return () => {}; }
  const ro = hState(t0) === "archiv", opened = Date.now();
  let msgs = [], adr = null, busy = false;
  el.classList.add("hl-card");
  el.innerHTML = `<div class="hl-h">${HL_IC}<span>Chat hlídky</span><em hidden></em><button type="button" data-hlall>Celý chat ›</button></div>
    <div class="hl-ms"><p class="hl-empty">Načítám…</p></div>
    ${ro ? `<p class="hl-ro">Archiv hlídky – jen ke čtení.</p>` : `<div class="hl-cmp"><div class="hl-bar"></div><div class="hl-in"><button type="button" class="hl-pin" data-hlpin aria-label="Vložit adresu">${ADR_ICO}</button><textarea rows="1" maxlength="2000" placeholder="Zpráva hlídce…"></textarea><button type="button" class="hl-send" data-hlsend aria-label="Odeslat"><svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 20.5 21 12 3 3.5l2.4 7.1L14 12l-8.6 1.4z"/></svg></button></div></div>`}`;
  const box = el.querySelector(".hl-ms"), em = el.querySelector(".hl-h em"), ta = el.querySelector("textarea"), bar = el.querySelector(".hl-bar");
  const draw = () => {
    const t = S.threads[tid] || t0, un = unreadOf(t);
    em.hidden = !un; em.textContent = un ? novTxt(un) : "";
    box.innerHTML = msgs.length ? msgs.map((m, i) => {
      const mine = String(m.od) === String(O.me), nw = !mine && i >= msgs.length - un;
      return `<div class="hl-m${mine ? " mine" : ""}${nw ? " new" : ""}">${mine ? "" : `<b>${esc(surname(m.jmeno || nameOf(m.od)))}</b>`}<div>${hlBody(m)}</div><small>${m.at ? hm(ms(m.at)) : "…"}</small></div>`;
    }).join("") : `<p class="hl-empty">Zatím žádné zprávy.</p>`;
  };
  let sug = null, aw = null;
  const drawBar = () => { if (bar) bar.innerHTML = !adr && sug ? adrSugHTML(sug) : adr ? `<div class="ch-bar adr">${ADR_ICO}<span><b>${esc(adr.adresa)}</b>${adr.patro ? ` · ${esc(adr.patro)}` : ""}</span><button type="button" data-hladrx aria-label="Odebrat adresu">✕</button></div>` : ""; };
  const unsub = tref(tid).collection("zpravy").orderBy("at").limitToLast(3).onSnapshot(snap => {
    msgs = snap.docs.map(d => ({id:d.id, ...d.data({serverTimestamps:"estimate"})})); draw();
  }, () => { box.innerHTML = `<p class="hl-empty">Chat se nepodařilo načíst.</p>`; });
  const send = async () => {
    if (!ta || busy) return;
    const text = ta.value.trim(); if (!text && !adr) return;
    busy = true; const data = {text}, a = adr; if (a) data.adresa = a;
    ta.value = ""; adr = null; sug = null; if (aw) aw.reset(); drawBar(); ta.style.height = ""; ta.blur(); if (el._hlOff) el._hlOff();
    try { await writeMsg(data, tid); }
    catch (e){ ta.value = text; adr = a; drawBar(); toast(e.code === "permission-denied" ? "Odeslání zamítnuto pravidly Firestore." : "Zprávu se nepodařilo odeslat."); }
    finally { busy = false; }
  };
  el.addEventListener("click", e => {
    e.stopPropagation();
    if (e.target.closest("[data-hlall]")){ CH.openThread(tid); return; }
    if (e.target.closest("[data-hlpin]")){ openAdrSheet(a => { adr = a; drawBar(); if (ta) ta.focus(); }); return; }
    if (e.target.closest("[data-hladrx]")){ adr = null; drawBar(); return; }
    if (e.target.closest("[data-sgok]") && sug){ adr = sug; sug = null; drawBar(); return; }
    if (e.target.closest("[data-sgx]")){ const a = sug; sug = null; if (aw) aw.dismiss(a); drawBar(); return; }
    if (e.target.closest("[data-hlsend]")) send();
  });
  if (ta) ta.addEventListener("input", () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 120) + "px"; });
  // při psaní v kartě: spodní tlačítka pryč a pole pro psaní přichycené těsně nad klávesnicí
  // (iPhone klávesnici jen překryje – pole se proto drží podle viditelné části obrazovky)
  if (ta){
    const cmp = el.querySelector(".hl-cmp"), ph = document.createElement("div");
    const place = () => {
      if (!cmp.classList.contains("float")) return;
      const vv = window.visualViewport, top = vv ? vv.offsetTop + vv.height : innerHeight;
      cmp.style.top = Math.max(8, top - cmp.offsetHeight - 6) + "px";
    };
    const on = () => {
      document.documentElement.classList.add("hl-typing");
      if (!cmp.classList.contains("float")){ ph.style.height = cmp.offsetHeight + "px"; cmp.before(ph); cmp.classList.add("float"); }
      place(); [100, 300, 600].forEach(t => setTimeout(place, t));
    };
    const off = () => { document.documentElement.classList.remove("hl-typing"); cmp.classList.remove("float"); cmp.style.top = ""; ph.remove(); };
    ta.addEventListener("focus", on);
    ta.addEventListener("input", () => setTimeout(place, 0));
    ta.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== ta) off(); }, 250));
    if (window.visualViewport){ visualViewport.addEventListener("resize", place); visualViewport.addEventListener("scroll", place); }
    el._hlOff = off;
  }
  if (ta && !ro) aw = adrWatch(ta, a => { const had = !!sug; sug = a && !adr ? a : null; if (had || sug) drawBar(); });
  el._hlDraw = draw;
  return () => {
    unsub(); if (el._hlOff) el._hlOff(); document.documentElement.classList.remove("hl-typing");
    // zprávy viděné v kartě = přečtené (když byla karta otevřená aspoň chvíli)
    const t = S && S.threads[tid];
    if (t && Date.now() - opened > 1500 && unreadOf(t)) tref(tid).set({videno:{[O.me]:t.pocet || 0}, lastSeen:{[O.me]:FV().serverTimestamp()}}, {merge:true}).catch(() => {});
  };
};

/* ================= ankety ve vlákně =================
   Zpráva s polem anketa{otazka, moznosti[], vice}; hlasy{č:[indexy]} – každý mění jen svůj hlas, autor může anketu ukončit (uzavreno). */
const POLL_ICO = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 20v-8M12 20V5M19 20v-5"/></svg>';
const hlasTxt = n => n === 1 ? "hlas" : n >= 2 && n <= 4 ? "hlasy" : "hlasů";
function openPollSheet(){
  closeSheet();
  const s = document.createElement("div"); s.className = "ch-sheet pq";
  let opts = ["", ""];
  const draw = () => {
    const ed = s.querySelector("#pqOpts"); if (!ed) return;
    ed.innerHTML = opts.map((o, i) => `<div class="pq-row"><input type="text" maxlength="80" data-pqi="${i}" value="${esc(o)}" placeholder="Možnost ${i + 1}">${opts.length > 2 ? `<button type="button" class="pq-del" data-pqdel="${i}" aria-label="Odebrat možnost ${i + 1}">✕</button>` : ""}</div>`).join("");
    s.querySelector("[data-pq='add']").hidden = opts.length >= 8;
  };
  s.innerHTML = `<div role="dialog" aria-label="Nová anketa"><h3>📊 Nová anketa</h3>
    <textarea id="pqQ" rows="2" maxlength="300" placeholder="Otázka – např. Kdo jde v pátek na školení?"></textarea>
    <div class="pq-foto"><label class="pq-fb"><input type="file" id="pqF" accept="image/*" hidden>📷 <span id="pqFl">Přidat fotku</span></label><div id="pqFp" class="pq-fp" hidden><img alt=""><button type="button" data-pq="fx" aria-label="Odebrat fotku">✕</button></div></div>
    <label class="pq-chk"><input type="checkbox" id="pqAkce"> 📅 Akce s datem a časem</label>
    <div id="pqAk" class="pq-ak" hidden>
      <label>Datum<input type="date" id="pqDat"></label>
      <label class="pq-chk"><input type="checkbox" id="pqCd"> Celý den</label>
      <div class="pq-tm" id="pqTm"><label>Od<input type="time" id="pqOd" value="08:00"></label><label>Do<input type="time" id="pqDo" value="12:00"></label></div>
      <label class="pq-chk"><input type="checkbox" id="pqMoz" checked> Nabídnout i odpověď „Možná“</label>
      <p class="pq-info">Odpovědi budou <b>Přijdu · Možná · Nepřijdu</b> (bez „Možná“ jen Přijdu · Nepřijdu). Kdo dá „Přijdu“, uvidí akci ve svém plánu a den předem dostane připomínku. Kdo dá „Možná“, dostane každý třetí den dotaz na potvrzení.</p>
    </div>
    <div id="pqPl"><div id="pqOpts"></div>
    <button type="button" class="pq-add" data-pq="add">+ Přidat možnost</button>
    <label class="pq-chk"><input type="checkbox" id="pqMulti"> Lze vybrat víc možností</label></div>
    <label class="pq-chk"><input type="checkbox" id="pqKon"> ⏱ Automaticky ukončit</label>
    <div class="pq-tm" id="pqKonBox" hidden><label>Den<input type="date" id="pqKd"></label><label>Čas<input type="time" id="pqKt" value="18:00"></label></div>
    <p class="pq-err" id="pqErr" hidden></p>
    <div class="pq-btns"><button type="button" class="pq-b sec" data-pq="x">Zrušit</button><button type="button" class="pq-b" data-pq="send">Odeslat anketu</button></div></div>`;
  let foto = null, fotoUrl = null;
  const fotoSet = f => {
    if (fotoUrl) URL.revokeObjectURL(fotoUrl); foto = f || null; fotoUrl = f ? URL.createObjectURL(f) : null;
    const pv = s.querySelector("#pqFp"); pv.hidden = !f; if (f) pv.querySelector("img").src = fotoUrl;
    s.querySelector("#pqFl").textContent = f ? "Změnit fotku" : "Přidat fotku";
  };
  // fotka do ankety se zmenší stejně jako fotky v chatu
  const fotoData = async () => foto ? {image:await compress(foto)} : {};
  s.addEventListener("input", e => { const i = e.target.dataset.pqi; if (i != null) opts[+i] = e.target.value; });
  s.addEventListener("change", e => {
    if (e.target.id === "pqAkce"){ const on = e.target.checked; s.querySelector("#pqAk").hidden = !on; s.querySelector("#pqPl").hidden = on;
      if (on && !s.querySelector("#pqDat").value){ const t = new Date(now() + 864e5); s.querySelector("#pqDat").value = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; } }
    if (e.target.id === "pqCd") s.querySelector("#pqTm").hidden = e.target.checked;
    if (e.target.id === "pqKon"){ s.querySelector("#pqKonBox").hidden = !e.target.checked;
      if (e.target.checked && !s.querySelector("#pqKd").value){ const ad = s.querySelector("#pqAkce").checked && s.querySelector("#pqDat").value, t = new Date(now() + 2 * 864e5);
        // u akce předvyplnit den před akcí, jinak pozítří
        let v = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
        if (ad){ const [y, mm, d] = ad.split("-").map(Number), p = new Date(y, mm - 1, d - 1); v = `${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, "0")}-${String(p.getDate()).padStart(2, "0")}`; }
        s.querySelector("#pqKd").value = v; } }
    if (e.target.id === "pqF"){ fotoSet(e.target.files && e.target.files[0]); e.target.value = ""; }
  });
  s.addEventListener("click", async e => {
    if (e.target === s){ closeSheet(); return; }
    const del = e.target.closest("[data-pqdel]"); if (del){ opts.splice(+del.dataset.pqdel, 1); draw(); return; }
    const b = e.target.closest("[data-pq]"); if (!b) return;
    const a = b.dataset.pq;
    if (a === "x"){ closeSheet(); return; }
    if (a === "fx"){ fotoSet(null); return; }
    if (a === "add"){ if (opts.length < 8){ opts.push(""); draw(); const ins = s.querySelectorAll("[data-pqi]"); ins[ins.length - 1].focus(); } return; }
    if (a === "send"){
      const q = s.querySelector("#pqQ").value.trim(), err = s.querySelector("#pqErr"), ak = s.querySelector("#pqAkce").checked;
      let konec = null;
      if (s.querySelector("#pqKon").checked){
        const kd = s.querySelector("#pqKd").value, kt = s.querySelector("#pqKt").value || "00:00";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(kd)){ err.textContent = "Vyber den, kdy se má anketa ukončit."; err.hidden = false; return; }
        const [y, mm, d] = kd.split("-").map(Number), [h, mi] = kt.split(":").map(Number); konec = new Date(y, mm - 1, d, h, mi).getTime();
        if (konec <= now()){ err.textContent = "Čas ukončení musí být v budoucnu."; err.hidden = false; return; }
      }
      const kx = konec ? {konec} : {};
      if (ak){
        const datum = s.querySelector("#pqDat").value, cd = s.querySelector("#pqCd").checked, od = s.querySelector("#pqOd").value, dd = s.querySelector("#pqDo").value;
        const bad = !q ? "Napiš název akce." : !/^\d{4}-\d{2}-\d{2}$/.test(datum) ? "Vyber datum akce." : !cd && (!od || !dd || dd <= od) ? "Čas „do“ musí být později než „od“." : "";
        if (bad){ err.textContent = bad; err.hidden = false; return; }
        const akce = {datum, celodenni:cd, od:cd ? null : od, do:cd ? null : dd};
        b.disabled = true;
        try { await writeMsg({text:`📅 ${q} – ${akceKdy(akce)}`, anketa:{otazka:q, moznosti:["Přijdu", "Možná", "Nepřijdu"], vice:false, akce, ...kx, ...(s.querySelector("#pqMoz").checked ? {} : {bezMozna:true})}, hlasy:{}, ...(await fotoData())}); closeSheet(); S.atBottom = true; stickBottom(); }
        catch (er){ b.disabled = false; err.textContent = "Akci se nepodařilo odeslat."; err.hidden = false; }
        return;
      }
      const mo = opts.map(x => x.trim()).filter(Boolean);
      if (!q || mo.length < 2){ err.textContent = !q ? "Napiš otázku." : "Zadej aspoň dvě možnosti."; err.hidden = false; return; }
      if (new Set(mo.map(x => x.toLowerCase())).size !== mo.length){ err.textContent = "Možnosti se nesmí opakovat."; err.hidden = false; return; }
      b.disabled = true;
      try { await writeMsg({text:"📊 " + q, anketa:{otazka:q, moznosti:mo, vice:s.querySelector("#pqMulti").checked, ...kx}, hlasy:{}, ...(await fotoData())}); closeSheet(); S.atBottom = true; stickBottom(); }
      catch (er){ b.disabled = false; err.textContent = "Anketu se nepodařilo odeslat."; err.hidden = false; }
    }
  });
  document.body.appendChild(s); draw();
  setTimeout(() => { const q = s.querySelector("#pqQ"); if (q) q.focus(); }, 60);
}
const akceKdy = a => { const [y, mm, d] = String(a.datum).split("-").map(Number), t = new Date(y, mm - 1, d); return `${DOW_S[t.getDay()]} ${d}. ${mm}. ${a.celodenni ? "celý den" : `${a.od}–${a.do}`}`; };
// anketa je ukončená ručně (uzavreno) nebo uplynul nastavený čas ukončení
const pollClosed = m => !!m.uzavreno || !!(m.anketa && m.anketa.konec && now() >= m.anketa.konec);
const konecTxt = t => { const d = new Date(t); return `${DOW_S[d.getDay()]} ${d.getDate()}. ${d.getMonth() + 1}. v ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
function pollHTML(m){
  const a = m.anketa || {}, mo = a.moznosti || [], H = m.hlasy || {}, me = String(O.me), closed = pollClosed(m);
  if (a.akce) return akceHTML(m);
  const of = c => (H[c] || []).map(Number);
  const voters = Object.keys(H).filter(c => of(c).length), mine = of(me);
  const rows = mo.map((o, i) => {
    const who = voters.filter(c => of(c).includes(i)), n = who.length, pct = voters.length ? Math.round(n / voters.length * 100) : 0, my = mine.includes(i);
    return `<button type="button" class="pq-o${my ? " my" : ""}" data-chvote="${esc(m.id)}:${i}"${closed ? " disabled" : ""} aria-pressed="${my}"><span class="pq-bar" style="width:${pct}%"></span><span class="pq-t"><i>${my ? "✓" : ""}</i><span class="ik-no">${esc(o)}</span></span><span class="pq-n">${n}</span>${n ? `<small class="pq-w">${esc(who.map(c => surname(nameOf(c))).join(", "))}</small>` : ""}</button>`;
  }).join("");
  return `<div class="ch-poll"><b class="pq-q">📊 <span class="ik-no">${esc(a.otazka || "")}</span></b><small class="pq-sub">${closed ? "Anketa je ukončená" : a.vice ? "Můžeš vybrat víc možností" : "Vyber jednu možnost"}${!closed && a.konec ? ` · končí ${esc(konecTxt(a.konec))}` : ""}</small>${rows}
    <small class="pq-sum">${voters.length} ${hlasTxt(voters.length)}${String(m.od) === me && !closed ? ` · <button type="button" class="pq-end" data-chpollend="${esc(m.id)}">Ukončit anketu</button>` : ""}</small></div>`;
}
function akceHTML(m){
  const a = m.anketa, ak = a.akce, H = m.hlasy || {}, me = String(O.me), closed = pollClosed(m);
  const of = c => (H[c] || []).map(Number), voters = Object.keys(H).filter(c => of(c).length), mine = of(me)[0];
  const [y, mm, d] = String(ak.datum).split("-").map(Number), past = new Date(y, mm - 1, d + 1).getTime() <= now();
  const ICO_A = ["✓", "?", "✕"], CLS = ["yes", "may", "no"];
  const kol = mine === 0 && typeof O.kolize === "function" ? O.kolize(ak) : null;
  const rows = (a.moznosti || []).map((o, i) => {
    if (i === 1 && a.bezMozna) return "";
    const who = voters.filter(c => of(c).includes(i)), my = mine === i;
    return `<button type="button" class="pq-o ak ${CLS[i]}${my ? " my" : ""}" data-chvote="${esc(m.id)}:${i}"${closed || past ? " disabled" : ""} aria-pressed="${my}"><span class="pq-t"><i>${ICO_A[i]}</i>${esc(o)}</span><span class="pq-n">${who.length}</span>${who.length ? `<small class="pq-w">${esc(who.map(c => surname(nameOf(c))).join(", "))}</small>` : ""}</button>`;
  }).join("");
  return `<div class="ch-poll"><b class="pq-q">📅 <span class="ik-no">${esc(a.otazka || "Akce")}</span></b><span class="pq-when">${esc(akceKdy(ak))}</span>
    <small class="pq-sub">${past ? "Akce už proběhla" : closed ? "Přihlašování je ukončené" : mine === 0 ? "Přijdeš – akce je ve tvém plánu" : mine === 1 ? "Možná – budeme se ptát, jestli přijdeš" : "Dej vědět, jestli přijdeš"}${!closed && !past && a.konec ? ` · přihlášky do ${esc(konecTxt(a.konec))}` : ""}</small>
    ${kol ? `<small class="pq-kol">⚠️ ${esc(kol)}</small>` : ""}${rows}
    <small class="pq-sum">${voters.length} ${voters.length === 1 ? "odpověď" : voters.length >= 2 && voters.length <= 4 ? "odpovědi" : "odpovědí"}${String(m.od) === me && !closed && !past ? ` · <button type="button" class="pq-end" data-chpollend="${esc(m.id)}">Ukončit přihlašování</button>` : ""}</small></div>`;
}
function pollVote(mid, i){
  const m = (S.msgs || []).find(x => x.id === mid); if (!m || !m.anketa || pollClosed(m)){ if (m && m.anketa) renderMsgs(false); return; }
  if (m.anketa.akce){ const [y, mm, d] = String(m.anketa.akce.datum).split("-").map(Number); if (new Date(y, mm - 1, d + 1).getTime() <= now()) return; }
  const me = String(O.me); let cur = ((m.hlasy || {})[me] || []).map(Number);
  if (m.anketa.vice) cur = cur.includes(i) ? cur.filter(x => x !== i) : cur.concat(i).sort((a, b) => a - b);
  else cur = cur.includes(i) ? [] : [i];
  const prev = m.hlasy; m.hlasy = {...(m.hlasy || {}), [me]:cur}; renderMsgs(false);
  tref().collection("zpravy").doc(mid).update({["hlasy." + me]: cur.length ? cur : FV().delete()})
    .catch(e => { m.hlasy = prev; renderMsgs(false); toast(e.code === "permission-denied" ? "Hlasovat zatím nejde – chybí úprava pravidel Firestore." : "Hlas se nepodařilo uložit."); });
}
function pollEnd(mid){
  if (!confirm("Ukončit anketu? Pak už nikdo nebude moct hlasovat.")) return;
  tref().collection("zpravy").doc(mid).update({uzavreno:true}).catch(e => toast(e.code === "permission-denied" ? "Ukončit zatím nejde – chybí úprava pravidel Firestore." : "Nepodařilo se uložit."));
}

/* ================= šachové úlohy (mat 1., 2. a 3. tahem) =================
   Úlohy jsou vybrané z partií a ověřené řešičem: tah útočníka je v hlavní variantě vždy jediný správný,
   obránce hraje nejdelší obranu. Poslední (matující) tah se uzná jakýkoli. Výsledky jen v telefonu („shUl“). */
const SH_UL = /*ULOHY*/{"1":[{"f":"8/8/p1p4p/4p3/4P1P1/5k2/2r2p2/5K2 b - - 0 43","t":["Vc1#"]},{"f":"r6r/4kpbp/2p5/1nq5/8/P7/1P3PPP/2R3K1 b - - 1 19","t":["D×c1#"]},{"f":"r5k1/2pK2p1/p7/2q5/3bp3/8/8/8 b - - 1 43","t":["Dd6#"]},{"f":"rq3k2/1pp1p3/4Bp2/7P/p5Q1/P7/KPPR1P2/R1r5 w - - 5 31","t":["Dg8#"]},{"f":"3r2k1/ppp2p1p/5p2/R2p4/1b1P4/8/1PPr1PPP/6KR b - - 0 19","t":["Vd1#"]},{"f":"r4rk1/ppp2ppp/3b4/4pbP1/8/P7/KPq2P1P/R1B4R b - - 1 23","t":["Se6#"]},{"f":"r4rk1/pppb1ppp/2nbp3/6P1/3PP3/1KPq1N2/PP5P/R1B4Q b - - 0 15","t":["Ja5#"]},{"f":"r3k2r/ppp2ppp/6n1/8/1b4b1/3PBP2/1PP1K1PP/1q3B1R b kq - 0 15","t":["De1#"]},{"f":"1k6/p1p5/8/r7/3pB3/1K6/7p/2q5 b - - 5 46","t":["Dc3#"]},{"f":"5rk1/ppp3pp/8/5bK1/8/3n4/7r/8 b - - 1 32","t":["h6#"]},{"f":"8/2p3k1/7p/5p2/2b1r1p1/2P3q1/6P1/7K b - - 1 35","t":["Ve1#"]},{"f":"1k1r4/ppp3p1/4p3/4n3/1b6/8/1r6/5K2 b - - 7 28","t":["Vd1#"]},{"f":"R7/1kP5/8/3N3p/1P2P2P/8/1b6/7K w - - 2 53","t":["c8=D#"]},{"f":"6kr/1pp4p/p7/2K5/7q/4r3/8/8 b - - 5 61","t":["Ve5#"]},{"f":"1k6/ppp2p2/8/7R/3PpK2/8/Br6/8 w - - 1 56","t":["Vh8#"]},{"f":"r3k2r/p1p2ppp/3b4/8/8/8/2q2PPP/4KB1R b kq - 6 22","t":["Sb4#"]},{"f":"2r3k1/1pp1pp1p/p3q1p1/3r1b2/P2b1P2/5K2/1P2P1PP/n3QBR1 b - - 1 20","t":["De3#"]},{"f":"8/kp6/1ppB1p2/1P2pB2/4P3/3P3P/2P2P2/2R1R1K1 w - - 2 42","t":["Va1#"]},{"f":"5r2/p2kpp2/b2b4/8/K2n4/7P/P1P2P2/q5R1 b - - 4 23","t":["D×a2#"]},{"f":"r6r/pbp2pkp/8/4p3/P6P/6P1/4PP1K/3q4 b - - 1 20","t":["Dh1#"]}],"2":[{"f":"8/8/p1p4p/4p3/4P1k1/6P1/2r2p2/5K2 b - - 1 42","t":["Kf3","g4","Vc1#"]},{"f":"r6r/1k6/p6p/2Q1PR2/8/7P/P7/2KN3R w - - 1 37","t":["Vf7+","Kb8","Dc7#"]},{"f":"6k1/r1p3p1/p7/3Kp3/3b4/8/4q3/8 b - - 11 39","t":["Kf7","Kc6","Db5#"]},{"f":"r4rk1/ppp2ppp/3b4/4pbP1/8/P2q4/1PQ2P1P/RKB4R b - - 0 22","t":["D×c2+","Ka2","Se6#"]},{"f":"k6r/pp5p/4nQp1/4p3/P7/8/1PP2PPP/4KR2 w - - 1 28","t":["D×h8+","Jd8","D×d8#"]},{"f":"r1b1k2r/ppp2ppp/6n1/8/1b6/3PB3/1PP1KPPP/1q3B1R b kq - 3 14","t":["Sg4+","f3","De1#"]},{"f":"5rk1/ppp3pp/8/5b1K/8/3n4/4r2P/8 b - - 3 31","t":["V×h2+","Kg5","h6#"]},{"f":"8/2p3k1/4r2p/5p2/2b1B1p1/2P3q1/6P1/6K1 b - - 3 34","t":["V×e4","Kh1","Ve1#"]},{"f":"2kr4/ppp3p1/4p3/4n3/1b6/1r6/6K1/8 b - - 3 26","t":["Vd2+","Kf1","Vb1#"]},{"f":"6kr/1pp4p/p7/3K4/7q/5r2/8/8 b - - 3 60","t":["Ve3","Kc5","Ve5#"]},{"f":"3rr1k1/p1p2pp1/7p/3p1p2/3P1P2/1P5P/Pq4P1/3n2K1 b - - 0 34","t":["Je3","b4","D×g2#"]},{"f":"7k/2p5/2Np1rPB/1R1Bp3/p5p1/8/1P3PPP/3R2K1 w - - 1 36","t":["Vb8+","Vf8","V×f8#"]},{"f":"6k1/7p/6b1/4q3/2p2r1P/2P3R1/6PK/8 b - - 3 45","t":["V×h4+","Kg1","De1#"]},{"f":"1rb1r3/pp3p1k/1q2pn2/8/1P1P2Q1/P3PN2/2P2PP1/2KR4 w - - 5 30","t":["Vh1+","Jh5","V×h5#"]},{"f":"3r2k1/7p/2b3p1/2p5/8/5PB1/1q5P/2R4K b - - 13 43","t":["S×f3+","Kg1","Dg2#"]},{"f":"8/4kp2/1p4p1/3Q3r/3P3p/7P/1PP1PPP1/RK3BR1 w - - 1 47","t":["Va7+","Ke8","Da8#"]},{"f":"r2qkb1r/1pp1pppp/2bp1n2/p7/2B1P3/1QN2N2/PPP2PPP/R1B1K2R w KQkq - 0 9","t":["S×f7+","Kd7","De6#"]},{"f":"1rb1k2r/p1p2p1p/2p2n1p/2b5/8/7P/PPP2qP1/R2K1R2 b k - 1 15","t":["D×f1+","Kd2","Je4#"]},{"f":"6k1/p4p2/Pp2b2p/1P5P/5p2/2r2P2/6PK/2q5 b - - 0 43","t":["Df1","g3","Vc2#"]},{"f":"r3k2r/ppp2ppp/5n2/3p4/3P4/2PbB2P/PP3P2/R3KN1q b Qkq - 1 17","t":["D×f1+","Kd2","Je4#"]},{"f":"1k6/1p6/1pp2p2/1P2pB2/1B2P3/3P3P/2P2P2/2R1R1K1 w - - 0 41","t":["Sd6+","Ka8","Va1#"]},{"f":"5r2/p2kpp2/b7/8/1K1n4/6bP/P1P2P2/q5R1 b - - 2 22","t":["Sd6+","Ka5","D×a2#"]},{"f":"r1b4r/pBp2pkp/8/4p3/P2q3P/6P1/3BPP2/4K2R b K - 0 17","t":["Da1+","Sc1","D×c1#"]},{"f":"6R1/8/4B2k/8/P3N3/6B1/1P4PP/1K6 w - - 11 65","t":["Sf5","Kh5","Vh8#"]},{"f":"r3k3/p1p5/2n4r/1p1np3/7q/P2P1P1P/1PP1B2P/1R1Q1K1R b q - 3 16","t":["Je3+","Kg1","Vg6#"]},{"f":"1k2r3/1p3pp1/8/5r2/1P1bpP1p/P6P/2p3K1/8 b - - 0 40","t":["c1=D","b5","Dg1#"]},{"f":"8/1kp5/p7/2Q5/1p1P1B2/8/PPP2P1P/2R3K1 w - - 1 32","t":["D×c7+","Ka8","Db8#"]},{"f":"2k1r3/1pp2pp1/p6p/8/P3nb2/8/1PP1r2P/6K1 b - - 1 29","t":["S×h2+","Kh1","Jg3#"]},{"f":"5k2/rpp1pp2/4b3/4p1p1/3qn1P1/1P6/P1P1KPBP/6R1 b - - 1 16","t":["Jc3+","Kf3","Df4#"]},{"f":"3r2k1/p1p3p1/4p2p/7P/2pP4/P3P3/2b1q1P1/6K1 b - - 0 35","t":["Se4","d5","D×g2#"]},{"f":"2kr3r/ppp1bpp1/7B/7p/5K2/P7/2n2P1P/q6R b - - 1 20","t":["Dd4+","Kf3","Dg4#"]},{"f":"r5k1/ppp2ppp/8/3p4/1P5q/P2br3/1B3PPP/R2K2R1 b - - 1 24","t":["D×f2","b5","Dc2#"]},{"f":"8/6Q1/kp5R/4p3/p3P3/P4P2/1PP3P1/2K5 w - - 0 38","t":["c4","Ka5","Da7#"]},{"f":"8/5pkp/4r1q1/p6p/8/8/7K/2R5 b - - 5 64","t":["Ve2+","Kh3","Dg4#"]},{"f":"r3Rk2/ppp2pb1/8/3p4/3p3q/3B1p2/PPP2PPr/R4K2 b - - 1 20","t":["V×e8","Sc4","Vh1#"]},{"f":"r2k2nr/pp3ppp/3bbq2/8/3nP2P/P7/2P2PP1/R4RK1 b - - 1 16","t":["Je2+","Kh1","D×h4#"]},{"f":"1r3r1k/1p1P1p1p/pp6/5q2/4p3/1n2P3/2p2P2/5RK1 b - - 0 40","t":["Vg8+","Kh2","Dh5#"]},{"f":"1r3r1k/2p3pp/1p6/4np2/8/PBP1P3/PB2K2P/3R3q b - - 1 25","t":["Dg2+","Ke1","Jf3#"]},{"f":"3r2kr/2B4p/5b2/1b3p2/8/P7/1PP4P/1RK5 b - - 1 38","t":["Sg5+","Sf4","S×f4#"]},{"f":"3k4/8/r5p1/P3ppp1/8/3b4/2r5/3K4 b - - 11 55","t":["V×a5","Ke1","Va1#"]},{"f":"1r3k2/ppp3p1/8/3p4/P3qP2/8/5K1b/8 b - - 0 28","t":["Ve8","a5","De2#"]},{"f":"r4rk1/ppp2ppp/1b6/8/4Npb1/3B4/2PR2PP/1qN1K2R b K - 4 19","t":["D×c1+","Vd1","D×d1#"]},{"f":"rr4k1/ppp2ppp/1bnpq3/4p2P/1P2P3/P2B2P1/2PPNn1K/R1BQR3 b - - 1 15","t":["Dh3+","Kg1","Dh1#"]},{"f":"5rk1/1pp2pp1/8/2rb3p/7P/b5P1/5P2/6K1 b - - 0 25","t":["Vc1+","Kh2","Vh1#"]},{"f":"r1b4r/pp1k1p1p/2n2bp1/8/P5P1/8/2q2P1P/4K3 b - - 1 18","t":["Dd3","f3","Sh4#"]}],"3":[{"f":"r5k1/2p3p1/pb6/4p3/1P5q/8/8/1K6 b - - 1 31","t":["Dh2","Kc1","Vf8","b5","Vf1#"]},{"f":"5rk1/ppp3pp/8/5P2/2n1b2K/8/1P5P/4r3 b - - 0 27","t":["Vg1","f6","V×f6","Kh5","Vh6#"]},{"f":"5rk1/p1p5/3Rb2p/1B3p2/2P3p1/4p1P1/P1P2PPK/q7 b - - 1 25","t":["e×f2","Vd1","D×d1","Sa6","Dg1#"]},{"f":"3rr1k1/p1p2pp1/7p/3p1p2/3P1P2/1P6/Pq3nPP/3R2K1 b - - 3 33","t":["J×d1","h3","Je3","b4","D×g2#"]},{"f":"7r/p6k/P1bp3p/4p3/7P/8/1P3r2/2K5 b - - 0 26","t":["Vg8","Kb1","Sd5","h5","Vg1#"]},{"f":"1rb1r2k/pp1n1p2/3qp3/6Q1/1P1Pp2N/4P3/P1P2PP1/2KR4 w - - 3 24","t":["Jf5","e×f5","Vh1+","Dh2","V×h2#"]},{"f":"r3kb2/1pp1ppp1/8/4r3/6n1/8/q1P2PPP/3Q1K1R b q - 1 18","t":["D×c2","D×c2","Va1+","Db1","V×b1#"]},{"f":"6r1/1p3Rp1/pk1p4/5p1p/7P/5p2/3r4/6K1 b - - 1 57","t":["Vc8","Ve7","Vc1+","Ve1","V×e1#"]},{"f":"6kr/1p2b1pp/4q3/8/4bB2/7P/5PPK/r7 b - - 1 26","t":["Vh1+","K×h1","D×h3+","Sh2","D×g2#"]},{"f":"5r2/Q1pk1p1p/2b3p1/2p5/5B2/5P2/4qRPP/6K1 w - - 0 32","t":["D×c7+","Ke8","V×e2+","Se4","V×e4#"]},{"f":"r3r3/1pp2pkp/p7/8/1PP5/4P2q/P3P3/RK6 b - c3 0 23","t":["V×e3","Kc2","V×e2+","Kd1","Df1#"]},{"f":"8/5R2/1k6/8/1pPP1NP1/8/PP3PK1/3R4 w - - 3 51","t":["Jd5+","Kc6","Vh1","Kd6","Vh6#"]},{"f":"r3k2r/ppp2ppp/5n2/3p4/3P4/2PbB2P/PP1N1Pq1/R3K2R b KQkq - 1 16","t":["D×h1+","Jf1","D×f1+","Kd2","Je4#"]},{"f":"r1b1k2r/pp3ppp/5n2/q7/P2nP3/b2K4/2P2PPP/5B1R b kq - 1 15","t":["Sb2","Ke3","Jg4+","Kf4","De5#"]},{"f":"8/1kp3pp/8/3p4/1P5K/7P/2r1r3/8 b - - 1 58","t":["Vg2","b5","g6","b6","Vc4#"]},{"f":"2b5/1ppk3p/2n5/4p3/1p4p1/3K4/r1PB2PP/q4B1R b - - 1 24","t":["Dd4+","Ke2","V×c2","Kd1","D×d2#"]},{"f":"r3kb1r/1pp1np1p/B7/6p1/3q4/8/P4PPP/4K2R b kq - 0 15","t":["V×a6","f3","V×a2","f4","Da1#"]},{"f":"3RB3/8/5N1k/8/7p/P5B1/1P4PP/1K6 w - - 0 54","t":["S×h4","Kg7","Vd7+","Kf8","Vf7#"]},{"f":"k7/2p5/p7/2Q5/1p1P1p2/4B3/PPP2P1P/2R3K1 w - - 2 31","t":["S×f4","Kb8","D×c7+","Ka8","Db8#"]},{"f":"2k1r3/1pp2pp1/p6p/8/P3nb2/8/1PP1Rr1P/7K b - - 3 28","t":["V×e2","Kg1","S×h2+","Kh1","Jg3#"]},{"f":"3r2k1/p1p3p1/4p2p/8/2pPb2P/P3P3/2R1q1P1/6K1 b - - 1 34","t":["D×c2","Kf1","Vb8","d5","Vb1#"]},{"f":"r3k2r/p1p2p1p/8/8/2nb1P2/3b3P/8/7K b kq - 0 28","t":["Vg8","h4","Sg1","f5","Se4#"]},{"f":"8/5pkp/4rq2/p6p/8/8/6K1/2R5 b - - 3 63","t":["Ve2+","Kh1","Df3+","Kg1","Dg2#"]},{"f":"r4k2/ppp2pb1/8/3p4/3p1p1q/3B4/PPP2PPr/R3RK2 b - - 5 19","t":["f3","Ve8+","V×e8","Sc4","Vh1#"]},{"f":"4k3/5p2/8/2N1P1QP/p7/P6P/8/6K1 w - - 1 69","t":["Df6","Kf8","Je6+","Ke8","Dd8#"]},{"f":"1r3r1k/2p3pp/1p6/4np2/3q4/PB6/P5K1/8 b - - 1 30","t":["Jg4","a4","Df2+","Kh3","Dh2#"]},{"f":"2rk4/p7/6p1/2P1ppp1/PP6/3b4/6r1/2K5 b - - 0 43","t":["Ke7","c6","Vh8","c7","Vh1#"]},{"f":"r4rk1/ppp2ppp/1b6/8/4Npb1/1N1B4/q1PR2PP/4K2R b K - 2 18","t":["Db1+","Jc1","D×c1+","Vd1","D×d1#"]},{"f":"6k1/1pp4p/4pKp1/5p2/1pq5/8/r1P5/8 b - - 7 57","t":["Dh4+","K×e6","Dd8","Ke5","Dd6#"]},{"f":"4rr2/p1pp1ppk/1pb5/8/P1P2n2/2K2n2/1P6/8 b - - 1 29","t":["Ve3+","Kc2","Se4+","Kc1","Ve1#"]},{"f":"r3k1r1/p1p2p1p/2p3p1/2b3p1/2P1P3/3P1B1P/q4PP1/1R4KR b q - 3 19","t":["D×f2+","Kh2","Sd6+","e5","S×e5#"]},{"f":"1k5r/p3b2p/7p/2p1p3/P1b1PpP1/8/7K/r7 b - - 1 41","t":["Va2+","Kg1","Vd8","a5","Vd1#"]},{"f":"2k3r1/2p2p2/p1p3pp/4p3/1P1r1n1P/4K3/P2N1P2/7R b - - 1 30","t":["Vd3+","Ke4","Ve8","b5","f5#"]},{"f":"5br1/rpp1kpp1/7p/4n3/5q2/7P/PP6/4K3 b - - 1 24","t":["V×a2","Ke2","V×b2+","Ke1","Dc1#"]},{"f":"5k2/8/p5P1/P3B3/1P2P3/8/2P5/4R1K1 w - - 1 49","t":["Sf6","Ke8","Vd1","Kf8","Vd8#"]},{"f":"8/1p2B2k/6b1/7p/r2P4/4p3/6P1/4K1R1 b - - 1 35","t":["Sd3","Sa3","V×a3","d5","Va1#"]},{"f":"k4B2/1p3p2/p7/6pp/1P6/P7/1P1R1PPP/3R2K1 w - g6 0 38","t":["Vd8+","Ka7","Sc5+","b6","V1d7#"]},{"f":"r2qk2r/ppp2pp1/8/4n2p/3Nn1b1/5N2/PPPbKPPP/R4B1R b kq - 3 11","t":["D×d4","Kd1","J×f2+","Ke2","De3#"]},{"f":"1k1r3r/2p2ppp/pp6/3P4/PbP1q1P1/8/4P3/K4BR1 b - - 1 29","t":["Sc3+","Ka2","Dc2+","Ka3","Db2#"]}]};
const ulDay = () => { const d = new Date(now()); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function ulLoad(){ try { return Object.assign({hotovo:{}, dny:{}}, JSON.parse(localStorage.getItem("shUl") || "{}")); } catch (e){ return {hotovo:{}, dny:{}}; } }
function ulSave(x){ try { localStorage.setItem("shUl", JSON.stringify(x)); } catch (e){} }
function ulDayId(){
  const d = new Date(now()), days = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
  const pool = [...(SH_UL[2] || []).map((_, i) => "2-" + i), ...(SH_UL[3] || []).map((_, i) => "3-" + i)];
  // promíchat pořadí pevně (stejné pro všechny), aby se střídaly mat 2 a mat 3
  const k = (days * 7919) % pool.length; return pool[k];
}
function ulGet(id){ const [n, i] = String(id).split("-").map(Number), u = (SH_UL[n] || [])[i]; return u ? {id, n, fen:u.f, tahy:u.t} : null; }
function ulNext(n, after){
  const L = SH_UL[n] || [], st = ulLoad(); if (!L.length) return null;
  const start = after != null ? +String(after).split("-")[1] + 1 : 0;
  for (let k = 0; k < L.length; k++){ const i = (start + k) % L.length; if (!st.hotovo[`${n}-${i}`]) return `${n}-${i}`; }
  return `${n}-${start % L.length}`;
}
function ulStreak(st){ let n = 0; const d = new Date(now()); for (;;){ const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; if (!st.dny[k]) break; n++; d.setDate(d.getDate() - 1); } return n; }
function ulOpen(id){
  const u = ulGet(id); if (!u){ toast("Úloha není k dispozici."); return; }
  const s = shParse(u.fen);
  S.sh = {uloha:u, fen:u.fen, posledni:null, ja:s.w ? "w" : "b", krok:0, chyby:0, faze:"hra", tahy:[], napoveda:false, reseni:false, lvl:2};
  S.shSel = null; S.shPend = null; S.shPromo = null; S.shBusy = false; S.ulMsg = ""; S.ulBad = null;
  hgMount("shOv", "Šachová úloha", shClick); shRender();
}
const ulStrip = x => String(x).replace(/[+#]/g, "");
function ulMove(m){
  const g = S.sh, u = g.uloha, s = shParse(g.fen), all = shLegal(s);
  const mm = all.find(x => x.f === m.f && x.t === m.t && (x.pr || "").toUpperCase() === (m.pr || "").toUpperCase()); if (!mm) return;
  const san = shSan(s, mm, all), last = g.krok === u.tahy.length - 1, n = shMake(s, mm);
  const ok = last ? shInCheck(n) && !shLegal(n).length : ulStrip(san) === ulStrip(u.tahy[g.krok]);
  if (!ok){ g.chyby++; S.ulMsg = `${san} – tohle k matu nevede. Zkus jiný tah.`; S.ulBad = [mm.f, mm.t]; shRender(); return; }
  S.ulBad = null; S.ulMsg = "";
  g.fen = shFen(n); g.posledni = [mm.f, mm.t]; g.tahy.push(san); g.krok++;
  if (last){ ulSolved(); return; }
  ulReply(g);
}
function ulReply(g, then){
  S.shBusy = true; shRender();
  setTimeout(() => {
    if (S.sh !== g) return;
    const s = shParse(g.fen), a = shLegal(s), d = a.find(x => ulStrip(shSan(s, x, a)) === ulStrip(g.uloha.tahy[g.krok]));
    if (d){ g.tahy.push(shSan(s, d, a)); g.fen = shFen(shMake(s, d)); g.posledni = [d.f, d.t]; g.krok++; }
    S.shBusy = false; shRender(); if (then) then();
  }, 650);
}
function ulSolved(){
  const g = S.sh; g.faze = "konec";
  if (!g.reseni){
    const st = ulLoad();
    if (!st.hotovo[g.uloha.id]) st.hotovo[g.uloha.id] = {at:Date.now(), chyby:g.chyby, napoveda:g.napoveda};
    if (g.uloha.id === ulDayId()) st.dny[ulDay()] = true;
    ulSave(st);
  }
  shRender();
}
function ulHint(){
  const g = S.sh; if (g.faze !== "hra" || S.shBusy) return;
  const s = shParse(g.fen), a = shLegal(s), m = a.find(x => ulStrip(shSan(s, x, a)) === ulStrip(g.uloha.tahy[g.krok]));
  if (!m) return;
  g.napoveda = true; S.shSel = m.f; S.shPend = null; S.ulMsg = "Nápověda: táhni figurou na zvýrazněném poli."; shRender();
}
function ulSolution(){
  const g = S.sh; if (g.faze !== "hra" || S.shBusy) return;
  g.reseni = true; S.shSel = null; S.shPend = null; S.ulMsg = ""; S.ulBad = null;
  const step = () => {
    if (S.sh !== g) return;
    if (g.krok >= g.uloha.tahy.length){ S.ulMsg = ""; ulSolved(); return; }
    ulReply(g, () => setTimeout(step, 250));
  };
  step();
}
function ulRender(v){
  const g = S.sh, u = g.uloha, col = g.ja, s = shParse(g.fen), can = shCanMove(g), end = g.faze === "konec";
  const side = col === "w" ? "bílý" : "černý", tah = Math.floor(g.krok / 2) + 1;
  const daily = u.id === ulDayId(), st = ulLoad();
  const title = `Mat ${u.n}. tahem`;
  let status;
  if (end) status = g.reseni ? "Řešení úlohy" : g.chyby || g.napoveda ? "Mat! Vyřešeno ✓" : "Mat! Vyřešeno napoprvé 🏆";
  else if (S.shBusy) status = "Soupeř odpovídá…";
  else status = `${side === "bílý" ? "Bílý" : "Černý"} táhne – ${tah}. tah z ${u.n}`;
  let msg = S.ulMsg || "";
  if (!msg && S.shPend) msg = `Táhnout ${S.shPend.san}? Potvrď tlačítkem, nebo klepni na pole znovu.`;
  else if (!msg && end) msg = `Řešení: ${u.tahy.map((t, i) => i % 2 ? t : `${Math.floor(i / 2) + 1}. ${t}`).join(" ")}`;
  else if (!msg && !g.krok) msg = `Hraješ za ${col === "w" ? "bílé" : "černé"} (dole). Najdi mat ${u.n === 1 ? "jedním tahem" : `nejpozději ${u.n}. tahem`} – soupeř se bude bránit.`;
  const bad = S.ulBad || [];
  const btns = end ? `<button type="button" class="pk-b sec" data-ulre>Znovu</button><button type="button" class="pk-b" data-ulnext>Další úloha</button>`
    : `<button type="button" class="pk-b sec" data-ulhint ${S.shBusy ? "disabled" : ""}>Nápověda</button><button type="button" class="pk-b sec" data-ulsol ${S.shBusy ? "disabled" : ""}>Řešení</button>${S.shPend && !O.desk ? `<button type="button" class="pk-b" data-shgo>Táhnout ${esc(S.shPend.san)}</button>` : ""}`;
  const done = Object.keys(st.hotovo).filter(k => k.startsWith(u.n + "-")).length;
  v.innerHTML = `<div class="pk-in">${hgTop(daily ? "Úloha dne" : "Šachová úloha", `${title}`)}
    <div class="pk-pl"><span class="pk-p${!end && can ? " on" : ""}"><span class="sh-k">${shPiece("K", col === "w")}</span> Ty – ${side}</span><span class="pk-p${!end && S.shBusy ? " on" : ""}"><span class="sh-k">${shPiece("K", col !== "w")}</span> Soupeř</span></div>
    <p class="pk-st${end && !g.reseni ? " win" : ""}">${esc(status)}</p>
    <div class="ul-bad">${shBoardHTML(g, can, col).replace(/data-shq="(\d+)"/g, (x, i) => bad.includes(+i) ? `${x} data-bad` : x)}</div>
    <p class="ld-msg${S.ulBad ? " bad" : ""}">${esc(msg)}</p>
    <div class="pk-btns">${btns}</div>
    <p class="pk-cap">${g.chyby ? `Chybné tahy: ${g.chyby} · ` : ""}Vyřešeno ${done} z ${(SH_UL[u.n] || []).length} úloh (mat ${u.n}. tahem)${ulStreak(st) ? ` · série úloh dne: ${ulStreak(st)} ${ulStreak(st) === 1 ? "den" : ulStreak(st) < 5 ? "dny" : "dní"}` : ""}</p>
    ${shMovesHTML(g.tahy)}${S.shPromo ? `<div class="sh-pro" role="dialog" aria-label="Proměna pěšce"><h3>Proměna pěšce – vyber figuru</h3><div>${[["Q", "Dáma"], ["R", "Věž"], ["B", "Střelec"], ["N", "Jezdec"]].map(([x, nz]) => `<button type="button" data-shpr="${x}">${shPiece(x, col === "w")}<small>${nz}</small></button>`).join("")}</div><button type="button" class="pk-b sec" data-shprx style="width:100%;margin-top:10px">Zrušit</button></div>` : ""}</div>`;
}
function ulHubHTML(){
  const st = ulLoad(), id = ulDayId(), u = id ? ulGet(id) : null; if (!u) return "";
  const today = !!st.hotovo[id], streak = ulStreak(st), total = Object.keys(st.hotovo).length;
  return `<div class="ch-sec">Šachové úlohy</div><div class="pk-box">
    <button type="button" class="pk-row" data-chul="${id}"><span>⭐ <b>Úloha dne</b> · mat ${u.n}. tahem</span>${today ? `<small>vyřešeno ✓</small>` : `<em>Vyřešit</em>`}</button>
    <div class="ul-lv">${[1, 2, 3].map(n => `<button type="button" data-chuln="${n}"><b>Mat ${n}. tahem</b><small>${Object.keys(st.hotovo).filter(k => k.startsWith(n + "-")).length} / ${(SH_UL[n] || []).length}</small></button>`).join("")}</div>
    <p class="ch-empty" style="margin:6px 0 0">Vyřešeno celkem ${total}${streak ? ` · série úloh dne ${streak} ${streak === 1 ? "den" : streak < 5 ? "dny" : "dní"} 🔥` : ""}</p></div>`;
}

/* ================= sudoku (převzaté z KoKrŠNeKu) =================
   Hra o samotě (Lehké/Střední/Těžké) a sudoku dne – stejné zadání pro všechny strážníky, časy v sudokuDen/{den}/casy/{číslo}.
   Chyby se ukážou až po vyplnění celé mřížky, každá chyba přidá k času 30 s. Rozehrané hry jen v telefonu (localStorage „sdSluzby“). */
const SD_LV = {l:{name:"Lehké", clues:40}, m:{name:"Střední", clues:32}, h:{name:"Těžké", clues:26}};
const SD_PEN = 30000, SD_KEY = "sdSluzby";
const sdRow = i => Math.floor(i / 9), sdCol = i => i % 9, sdBox = i => Math.floor(sdRow(i) / 3) * 3 + Math.floor(sdCol(i) / 3);
const SD_PEERS = Array.from({length:81}, (_, i) => { const s = []; for (let j = 0; j < 81; j++) if (j !== i && (sdRow(j) === sdRow(i) || sdCol(j) === sdCol(i) || sdBox(j) === sdBox(i))) s.push(j); return s; });
function sdRnd(a){ return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const sdHash = s => { let h = 2166136261; for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
function sdCount(grid, limit = 2){
  const g = grid.slice(), rows = new Array(9).fill(0), cols = new Array(9).fill(0), boxes = new Array(9).fill(0);
  for (let i = 0; i < 81; i++) if (g[i]){ const b = 1 << g[i]; rows[sdRow(i)] |= b; cols[sdCol(i)] |= b; boxes[sdBox(i)] |= b; }
  let count = 0;
  const rec = () => {
    let best = -1, bm = 0, bc = 10;
    for (let i = 0; i < 81; i++){ if (g[i]) continue; const m = ~(rows[sdRow(i)] | cols[sdCol(i)] | boxes[sdBox(i)]) & 0x3FE; let c = 0; for (let x = m; x; x &= x - 1) c++; if (c < bc){ best = i; bm = m; bc = c; if (c <= 1) break; } }
    if (best < 0){ count++; return count >= limit; }
    if (!bc) return false;
    const r = sdRow(best), c = sdCol(best), x = sdBox(best);
    for (let d = 1; d <= 9; d++){ const b = 1 << d; if (!(bm & b)) continue; g[best] = d; rows[r] |= b; cols[c] |= b; boxes[x] |= b; if (rec()) return true; g[best] = 0; rows[r] &= ~b; cols[c] &= ~b; boxes[x] &= ~b; }
    return false;
  };
  rec(); return count;
}
function sdFull(rnd){
  const g = new Array(81).fill(0);
  const fill = i => { if (i === 81) return true; const ds = [1, 2, 3, 4, 5, 6, 7, 8, 9]; for (let k = 8; k > 0; k--){ const j = Math.floor(rnd() * (k + 1)); [ds[k], ds[j]] = [ds[j], ds[k]]; }
    for (const d of ds){ if (SD_PEERS[i].some(p => g[p] === d)) continue; g[i] = d; if (fill(i + 1)) return true; } g[i] = 0; return false; };
  fill(0); return g;
}
function sdGen(level = "m", seed = null){
  const rnd = sdRnd(seed == null ? Math.floor(Math.random() * 2 ** 32) : seed), sol = sdFull(rnd), g = sol.slice();
  const order = Array.from({length:81}, (_, i) => i); for (let k = 80; k > 0; k--){ const j = Math.floor(rnd() * (k + 1)); [order[k], order[j]] = [order[j], order[k]]; }
  let clues = 81; const target = (SD_LV[level] || SD_LV.m).clues;
  for (const i of order){ if (clues <= target) break; const v = g[i]; g[i] = 0; if (sdCount(g) !== 1) g[i] = v; else clues--; }
  return {puzzle:g.join(""), solution:sol.join("")};
}
const sdToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const sdDaily = day => sdGen("m", sdHash("sluzby-mp-sudoku-" + day));
const sdFmt = ms => { const s = Math.max(0, Math.round((ms || 0) / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`; };
const sdChyb = n => n === 1 ? "1 chyba" : n >= 2 && n <= 4 ? `${n} chyby` : `${n} chyb`;
const sdLoad = () => { try { return JSON.parse(localStorage.getItem(SD_KEY) || "{}"); } catch (e){ return {}; } };
const sdSave = a => { try { localStorage.setItem(SD_KEY, JSON.stringify(a)); } catch (e){} };
function sdNewSolo(level){ const a = sdLoad(), p = sdGen(level); a.solo = {level, ...p, cells:p.puzzle, ms:0, done:false, hint:false, notes:null}; sdSave(a); }
function sdStat(level, total){ const a = sdLoad(), st = a.stats || {solved:0, best:{}}; st.solved = (st.solved || 0) + 1; if (level && (!st.best[level] || total < st.best[level])) st.best[level] = total; a.stats = st; sdSave(a); }
// časy dne od všech strážníků
function sdDaySub(){
  const day = sdToday(); if (S.sdDayK === day) return;
  if (S.sdDayU) S.sdDayU(); S.sdDayK = day; S.sdDayL = [];
  S.sdDayU = O.db.collection("sudokuDen").doc(day).collection("casy").onSnapshot(s => {
    S.sdDayL = s.docs.map(d => d.data()); if (S.sd && S.sd.mode === "den") sdRender(); else if (S.open && S.pkView && S.hubTab === "sd") renderList();
  }, () => {});
}
const SD_IC = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M9.2 3.5v17M14.8 3.5v17M3.5 9.2h17M3.5 14.8h17"/></svg>';
function sdHubHTML(){
  sdDaySub();
  const a = sdLoad(), day = sdToday(), d = a.daily && a.daily.date === day ? a.daily : null, solo = a.solo && !a.solo.done ? a.solo : null;
  const lv = S.sdLv || (a.solo && a.solo.level) || "m", st = a.stats || {solved:0, best:{}};
  const list = (S.sdDayL || []).slice().sort((x, y) => x.total - y.total);
  return `<div class="ch-sec">Sudoku dne</div><div class="pk-box">
      <button type="button" class="pk-row" data-chsd="den"><span>⭐ <b>Sudoku dne</b> · pro všechny stejné</span>${d && d.done ? `<small>vyřešeno · ${sdFmt(d.total)}</small>` : d ? `<em>Pokračovat</em>` : `<em>Hrát</em>`}</button>
      ${list.length ? `<div class="sd-lb">${list.map((t, k) => `<div class="${String(t.cislo) === String(O.me) ? "me" : ""}"><span>${k + 1}.</span><b>${esc(shortName(nameOf(t.cislo) || t.jmeno || ""))}</b><small>${t.wrong ? sdChyb(t.wrong) : "bez chyby"}</small><i>${sdFmt(t.total)}</i></div>`).join("")}</div>` : `<p class="ch-empty" style="margin:6px 0 0">Dnes ho zatím nikdo nevyřešil.</p>`}
    </div>
    <div class="ch-sec">Závod s kolegou</div><div class="pk-box">
      ${hgActive("sd").map(([id, z]) => `<button type="button" class="pk-row" data-chhg="sd:${esc(id)}"><span>🔢 vs <b>${esc(shortName(nameOf(hgOpp(z))))}</b> · ${SD_LV[z.level] ? SD_LV[z.level].name.toLowerCase() : ""}</span>${hgMyTurn(z) ? `<em>${((z.st || {})[hgMe()] || {}).cells ? "Pokračovat" : "Hrát"}</em>` : `<small>${esc(sdStatus(z))}</small>`}</button>`).join("")}
      <p class="ch-empty" style="margin:4px 0 6px">Oba dostanete stejné zadání, vyhrává nižší čas (chyba +30 s). Obtížnost podle výběru níže.</p>
      <div class="pk-btns"><button type="button" class="pk-b sec" data-chgpick="sd">Vyzvat kolegu · ${SD_LV[lv].name.toLowerCase()}</button></div>
    </div>
    <div class="ch-sec">Hra o samotě</div><div class="pk-box">
      ${solo ? `<button type="button" class="pk-row" data-chsd="sam"><span>${SD_IC} <b>Rozehraná hra</b> · ${SD_LV[solo.level].name.toLowerCase()}</span><small>${[...solo.cells].filter(c => c !== "0").length}/81 · ${sdFmt(solo.ms)}</small></button>` : ""}
      <div class="sd-lv">${Object.entries(SD_LV).map(([k, v]) => `<button type="button" data-chsdlv="${k}" aria-pressed="${lv === k}">${v.name}</button>`).join("")}</div>
      <div class="pk-btns"><button type="button" class="pk-b" data-chsdnew>Nová hra · ${SD_LV[lv].name.toLowerCase()}</button></div>
    </div>
    <div class="ch-sec">Statistiky – závody s kolegy</div>${hgHubStats("sd")}
    <div class="ch-sec">Statistiky – sám</div><div class="pk-stat"><div class="pk-sr"><span>Vyřešeno celkem</span><span><b>${st.solved || 0}</b></span></div>${Object.entries(SD_LV).map(([k, v]) => st.best && st.best[k] ? `<div class="pk-sr"><span>Nejlepší čas · ${v.name.toLowerCase()}</span><span><b>${sdFmt(st.best[k])}</b></span></div>` : "").join("")}${st.best && st.best.den ? `<div class="pk-sr"><span>Nejlepší sudoku dne</span><span><b>${sdFmt(st.best.den)}</b></span></div>` : ""}</div>`;
}
function sdOpen(mode, id){
  const a = sdLoad();
  let P, St, notes0 = null;
  if (mode === "zavod"){
    const g = hgGames("sd")[id]; if (!g){ toast("Závod se načítá nebo už není k dispozici."); return; }
    if (S.sd && S.sd.id === id && $("sdOv")) return;
    if (S.sd) sdClose();
    const m = (g.st || {})[hgMe()];
    P = {puzzle:g.puzzle, solution:g.solution, level:g.level};
    St = m ? {cells:m.cells, ms:m.ms || 0, done:!!m.done, wrong:m.wrong || 0, total:m.total || 0, hint:!!m.hint} : {cells:g.puzzle, ms:0, done:false, wrong:0, total:0, hint:false};
    try { notes0 = JSON.parse(localStorage.getItem("sdZ:" + id) || "null"); } catch (e){}
  } else if (mode === "den"){
    const day = sdToday(), pz = sdDaily(day), d = a.daily && a.daily.date === day ? a.daily : null;
    P = {...pz, level:"m", date:day};
    St = d ? {cells:d.cells, ms:d.ms || 0, done:!!d.done, wrong:d.wrong || 0, total:d.total || 0, hint:!!d.hint, notes:d.notes} : {cells:pz.puzzle, ms:0, done:false, wrong:0, total:0, hint:false};
    sdDaySub();
  } else {
    if (!a.solo) sdNewSolo(S.sdLv || "m");
    const s = sdLoad().solo;
    P = {puzzle:s.puzzle, solution:s.solution, level:s.level};
    St = {cells:s.cells, ms:s.ms || 0, done:!!s.done, wrong:s.wrong || 0, total:s.total || 0, hint:!!s.hint, notes:s.notes};
  }
  if (mode !== "zavod" && S.sd && S.sd.mode === "zavod") sdClose();
  const nn = notes0 || St.notes;
  S.sd = {mode, id:mode === "zavod" ? id : null, P, St, sel:-1, notesMode:false, notes:Array.isArray(nn) && nn.length === 81 ? nn : new Array(81).fill(0), undo:[], t0:null};
  hgMount("sdOv", "Sudoku", sdClick); sdStyle();
  sdStart(); sdRender(); hraBeat(true);
  if (!S.sdTick) S.sdTick = setInterval(() => { const c = $("sdClock"); if (c && S.sd) c.textContent = sdFmt(S.sd.St.done ? S.sd.St.total : sdEl()); }, 1000);
  if (!S.sdVis){ S.sdVis = () => { if (!S.sd) return; if (document.hidden){ sdStop(); sdPersist(); } else sdStart(); }; document.addEventListener("visibilitychange", S.sdVis); }
}
const sdEl = () => S.sd ? S.sd.St.ms + (S.sd.t0 ? Date.now() - S.sd.t0 : 0) : 0;
function sdStart(){ const g = S.sd; if (g && !g.St.done && !document.hidden && !g.t0) g.t0 = Date.now(); }
function sdStop(){ const g = S.sd; if (g && g.t0){ g.St.ms += Date.now() - g.t0; g.t0 = null; } }
function sdPersist(now){
  const g = S.sd; if (!g) return;
  if (g.mode === "zavod"){
    try { localStorage.setItem("sdZ:" + g.id, JSON.stringify(g.notes)); } catch (e){}
    const id = g.id, snap = {cells:g.St.cells, ms:sdEl(), done:g.St.done, wrong:g.St.wrong || 0, total:g.St.total || 0, hint:!!g.St.hint};
    clearTimeout(S.sdSaveT);
    const go = () => O.db.collection("sudokuZavod").doc(id).update({["st." + hgMe()]:snap, zmeneno:FV().serverTimestamp()}).catch(e => { console.warn("sudoku závod", e); toast("Stav závodu se nepodařilo uložit."); });
    if (now || g.St.done) return go();
    S.sdSaveT = setTimeout(go, 1500); return;
  }
  const a = sdLoad(), snap = {...g.St, ms:sdEl(), notes:g.notes};
  if (g.mode === "sam") a.solo = {...a.solo, ...snap}; else a.daily = {date:g.P.date, ...snap};
  sdSave(a);
}
function sdClose(){ sdStop(); if (S.sd && !(S.sd.mode === "zavod" && S.sd.St.done)) sdPersist(true); S.sd = null; hraBeat(true); const v = $("sdOv"); if (v) v.remove(); clearInterval(S.sdTick); S.sdTick = null; if (S.open && S.pkView) renderList(); }
function sdSet(i, v){ const g = S.sd; g.St.cells = g.St.cells.slice(0, i) + v + g.St.cells.slice(i + 1); if (v !== "0"){ g.notes[i] = 0; for (const p of SD_PEERS[i]) g.notes[p] &= ~(1 << +v); } }
const sdOver = () => { const g = S.sd; if (!g || g.mode !== "zavod") return false; const z = hgGames("sd")[g.id]; return !!z && z.faze === "konec" && !g.St.done; };
const sdEditable = i => { const g = S.sd; return i >= 0 && g.P.puzzle[i] === "0" && !g.St.done && !sdOver(); };
function sdAfter(){ if (!S.sd.St.cells.includes("0")) return sdFinish(); sdPersist(); sdRender(); }
function sdFinish(){
  const g = S.sd; sdStop();
  let wrong = 0; for (let i = 0; i < 81; i++) if (g.St.cells[i] !== g.P.solution[i]) wrong++;
  Object.assign(g.St, {done:true, wrong, total:g.St.ms + wrong * SD_PEN}); g.sel = -1;
  sdPersist();
  if (g.mode === "zavod"){ sdStat(null, g.St.total); sdRender(); sdRaceEnd(); return; }
  if (g.mode === "den"){
    O.db.collection("sudokuDen").doc(g.P.date).collection("casy").doc(String(O.me)).set({cislo:String(O.me), jmeno:meName(), ms:g.St.ms, wrong, total:g.St.total, at:FV().serverTimestamp()})
      .catch(() => toast("Výsledek se nepodařilo uložit."));
    sdStat(null, g.St.total); const a = sdLoad(); a.stats.best.den = Math.min(a.stats.best.den || Infinity, g.St.total); sdSave(a);
  } else sdStat(g.P.level, g.St.total);
  sdRender();
}
function sdClick(e){
  const c = x => e.target.closest(x), g = S.sd; if (!g) return;
  if (c("[data-hgx]")){ sdClose(); return; }
  if (g.mode === "zavod"){
    const z = hgGames("sd")[g.id];
    if (c("[data-hgchat]")){ sdClose(); if (z) CH.openThread(z.vlakno || dmId(O.me, hgOpp(z))); return; }
    if (c("[data-hgresign]")){ hgResign("sd", g.id); return; }
    if (c("[data-hgre]")){ if (z){ const p = hgOpp(z), id = g.id, lv = z.level; sdClose(); hgChallenge("sd", p, id, lv); } return; }
  }
  const cell = c("[data-sdi]"); if (cell){ if (!g.St.done && !sdOver()){ g.sel = +cell.dataset.sdi; sdRender(); } return; }
  const dg = c("[data-sdd]");
  if (dg){
    const d = +dg.dataset.sdd;
    if (!sdEditable(g.sel)){ if (g.sel < 0 && !sdOver()) toast("Nejdřív klepni na prázdné pole."); return; }
    g.undo.push({cells:g.St.cells, notes:g.notes.slice()}); if (g.undo.length > 200) g.undo.shift();
    if (g.notesMode){ if (g.St.cells[g.sel] !== "0") return; g.notes[g.sel] ^= 1 << d; sdPersist(); sdRender(); return; }
    sdSet(g.sel, g.St.cells[g.sel] === String(d) ? "0" : String(d)); sdAfter(); return;
  }
  const t = c("[data-sdt]");
  if (t){
    const k = t.dataset.sdt;
    if (k === "notes"){ g.notesMode = !g.notesMode; sdRender(); return; }
    if (k === "clear"){
      if (g.St.done) return;
      if (g.St.cells === g.P.puzzle && !g.notes.some(Boolean)){ toast("Není co mazat."); return; }
      if (!confirm("Opravdu vymazat všechny zadané číslice a poznámky? Čas běží dál.")) return;
      g.undo.push({cells:g.St.cells, notes:g.notes.slice()}); g.St.cells = g.P.puzzle; g.notes = new Array(81).fill(0); g.sel = -1; sdPersist(); sdRender(); return;
    }
    if (k === "undo"){ const u = g.undo.pop(); if (!u){ toast("Není co vracet."); return; } g.St.cells = u.cells; g.notes = u.notes; sdPersist(); sdRender(); return; }
    if (k === "erase"){ if (!sdEditable(g.sel)) return; if (g.St.cells[g.sel] === "0" && !g.notes[g.sel]) return; g.undo.push({cells:g.St.cells, notes:g.notes.slice()}); if (g.St.cells[g.sel] !== "0") sdSet(g.sel, "0"); else g.notes[g.sel] = 0; sdPersist(); sdRender(); return; }
    if (k === "hint"){
      if (g.St.hint){ toast("Nápovědu už jsi v téhle hře použil."); return; }
      let i = sdEditable(g.sel) && g.St.cells[g.sel] !== g.P.solution[g.sel] ? g.sel : -1;
      if (i < 0){ const free = []; for (let j = 0; j < 81; j++) if (g.St.cells[j] === "0") free.push(j); if (!free.length) return; i = free[Math.floor(Math.random() * free.length)]; }
      g.undo.push({cells:g.St.cells, notes:g.notes.slice()}); g.St.hint = true; g.sel = i; sdSet(i, g.P.solution[i]); sdAfter(); return;
    }
  }
  if (c("[data-sdagain]") && g.mode === "sam"){ sdNewSolo(g.P.level); sdOpen("sam"); }
}
function sdRender(){
  const v = $("sdOv"), g = S.sd; if (!v || !g) return;
  const {P, St} = g, cells = St.cells, sv = g.sel >= 0 && cells[g.sel] !== "0" ? cells[g.sel] : null;
  let b = "";
  for (let i = 0; i < 81; i++){
    const val = cells[i], given = P.puzzle[i] !== "0"; let cl = "";
    if (sdCol(i) === 2 || sdCol(i) === 5) cl += " r3";
    if (sdRow(i) === 2 || sdRow(i) === 5) cl += " b3";
    if (g.sel >= 0 && !St.done && (sdRow(i) === sdRow(g.sel) || sdCol(i) === sdCol(g.sel) || sdBox(i) === sdBox(g.sel))) cl += " hl";
    if (sv && val === sv && i !== g.sel) cl += " same";
    if (i === g.sel && !St.done) cl += " sel";
    if (!given && val !== "0") cl += " u";
    if (St.done && !given && val !== P.solution[i]) cl += " err";
    let inner = val !== "0" ? val : "";
    if (val === "0" && g.notes[i]) inner = `<span class="sdn">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => `<i>${g.notes[i] & (1 << d) ? d : ""}</i>`).join("")}</span>`;
    b += `<button type="button" class="${cl.trim()}" data-sdi="${i}">${inner}</button>`;
  }
  const cnt = new Array(10).fill(0); for (const ch of cells) cnt[+ch]++;
  const pad = St.done || sdOver() ? "" : `<div class="sd-pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => { const left = 9 - cnt[d]; return `<button type="button" data-sdd="${d}" class="${left <= 0 ? "dn" : ""}">${d}<small>${left <= 0 ? "✓" : left}</small></button>`; }).join("")}</div>
    <div class="sd-tools"><button type="button" data-sdt="undo"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>Zpět</button><button type="button" data-sdt="erase"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 5H9l-6 7 6 7h11a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1Z"/><path d="M12 9.5l5 5M17 9.5l-5 5"/></svg>Smazat</button><button type="button" data-sdt="clear"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/></svg>Vymazat vše</button><button type="button" data-sdt="notes" class="${g.notesMode ? "on" : ""}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg>Poznámky</button><button type="button" data-sdt="hint" class="${St.hint ? "used" : ""}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 18h5M10.5 21.5h3"/><path d="M8.6 14.6A6 6 0 1 1 15.4 14.6c-.6.5-.9 1.2-.9 1.9V18h-5v-1.5c0-.7-.3-1.4-.9-1.9Z"/></svg>Nápověda (${St.hint ? 0 : 1})</button></div>
    <p class="pk-cap">${g.mode === "zavod" ? "Oba máte stejné zadání. Chyby se ukážou až na konci, každá přidá 30 s." : "Chyby se ukážou až po vyplnění celé mřížky, každá přidá 30 s."}</p>`;
  const list = (S.sdDayL || []).slice().sort((x, y) => x.total - y.total);
  let end = "";
  if (St.done){
    const res = `<div class="sd-res"><span>Tvůj čas</span><b>${sdFmt(St.total)}</b><small>${sdFmt(St.ms)}${St.wrong ? ` · ${sdChyb(St.wrong)} (+${sdFmt(St.wrong * SD_PEN)})` : " · bez chyby 🎯"}</small></div>`;
    end = g.mode === "den"
      ? `<p class="pk-st win">Sudoku dne vyřešeno ✅</p>${res}${list.length ? `<div class="sd-lb">${list.map((t, k) => `<div class="${String(t.cislo) === String(O.me) ? "me" : ""}"><span>${k + 1}.</span><b>${esc(shortName(nameOf(t.cislo) || t.jmeno || ""))}</b><small>${t.wrong ? sdChyb(t.wrong) : "bez chyby"}</small><i>${sdFmt(t.total)}</i></div>`).join("")}</div>` : ""}`
      : `<p class="pk-st win">Vyřešeno! 🎉</p>${res}<div class="pk-btns"><button type="button" class="pk-b" data-sdagain>Nová hra · ${SD_LV[P.level].name.toLowerCase()}</button></div>`;
  }
  if (g.mode === "zavod") end = sdRaceHTML();
  const sub = g.mode === "zavod" ? `závod · ${SD_LV[P.level].name.toLowerCase()}` : g.mode === "den" ? `sudoku dne · ${+P.date.slice(8)}. ${+P.date.slice(5, 7)}.` : `sám · ${SD_LV[P.level].name.toLowerCase()}`;
  const info = g.mode === "den" && !St.done ? `<p class="pk-cap">${list.length ? `Dnes už vyřešili: ${list.map(t => esc(shortName(nameOf(t.cislo) || t.jmeno || ""))).join(", ")}` : "Dnes ho zatím nikdo nevyřešil."}</p>` : "";
  v.innerHTML = `<div class="pk-in">${hgTop("Sudoku", `<span id="sdClock" class="sd-clock">${sdFmt(St.done ? St.total : sdEl())}</span>`)}<p class="pk-cap" style="margin:0 0 6px">${sub}</p>${g.mode === "zavod" ? sdBarsHTML() : ""}
    <div class="sd-b">${b}</div>${pad}${info}${end}</div>`;
}
// ---- závod s kolegou (sudokuZavod/{id}: hraci, jmena, vlakno, level, puzzle, solution, st{č:{cells,ms,done,wrong,total,hint}}, faze hra|konec, vitez, vzdal)
const sdFilled = c => [...String(c || "")].filter(x => x !== "0").length;
function sdBarsHTML(){
  const g = S.sd, z = hgGames("sd")[g.id]; if (!z) return "";
  const me = hgMe(), op = hgOpp(z), fin = z.faze === "konec";
  const row = c => {
    const mine = c === me, st = mine ? {...((z.st || {})[c] || {}), cells:g.St.cells, done:g.St.done, total:g.St.total} : (z.st || {})[c] || {};
    const n = sdFilled(st.cells || z.puzzle), right = st.done ? (fin || mine ? sdFmt(st.total) : "hotovo ✓") : `${n}/81`;
    return `<div class="sd-rc${mine ? " me" : ""}"><span>${mine ? "Ty" : esc(shortName(nameOf(c)))}</span><div class="sd-bar"><i style="width:${Math.round(n / 81 * 100)}%"></i></div><small>${right}</small></div>`;
  };
  return `<div class="sd-race">${row(me)}${row(op)}</div>`;
}
function sdRaceHTML(){
  const g = S.sd, z = hgGames("sd")[g.id]; if (!z) return "";
  const me = hgMe(), op = hgOpp(z), os = (z.st || {})[op] || {}, St = g.St, fin = z.faze === "konec";
  const btns = `<div class="pk-btns"><button type="button" class="pk-b sec" data-hgchat>Do chatu</button>${fin ? `<button type="button" class="pk-b" data-hgre>Odveta</button>` : !St.done ? `<button type="button" class="pk-b sec" data-hgresign>Vzdát</button>` : ""}</div>`;
  if (!St.done && !fin) return btns;
  let head;
  if (!fin) head = `Hotovo! Čeká se, až ${esc(surname(nameOf(op)))} dořeší.`;
  else if (z.vzdal) head = String(z.vzdal) === me ? "Závod jsi vzdal." : `${esc(surname(nameOf(op)))} závod vzdal – vyhráváš! 🏆`;
  else head = z.vitez == null ? "Remíza 🤝" : String(z.vitez) === me ? "Vyhrál jsi! 🏆" : `Vyhrál ${esc(surname(nameOf(op)))}`;
  const res = (t, st) => st && st.done ? `<div class="sd-res"><span>${t}</span><b>${sdFmt(st.total)}</b><small>${sdFmt(st.ms)}${st.wrong ? ` · ${sdChyb(st.wrong)}` : " · bez chyby"}</small></div>` : "";
  return `<p class="pk-st${fin && String(z.vitez) === me ? " win" : ""}">${head}</p>${res("Tvůj čas", St.done ? St : null)}${fin ? res(esc(shortName(nameOf(op))), os) : ""}${btns}`;
}
// konec závodu zapíše ten, kdo uvidí oba výsledky
function sdRaceEnd(id){
  id = id || (S.sd && S.sd.id); const z = hgGames("sd")[id]; if (!z || z.faze !== "hra") return;
  const [a, b] = (z.hraci || []).map(String), me = hgMe();
  // vlastní výsledek z obrazovky (zápis do Firestore ještě nemusí být zpátky)
  const mine = S.sd && S.sd.id === id && S.sd.St.done ? S.sd.St : null;
  const pick = c => c === me && mine ? mine : (z.st || {})[c];
  const xa = pick(a), xb = pick(b);
  if (!xa || !xb || !xa.done || !xb.done) return;
  const vitez = xa.total === xb.total ? null : xa.total < xb.total ? a : b;
  O.db.collection("sudokuZavod").doc(id).update({faze:"konec", vitez, zmeneno:FV().serverTimestamp()}).catch(() => {});
}
function sdOnUpdate(){
  Object.entries(hgGames("sd")).forEach(([id, z]) => { if (z.faze === "hra" && ((z.st || {})[hgMe()] || {}).done) sdRaceEnd(id); });
  const g = S.sd; if (!g || g.mode !== "zavod") return;
  const z = hgGames("sd")[g.id]; if (!z) return;
  const m = (z.st || {})[hgMe()];
  if (m && m.done && !g.St.done){ Object.assign(g.St, {cells:m.cells, ms:m.ms, done:true, wrong:m.wrong || 0, total:m.total || 0}); sdStop(); }
  if (sdOver()) sdStop();
  sdRender();
}
function sdStatus(z){
  const me = hgMe(), op = hgOpp(z), so = (z.st || {})[op] || {}, sm = (z.st || {})[me] || {};
  if (z.faze === "konec") return z.vzdal ? (String(z.vzdal) === me ? "vzdal jsi" : "soupeř vzdal") : z.vitez == null ? "remíza" : String(z.vitez) === me ? "vyhrál jsi" : "prohra";
  if (sm.done) return so.done ? "vyhodnocuje se" : `čeká se na ${surname(nameOf(op))} (${sdFilled(so.cells || z.puzzle)}/81)`;
  return so.done ? `${surname(nameOf(op))} už dořešil` : `soupeř ${sdFilled(so.cells || z.puzzle)}/81`;
}
function sdCardHTML(id, m){
  const z = hgGames("sd")[id];
  if (!z) return `<div class="pk-card"><b>🔢 Sudoku – závod</b><small>Hra se načítá nebo už není k dispozici.</small></div>`;
  const hot = hgMyTurn(z), sm = (z.st || {})[hgMe()] || {};
  return `<div class="pk-card"><b>🔢 ${z.faze === "konec" ? "Sudoku – konec závodu" : `Sudoku – závod · ${SD_LV[z.level] ? SD_LV[z.level].name.toLowerCase() : ""}`}</b>
    <small>${esc(surname(nameOf(String(m.od))))} vs. ${esc(surname(nameOf((z.hraci || []).map(String).find(c => c !== String(m.od)) || "")))} · stejné zadání. <span class="${hot ? "hot" : ""}">${esc(sdStatus(z))}</span></small>
    <button type="button" class="pk-go" data-chhg="sd:${esc(id)}">${z.faze === "konec" ? "Zobrazit hru" : sm.done ? "Otevřít" : sm.cells ? "Pokračovat" : "Hrát"}</button></div>`;
}
function sdStyle(){
  if ($("sdCss")) return;
  const s = document.createElement("style"); s.id = "sdCss";
  s.textContent = `.sd-b{display:grid;grid-template-columns:repeat(9,1fr);aspect-ratio:1;max-width:420px;margin:0 auto;border:2.5px solid var(--ink,#1D2A4D);border-radius:10px;overflow:hidden;background:var(--sheet,#fff)}
.sd-b button{border-radius:0!important;box-shadow:none!important;margin:0!important;border:0;border-right:1px solid color-mix(in srgb,var(--ink,#1D2A4D) 22%,transparent);border-bottom:1px solid color-mix(in srgb,var(--ink,#1D2A4D) 22%,transparent);background:transparent;color:var(--ink,#1D2A4D);font:700 clamp(17px,5.2vw,24px)/1 var(--f-cond,sans-serif);padding:0;display:flex;align-items:center;justify-content:center;position:relative;min-width:0}
.sd-b button:nth-child(9n){border-right:0}.sd-b button:nth-last-child(-n+9){border-bottom:0}
.sd-b button.r3{border-right:2.5px solid var(--ink,#1D2A4D)}.sd-b button.b3{border-bottom:2.5px solid var(--ink,#1D2A4D)}
.sd-b button.hl{background:color-mix(in srgb,#3B82F6 10%,transparent)}.sd-b button.same{background:color-mix(in srgb,#3B82F6 22%,transparent)}
.sd-b button.sel{background:color-mix(in srgb,#F2D24A 55%,transparent)}.sd-b button.u{color:#2F6FD6}.sd-b button.err{color:#D04848;background:color-mix(in srgb,#D04848 14%,transparent)}
.sdn{display:grid;grid-template-columns:repeat(3,1fr);width:100%;height:100%;padding:1px}.sdn i{font:600 9px/1 var(--f-body,sans-serif);font-style:normal;display:flex;align-items:center;justify-content:center;opacity:.75}
.sd-pad{display:grid;grid-template-columns:repeat(9,1fr);gap:4px;max-width:420px;margin:10px auto 0}
.sd-pad button{border:0;border-radius:10px;background:color-mix(in srgb,var(--ink,#1D2A4D) 9%,transparent);color:var(--ink,#1D2A4D);font:800 22px/1 var(--f-cond,sans-serif);padding:8px 0 5px;display:flex;flex-direction:column;align-items:center;gap:2px}
.sd-pad button small{font:600 10px/1 var(--f-body,sans-serif);opacity:.6}.sd-pad button.dn{opacity:.35}
.sd-tools{display:grid;grid-template-columns:repeat(5,1fr);gap:4px;max-width:420px;margin:8px auto 0}
.sd-tools button{white-space:nowrap;letter-spacing:-.2px;border:0;border-radius:10px;background:transparent;color:var(--ink,#1D2A4D);font:600 11px/1.2 var(--f-body,sans-serif);display:flex;flex-direction:column;align-items:center;gap:6px;padding:8px 0;border-radius:14px;min-height:58px}
.sd-tools button svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}.sd-tools button.on{background:var(--ink,#1D2A4D);color:var(--paper,#fff)}.sd-tools button.used{color:var(--ink2,#5A6480);opacity:.6}
.sd-clock{font:800 18px/1 var(--f-cond,sans-serif);font-variant-numeric:tabular-nums}
.sd-res{display:flex;align-items:baseline;gap:10px;justify-content:center;margin:6px 0}.sd-res b{font:800 30px/1 var(--f-cond,sans-serif)}.sd-res small{opacity:.7}
.sd-lb{margin:8px 0 0;display:grid;gap:4px}.sd-lb div{display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:10px;background:color-mix(in srgb,var(--ink,#1D2A4D) 6%,transparent)}
.sd-lb div.me{background:color-mix(in srgb,#F2D24A 30%,transparent)}.sd-lb span{width:22px;opacity:.6;font-weight:700}.sd-lb b{flex:1;font-weight:600}.sd-lb small{opacity:.6}.sd-lb i{font-style:normal;font-weight:800;font-variant-numeric:tabular-nums}
.sd-lv{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:8px 0}.sd-lv button{border:1.5px solid var(--line,#DDE1E7);background:transparent;border-radius:10px;padding:8px;font-weight:700;color:var(--ink,#1D2A4D)}
.sd-lv button[aria-pressed="true"]{background:var(--ink,#1D2A4D);color:var(--paper,#fff);border-color:var(--ink,#1D2A4D)}
.sd-race{display:grid;gap:5px;max-width:420px;margin:0 auto 8px}.sd-rc{display:flex;align-items:center;gap:8px;font:600 13px/1.1 var(--f-body,sans-serif)}.sd-rc>span{width:84px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sd-bar{flex:1;height:8px;border-radius:4px;background:color-mix(in srgb,var(--ink,#1D2A4D) 12%,transparent);overflow:hidden}.sd-bar i{display:block;height:100%;background:#E2664F;border-radius:4px}.sd-rc.me .sd-bar i{background:#2F6FD6}.sd-rc small{width:54px;text-align:right;font-variant-numeric:tabular-nums}
.hub-tabs.n5{grid-template-columns:repeat(5,1fr)}.hub-tabs.n5 button{padding:7px 1px;font-size:11.5px;display:flex;flex-direction:column;align-items:center;gap:2px;line-height:1.1}
.hub-tabs.n5 button span{font-size:18px;line-height:1;font-family:"DejaVu Sans","Segoe UI Symbol",sans-serif;display:flex;align-items:center;justify-content:center;height:20px}`;
  document.head.appendChild(s);
}

window.SluzbyChat = CH;
})();
