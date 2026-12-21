'use strict';
// Overzicht BTC-module. Leest alleen /api/btc/status. Tijdgevoelige status veroudert ook zonder nieuwe serverreactie.
const $ = id => document.getElementById(id);
const eur = v => v == null || !isFinite(v) ? 'onbekend' : '€ ' + v.toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pc = v => v == null || !isFinite(v) ? 'onbekend' : (v >= 0 ? '+' : '') + v.toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
const cls = v => v == null ? '' : v > 0 ? 'pos' : v < 0 ? 'neg' : '';
const tf = new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const df = new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', weekday: 'short', day: '2-digit', month: '2-digit' });
const dkey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' });
const ago = ms => ms < 90e3 ? Math.round(ms / 1e3) + ' s' : ms < 5400e3 ? Math.round(ms / 60e3) + ' min' : Math.round(ms / 3600e3) + ' u';
const strat = id => ({ none: 'geen', trend: 'Trendvolger', donchian: 'Donchian-uitbraak', meanrev: 'Mean reversion', squeeze: 'Volatiliteitsuitbraak' }[id] ?? id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let S = null, fetchError = null, fetchedAt = 0;

// Laatste bevestigde meting (gesloten candle van de laatste foutloze run) en vertraging t.o.v. nu.
// Staat los van de ticker: een verse koers zegt niets over de actualiteit van de training.
function measured() {
  const el = $('measured'); if (!el) return;
  const t = S ? (S.lastConfirmedClose ?? (S.ok ? S.lastCandleClose : null)) : null;
  if (!Number.isFinite(t)) { el.textContent = 'Training · geen bevestigde meting'; el.className = 'measured bad'; return; }
  const lag = Date.now() - t, limit = (window.EDIUM_STATUS_URL ? 1200000 : 180000) + 900000;
  el.textContent = 'Training t/m ' + tf.format(t) + ' NL · vertraging ' + ago(Math.max(0, lag));
  el.className = 'measured ' + (lag < 0 || lag > limit || fetchError ? 'warn' : 'ok');
}

function chips() {
  const now = Date.now(), c = [];
  measured();
  if (!S) { $('alert').hidden=false; $('alert').textContent='Trainingsresultaten niet beschikbaar.'; $('chips').innerHTML = `<span class="chip bad">Status onbekend${fetchError ? ': ' + esc(fetchError) : ''}</span>`; return; }
  const runAge = now - S.lastRun, dataAge = S.lastCandleClose ? now - S.lastCandleClose : null;
  const stale=!!fetchError||!S.ok||S.dataStale||S.tradingDisabled||!Number.isFinite(runAge)||runAge<0||runAge>(window.EDIUM_STATUS_URL?1200000:180000)||dataAge==null||dataAge<0||dataAge>=1800000;
  const b=S.snapshot?.books?.official;
  const blocked=stale?"Training niet actueel":S.snapshot?.halted?"Gestopt":b?.weekLocked?"Weeklimiet":b?.dayLocked?"Daglimiet":b?.pauseUntil>now?"Verliespauze":S.snapshot?.champion==="none"?"Geen strategie":null;
  c.push(stale?["bad","Laatste meting controleren"]:["ok","Training actief"]);
  const late=runAge>(window.EDIUM_STATUS_URL?1200000:180000);
  c.push([stale?"warn":"ok",(late&&window.EDIUM_STATUS_URL?"GitHub-planning vertraagd · ":late?"Verwerkingscyclus vertraagd · ":"")+"Cyclus "+ago(runAge)+" geleden"]);
  // MARKTEN-03: uitstel en onvolledige historie expliciet tonen (niet als gezond presenteren).
  if(S.deferred)c.push(["warn","Verwerking uitgesteld: "+(S.errors?.[0]??"onbekend")]);
  if(S.history?.holes>0)c.push(["warn","Historie onvolledig ("+S.history.holes+")"]);
  if(S.history?.waiting?.length)c.push(["ok","Wacht op publicatie "+S.history.waiting.length+" candle(s)"]);
  if(S.catchupLimit)c.push(["bad","Inhaalgrens overschreden"]);
  c.push([stale?"warn":"ok",dataAge==null?"Candle onbekend":"15m-candle · "+ago(dataAge)+" oud"]);
  c.push(blocked?["warn",blocked]:["ok","Simulatie gereed"]);
  c.push(stale?["warn","Positiestatus onbevestigd"]:b?.position?["ok","Paperpositie open"]:["ok","Geen open positie"]);
  if(S.snapshot?.gaps)c.push(["warn",S.snapshot.gaps+" ontbrekende candles"]);
  $('asof').textContent=S.lastCandleClose?"Cijfers t/m "+tf.format(S.lastCandleClose)+" NL":"Geen candle";
  $('chips').innerHTML = c.map(([k, t]) => `<span class="chip ${k}">${esc(t)}</span>`).join('');
  const urgent = c.find(([k]) => k === 'bad');
  $('alert').hidden = !urgent; if (urgent) $('alert').textContent = urgent[1] + '. Cijfers hieronder kunnen achterlopen.';
}

function chart() {
  const svg = $('chart'), o = S.curve?.official ?? [], b = S.curve?.benchmark ?? [];
  if (o.length < 2) { svg.innerHTML = '<text x="300" y="95" text-anchor="middle">Nog te weinig gegevens deze week</text>'; return; }
  const all = [...o, ...b], t0 = S.snapshot.books.official.weekStart, t1 = t0 + 7 * 864e5;
  const lo = Math.min(...all.map(p => p[1])), hi = Math.max(...all.map(p => p[1])), pad = (hi - lo) * 0.1 || 5;
  const X = t => 40 + (t - t0) / (t1 - t0) * 550, Y = v => 165 - (v - lo + pad) / (hi - lo + 2 * pad) * 150;
  const line = (pts, color, dash) => `<polyline fill="none" stroke="${color}" stroke-width="1.6" ${dash ? 'stroke-dasharray="4 3"' : ''} points="${pts.map(p => X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join(' ')}"/>`;
  const base = S.curve.startEq;
  svg.innerHTML = `<line x1="40" x2="590" y1="${Y(base)}" y2="${Y(base)}" stroke="currentColor" opacity=".25"/>` +
    `<text x="4" y="${Y(base) + 4}">€${base}</text>` + (Math.abs(hi - base) > 3 ? `<text x="4" y="${Y(hi) + 4}">€${Math.round(hi)}</text>` : '') + (Math.abs(lo - base) > 3 ? `<text x="4" y="${Y(lo) + 4}">€${Math.round(lo)}</text>` : '') +
    line(b, 'var(--muted)', true) + line(o, 'var(--accent)') +
    `<text x="590" y="12" text-anchor="end">— bot   - - kopen-en-houden</text>`;
}

function render() {
  chips();
  if (!S?.snapshot) return;
  const off = S.snapshot.books.official, w = S.week, now = Date.now();
  $('mode').textContent = (S.snapshot.mode || 'paper').toUpperCase();
  $('equity').textContent = eur(off.equity);
  $('pnl').innerHTML = `<span class="${cls(off.pnl)}">${eur(off.pnl)} (${pc(off.pct * 100)})</span> ${off.partial?"sinds start":"sinds maandag"}`;
  $('weekLabel').textContent = `Start ${eur(off.startEq)} op ${df.format(off.weekStart)}${off.partial ? ' (deelweek: module startte midweeks)' : ''}`;
  $('realized').innerHTML = `<span class="${cls(off.realized)}">${eur(off.realized)}</span>`;
  $('unrealized').innerHTML = `<span class="${cls(off.unrealized)}">${eur(off.unrealized)}</span>`;
  $('fees').textContent = w?.portfolio ? `${eur(w.portfolio.fees_eur)} + ${eur(w.portfolio.slippage_eur)}` : 'onbekend';
  const bh = S.snapshot.books.benchmark;
  $('botPct').innerHTML = `<span class="${cls(off.pct)}">${pc(off.pct * 100)}</span>`;
  $('bhPct').innerHTML = `<span class="${cls(bh?.pct)}">${pc(bh ? bh.pct * 100 : null)}</span>`;
  $('diff').innerHTML = bh ? `<span class="${cls(off.pnl - bh.pnl)}">${eur(off.pnl - bh.pnl)}</span>` : 'onbekend';
  const d = off.lastDecision;
  $('decision').textContent = d ? `${d.action}: ${d.reason}` : 'Nog geen beslissing';
  $('decisionMeta').textContent = d ? `${tf.format(d.t)} · strategie ${strat(S.snapshot.champion)}` + (d.measured && Object.keys(d.measured).length ? ' · ' + Object.entries(d.measured).slice(0, 3).map(([k, v]) => `${k} ${typeof v === 'number' ? v.toFixed(v > 100 ? 0 : 2) : v}`).join(', ') : '') : '';
  const p = off.position;
  $('position').innerHTML = p ? `<div class="pair"><span>${(p.d ?? 1) < 0 ? 'Short' : 'Long'} BTC${p.leverage > 1.01 ? ' (' + p.leverage.toFixed(1) + 'x)' : ''}</span><b>${p.qty.toFixed(p.qty >= 0.01 && S.snapshot.market === 'futures' ? 2 : 6)} BTC</b></div>
    <div class="pair"><span>Instap</span><b>${eur(p.entry)}</b></div><div class="pair"><span>Stop-loss</span><b>${eur(p.stop)}</b></div>
    <div class="pair"><span>Take-profit</span><b>${eur(p.target)}</b></div><div class="pair"><span>Risico bij SL</span><b>${eur(p.riskEur)}</b></div>
    <div class="muted">Sinds ${tf.format(p.entryT)} · ${esc(p.reason)}</div>`
    : off.pending ? `<div>Paperorder · ${off.pending.side==='short'?'short':'long'} ${off.pending.qty.toFixed(6)} BTC tot ${eur(off.pending.price)}, SL ${eur(off.pending.stop)}, TP ${eur(off.pending.target)}</div>`
    : '<div class="muted">Geen open positie of order. Risico nu: € 0,00.</div>';
  // Per dag uit de uurcurve
  const days = new Map(); let prev = off.startEq;
  for (const [t, v] of S.curve?.official ?? []) days.set(dkey.format(t - 1), v);
  const rows = [...days.entries()].map(([k, v]) => { const r = `<tr><td>${df.format(Date.parse(k + 'T12:00:00Z'))}</td><td class="r ${cls(v - prev)}">${eur(v - prev)}</td><td class="r">${pc((v / prev - 1) * 100)}</td></tr>`; prev = v; return r; });
  $('days').tBodies[0].innerHTML = rows.join('') || '<tr><td colspan="3" class="empty">Nog geen volledige dag</td></tr>';
  $('shadow').tBodies[0].innerHTML = (w?.shadow ?? []).map(s => `<tr><td>${esc(s.naam)}${s.id === S.snapshot.champion ? ' (actief)' : ''}</td><td class="r ${cls(s.pnl_eur)}">${eur(s.pnl_eur)}</td><td class="r">${s.trades ?? '–'}${S.snapshot.books[s.id]?.position ? ' + 1 open' : ''}</td><td class="r">${s.profit_factor ?? 'n.b.'}</td></tr>`).join('');
  $('weeks').tBodies[0].innerHTML = (S.archive ?? []).slice().reverse().map(x => `<tr><td>${esc(x.week)}${x.partial ? ' (deel)' : ''}</td><td>${esc(strat(x.strategy))}</td><td class="r ${cls(x.pnl)}">${eur(x.pnl)}</td><td class="r">${pc(x.pct * 100)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Nog geen afgesloten week</td></tr>';
  $('trades').tBodies[0].innerHTML = (w?.trade_list ?? []).slice().reverse().map(t => `<tr><td>${t.richting === 'short' ? 'Short ' : ''}${esc(t.instap)}</td><td class="r">${eur(t.instap_prijs)}</td><td class="r">${eur(t.sl)}</td><td class="r">${eur(t.tp)}</td><td>${esc(t.uitstap)}</td><td class="r">${eur(t.uitstap_prijs)}</td><td>${esc(t.reden)}</td><td class="r ${cls(t.netto_eur)}">${eur(t.netto_eur)}</td><td class="r">${t.r ?? ''}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">Nog geen gesloten trades deze week</td></tr>';
  $('notes').innerHTML = (S.snapshot.notes ?? []).slice(0, 15).map(n => `<li>${tf.format(n.t)} – ${esc(n.text)}</li>`).join('');
  chart();
}

let checking = false, lastApiCheck = -Infinity;
async function load() {
  if (checking) return;
  checking = true;
  try {
    const url = window.EDIUM_STATUS_URL;
    const valid = x => x?.product === 'BTC-EUR' && x.snapshot?.mode === 'paper' &&
      x.snapshot.books?.official && Number.isFinite(x.lastRun) && x.lastRun <= Date.now() + 30000;
    async function read(path, headers) {
      try {
        const r = await fetch(path, {headers, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(9000)});
        if (r.ok) { const data = await r.json(); if (valid(data)) return data; }
      } catch {}
      return null;
    }
    let next = await read(url ? url + '?t=' + Date.now() : '/api/btc/status');
    // Pages can lag behind the data branch. Limit unauthenticated API requests.
    const repo = url && /^https:\/\/raw\.githubusercontent\.com\/([\w.-]+\/[\w.-]+)\/data\/data\/btc\/status\.json$/.exec(url);
    if (repo && (!next || Date.now()-next.lastRun > 1200000 || next.lastRun < S?.lastRun)
        && Date.now()-lastApiCheck >= 300000) {
      lastApiCheck = Date.now();
      const head = await read('https://api.github.com/repos/'+repo[1]+'/contents/data/btc/status.json?ref=data',
        {Accept:'application/vnd.github.raw+json'});
      if (head && (!next || head.lastRun > next.lastRun)) next = head;
    }
    if (!next) throw Error('Geen bevestigde BTC-status');
    if (!S || next.lastRun >= S.lastRun) { S = next; fetchedAt = Date.now(); fetchError = null; }
  } catch (e) { fetchError = e.message; }
  finally { checking = false; }
  render();
}
load(); setInterval(load, 30e3); setInterval(chips, 5e3);
