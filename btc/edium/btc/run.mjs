import { requireOwner } from './ownership.mjs';
// Runner van de BTC-module (paper). Eén cyclus: candles ophalen bij Coinbase (publiek), gesloten
// candles in volgorde verwerken, toestand opslaan, rapporten en status schrijven.
//
//   node edium/btc/run.mjs once      één cyclus
//   node edium/btc/run.mjs loop      elke 60 s een cyclus (Ctrl+C stopt netjes)
//   node edium/btc/run.mjs stop      kill switch: posities sluiten, geen nieuwe instappen
//   node edium/btc/run.mjs resume    kill switch opheffen
//   node edium/btc/run.mjs status    toestand tonen
//
// Gegevens: EDIUM_BTC_HOME/data/btc (standaard de map van deze kandidaat). Raakt geen FX-data.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertConfig, config as spotCfg, futuresConfig } from './config.mjs';
// EDIUM_BTC_MARKET=futures kiest de futures-modus (long/short, max 4x) — alleen paper.
const baseCfg = process.env.EDIUM_BTC_MARKET === 'futures' ? futuresConfig(spotCfg) : spotCfg;
import { CoinbaseClient, productCheck } from './coinbase.mjs';
import { checkHistory } from './history.mjs';
import { writeFileAtomicAsync, readJsonRetry, cleanupTemp, acquireLock } from './atomic.mjs';
import {validCandle} from './candles.mjs';
import { BtcStore } from './store.mjs';
import { halt, newEngine, processBars, resume, snapshot } from './engine.mjs';
import { buildReport } from './reports.mjs';
import { dayStart, localDate } from './time.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export function paths(home = process.env.EDIUM_BTC_HOME || resolve(here, '..', '..')) {
  const data = join(home, 'data', 'btc');
  return { home, data, db: join(data, 'btc.sqlite'), reports: join(data, 'reports'), status: join(data, 'status.json'),
    stop: join(data, 'STOP'), approval: join(data, 'live-approval.json') };
}

// Schrijven met begrensde, niet-blokkerende herpogingen; mislukkingen (fout, bewerking, poging, tijd) gaan mee in de fout.
const atomicWrite = (file, text) => writeFileAtomicAsync(file, text);

// MARKTEN-02 · inhalen na uitval. Tot HORIZON na de laatst verwerkte candle wordt alles ingehaald; daarna is betrouwbare
// reconstructie niet gegarandeerd en worden nieuwe beslissingen expliciet geblokkeerd (geen verzonnen data).
// Uurhistorie voor indicatoren start op een vaste ankertijd per meetreeks (start - H1_WARMUP), zodat indicatorwaarden
// niet afhangen van het moment van een run. Grootste aanloop: percentiel over 720 uurcandles (30 d) na BB(20)/ATR(14).
export const DAY = 86400e3, HORIZON = 60 * DAY, H1_WARMUP = 60 * DAY;

async function writeReports(P, S, now) {
  const day = localDate(now - 1), out = {};
  for (const [type, name] of [['day', 'btc-dag'], ['week', 'btc-week'], ['month', 'btc-maand']]) {
    const r = buildReport(S, type, now, { market: S.market ?? 'spot' });
    await atomicWrite(join(P.reports, day, name + '.json'), JSON.stringify(r.json, null, 2));
    await atomicWrite(join(P.reports, day, name + '.md'), r.markdown);
    await atomicWrite(join(P.reports, 'laatste', name + '.json'), JSON.stringify(r.json, null, 2));
    await atomicWrite(join(P.reports, 'laatste', name + '.md'), r.markdown);
    out[type] = r.json;
  }
  // Afgesloten dag (eerste cyclus na middernacht): definitief dagrapport van gisteren
  const today = dayStart(now);
  if (S.lastReportDay != null && S.lastReportDay < today) {
    const r = buildReport(S, 'day', today);
    const label = localDate(today - 1);
    await atomicWrite(join(P.reports, label, 'btc-dag-definitief.json'), JSON.stringify(r.json, null, 2));
    await atomicWrite(join(P.reports, label, 'btc-dag-definitief.md'), r.markdown);
  }
  S.lastReportDay = today;
  return out;
}

// Optionele pushmeldingen via ntfy.sh (zelfde aanpak als Edium Flow). Alleen officieel boek en storingen.
async function notify(events, S, health) {
  const topic = process.env.NTFY_TOPIC;
  if (!topic) return;
  const eur = v => '€' + v.toFixed(2);
  const lines = [];
  for (const e of events) {
    if (e.book !== 'official') continue;
    if (e.type === 'order') lines.push(`${e.action} BTC (${S.champion}): instap ${eur(e.order.price)}, SL ${eur(e.order.stop)}, TP ${eur(e.order.target)}, risico ${eur(e.order.riskEur)}`);
    if (e.type === 'trade') lines.push(`GESLOTEN ${e.side} ${e.strategy}: ${e.why}, netto ${eur(e.net)} (${e.r?.toFixed(2) ?? '?'}R)`);
  }
  if (health.dataStale) lines.push('LET OP: koersdata verouderd, nieuwe instappen geblokkeerd');
  if (!lines.length) return;
  try { await fetch('https://ntfy.sh/' + encodeURIComponent(topic), { method: 'POST', body: lines.join('\n'), headers: { Title: 'Edium BTC (paper)' }, signal: AbortSignal.timeout(10000) }); } catch { /* melding is niet kritiek */ }
}

export async function cycle({ P = paths(), cfg = baseCfg, client = new CoinbaseClient({ product: baseCfg.product, keyName:null, privateKey:null }), now = Date.now(), log = console.log } = {}) {
  assertConfig(cfg);
  if (cfg.mode !== 'paper' || cfg.product !== 'BTC-EUR') throw new Error('Deze kandidaat draait alleen paper. Live vereist een apart, goedgekeurd installatiebesluit.');
  // Eén schrijvende cyclus per datamap (worker, handmatige run, tweede venster): voorkomt dubbele verwerking.
  // Exclusief OS-slot (SQLite); kan het niet geopend worden, dan geen cyclus (LockError).
  const release = acquireLock(P.data);
  if (!release) { log('OVERGESLAGEN: andere cyclus actief'); return { ok: false, skipped: true, reason: 'Andere cyclus actief voor deze datamap' }; }
  cleanupTemp(P.status, { now });
  const health = { lastRun: now, source: 'Coinbase Advanced (publieke marktdata)', product: cfg.product, errors: [], warnings: [] };
  let prevStatus = {};
  try { prevStatus = readJsonRetry(P.status) ?? {}; } catch (e) { health.warnings.push('Vorige status onleesbaar: ' + e.message); }
  let store = null;
  try {
    store = new BtcStore(P.db);                     // openen kan mislukken: valt in catch, slot wordt altijd vrijgegeven
    let S = store.load() ?? newEngine(cfg);
    if(S.mode !== 'paper' || S.product !== cfg.product) throw Error('Onverwacht type opgeslagen simulatie');
    if ((S.market ?? 'spot') !== (cfg.market ?? 'spot') && S.lastT != null) throw new Error(`Markt gewijzigd (${S.market ?? 'spot'} → ${cfg.market ?? 'spot'}). Start een nieuwe meetreeks met een lege data/btc-map.`);
    if(S.version!==cfg.version){S.previousVersion=S.version; S.version=cfg.version; S.versionChangedAt=now;}
    S.market = cfg.market ?? 'spot';
    const stopRequested = existsSync(P.stop);
    const M15 = cfg.bar.m15;

    // Product: alleen expliciet bevestigd online en verhandelbaar telt (productCheck); anders geen nieuwe verwerking.
    let runCfg = cfg;
    try {
      const pr = await client.product();
      const why = productCheck(pr, cfg.product);
      health.productStatus = pr?.status ?? null; health.tradingDisabled = pr?.tradingDisabled ?? null;
      if (why) health.errors.push('Product niet bevestigd: ' + why);
      else runCfg = { ...cfg, baseIncrement: pr.baseIncrement, quoteIncrement: pr.quoteIncrement, baseMinSize: pr.baseMinSize };
    } catch (e) { health.errors.push('Productinfo niet opgehaald: ' + e.message); }

    const D = DAY, last = s => store.lastCandle(s);
    // EDIUM_BTC_START (ISO-tijd): eerste meetreeks begint op dat moment en wordt vanaf daar doorgerekend.
    const start = S.lastT == null && process.env.EDIUM_BTC_START ? Date.parse(process.env.EDIUM_BTC_START) : null;
    if (start != null && !(start < now && now - start < 60 * D)) throw new Error('EDIUM_BTC_START moet in de afgelopen 60 dagen liggen');

    // Inhaalgrens: laatst verwerkte candle langer dan HORIZON geleden -> expliciet blokkeren, niets reconstrueren.
    const lastProcessedClose = S.lastT != null ? S.lastT + M15 : null;
    if (lastProcessedClose != null && now - lastProcessedClose > HORIZON) {
      health.catchupLimit = { lastProcessedClose, limitDays: HORIZON / D, behindDays: +((now - lastProcessedClose) / D).toFixed(2) };
      health.errors.push(`Inhaalgrens overschreden: laatste verwerkte candle ${new Date(lastProcessedClose).toISOString()} ligt meer dan ${HORIZON / D} dagen terug. Betrouwbare reconstructie niet mogelijk; nieuwe beslissingen geblokkeerd. Start een nieuwe meetreeks.`);
    }
    const h1Anchor = S.h1From ?? ((S.startedAt ?? start ?? now) - H1_WARMUP);
    health.h1Anchor = h1Anchor;

    let data = null, fetchError = null;
    if (!health.catchupLimit) {
      try {
        const m15From = start != null ? start - 3600e3 : Math.max(now - HORIZON - 2 * 3600e3, (last('m15') ?? now - 3 * D) - 3600e3);
        const h1From = Math.max(h1Anchor, Math.min(start ?? Infinity, last('h1') ?? h1Anchor) - 3 * 3600e3, now - HORIZON - H1_WARMUP);
        const d1From = (last('d1') ?? (start ?? now) - 320 * D) - 2 * D;
        // Bestaande reeks zonder volledige aanloop (bijv. vóór MARKTEN-02 gestart): eenmalig aanvullen tot de ankertijd.
        const h1First = store.firstCandle('h1');
        const spans = [['m15',m15From], ['h1',h1From], ['d1',d1From]];
        if (h1First != null && h1First > h1Anchor + 3600e3 && start == null) spans.push(['h1', h1Anchor]);
        for (const [span,from] of spans) {
          const bars=await client.candles(span,from,now);
          store.addCandles(span,bars.filter(x=>validCandle(x) && x.t+cfg.bar[span]<=now));
        }
        const from15 = Math.min(now - 8 * D, start != null ? start - 3600e3 : Infinity, S.lastT != null ? S.lastT - 3600e3 : Infinity);
        data = { m15: store.candles('m15', from15), h1: store.candles('h1', h1Anchor), d1: store.candles('d1', 0) };
      } catch (e) {
        if (!stopRequested) throw e;           // zonder STOP: geen toestandswijziging (bestaand gedrag)
        fetchError = e; health.errors.push('Koersbron onbereikbaar: ' + e.message);
      }
    }
    let hist = null;
    if (data) {
      // MARKTEN-03: volledigheid H1/H4/D1 vóór afhankelijke beslissingen. Eén gerichte herophaalpoging per run.
      const lastQ = data.m15.filter(x => x.t + M15 <= now).at(-1);
      const firstQ = S.lastT != null ? S.lastT + M15 : (start != null ? data.m15.find(x => x.t >= start)?.t : lastQ?.t);
      if (lastQ && firstQ != null) {
        const seriesStart = S.startedAt ?? firstQ;
        const qFrom = Math.max(seriesStart - 3600e3, firstQ - 32 * D);
        const run = () => checkHistory({ m15: store.candles('m15', qFrom), h1: data.h1, d1: data.d1, from: firstQ, lastClose: lastQ.t + M15,
          seriesStart, now, sourceGaps: S.sourceGaps ?? [], holeSeen: S.holeSeen ?? {} });
        hist = run();
        const redo = [...hist.holes, ...hist.newSourceGaps];
        if (redo.length) {
          try {
            for (const span of ['h1', 'd1']) {
              const t = Math.min(...redo.filter(h => h.span === span).map(h => h.t));
              if (Number.isFinite(t)) store.addCandles(span, (await client.candles(span, t - cfg.bar[span], now)).filter(x => validCandle(x) && x.t + cfg.bar[span] <= now));
            }
            data.h1 = store.candles('h1', h1Anchor); data.d1 = store.candles('d1', 0);
            hist = run();
          } catch (e) { health.warnings.push('Opnieuw ophalen historie mislukt: ' + e.message); }
        }
        // Eerste waarneming per ontbrekende H1/D1 bijhouden (persistent); opgeloste gaten vergeten.
        const seen = {}; for (const h of hist.holes) seen[h.span + ':' + h.t] = S.holeSeen?.[h.span + ':' + h.t] ?? now;
        S.holeSeen = seen;
        if (S.books && S.warmupOk) hist.errors = hist.errors.filter(x => !x.startsWith('Onvoldoende aanloopdata'));
        health.history = { holes: hist.holes.length, waiting: hist.waiting.map(h => `${h.span}@${new Date(h.t).toISOString()}`),
          sourceGaps: (S.sourceGaps?.length ?? 0) + hist.newSourceGaps.length, noDecision: hist.noDecision.size,
          cutoff: hist.cutoff < lastQ.t + M15 ? hist.cutoff : null };
        health.errors.push(...hist.errors);
        if (hist.warnings.length) health.warnings.push(hist.warnings.length > 3 ? `${hist.warnings.length} candles in de aanloop ontbreken bij de bron (eerste: ${hist.warnings[0]})` : hist.warnings.join('; '));
      }
      const lastBar = data.m15.filter(x => x.t + M15 <= now).at(-1);
      health.lastCandleClose = lastBar ? lastBar.t + M15 : null;
      health.dataAgeMs = lastBar ? now - health.lastCandleClose : null;
      // Verouderd = er ontbreekt een candle. De nieuwste 15m-candle mag nog onderweg zijn.
      const expectedClose = Math.floor(now / M15) * M15;
      health.dataStale = !lastBar || health.lastCandleClose < expectedClose - M15;
      if (health.dataStale) health.errors.push('Koersdata verouderd: nieuwe instappen geblokkeerd');
      health.h1First = data.h1[0]?.t ?? null;
    } else {
      health.lastCandleClose = prevStatus.lastCandleClose ?? null; health.dataStale = true;
    }

    // Niet bevestigd (product, data, inhaalgrens): niets verwerken; de eerstvolgende bevestigde run haalt identiek in.
    // STOP gaat altijd voor: met koersdata worden gesloten candles zonder instappen verwerkt; zonder koersdata worden
    // posities gesloten tegen de laatst bekende slotkoers (expliciet gemeld).
    const blocked = stopRequested || health.errors.length > 0;
    const deferred = blocked && !stopRequested;
    if (deferred) health.deferred = true;
    if (deferred && !S.books) throw new Error('Meetreeks nog niet gestart: wacht op bevestigde koersbron en product (' + health.errors.join('; ') + ')');
    if (!deferred && data && hist) {
      for (const g of hist.newSourceGaps) {
        (S.sourceGaps ??= []).push({ ...g, at: now });
        S.notes.unshift({ t: now, text: `BRON-GAT: ${g.span.toUpperCase()}-candle ${new Date(g.t).toISOString()} ontbreekt meer dan 24 uur bij Coinbase terwijl kwartiercandles er zijn; afhankelijke beslissingen vervallen, geen candle verzonnen` });
      }
      if (hist.cutoff != null) data.m15 = data.m15.filter(x => x.t + M15 <= hist.cutoff);   // wachten op publicatie H1/D1
    }
    const pendingBars = data ? data.m15.filter(x => S.lastT == null || x.t > S.lastT).length : 0;
    requireOwner();
    const r = deferred || !data || (S.books && !pendingBars) ? { processed: 0, events: [] } : processBars(S,data,now,runCfg,{startAt:start,blocked,noDecision:hist?.noDecision});
    if (!deferred && r.processed && S.books) S.warmupOk = true;
    if (S.books && S.h1From == null) S.h1From = h1Anchor;
    const events = [...r.events];
    if (stopRequested && !S.halted) {
      events.push(...halt(S, now, 'STOP-bestand gevonden', runCfg).map(t => ({ type: 'trade', ...t })));
      if (!data && S.books) S.notes.unshift({ t: now, text: `STOP zonder actuele koers (${fetchError ? 'koersbron onbereikbaar' : 'inhaalgrens'}): gesloten tegen laatst bekende slotkoers ${S.lastClose ?? 'onbekend'} van ${S.lastT != null ? new Date(S.lastT + M15).toISOString() : 'onbekend'}` });
    }
    if (!stopRequested && S.halted?.reason === 'STOP-bestand gevonden') resume(S, now);

    store.save(S, events, now);
    await notify(events, S, health);
    let reports;
    try { reports = await writeReports(P, S, now); store.save(S, [], now); }
    catch (e) { health.errors.push('Rapporten niet geschreven: ' + e.message); reports = { week: {}, day: {} }; }
    if (!S.books) throw new Error('Meetreeks nog niet gestart (' + health.errors.join('; ') + ')');
    const snap = snapshot(S, runCfg);
    const hourlyCurve = b => (b?.curve ?? []).filter(([t], i, a) => t % 3600e3 === 0 || i === a.length - 1);
    const ok = health.errors.length === 0;
    const status = { ...health, previousVersion:S.previousVersion, versionChangedAt:S.versionChangedAt, ok, lastOk: ok ? now : prevStatus.lastOk ?? null,
      // Laatste bevestigde meting: gesloten candle en runmoment van de laatste run zonder fouten.
      lastConfirmedClose: ok ? health.lastCandleClose : prevStatus.lastConfirmedClose ?? null,
      lastConfirmedRun: ok ? now : prevStatus.lastConfirmedRun ?? null, failStreak: ok ? 0 : (prevStatus.failStreak??0)+1, newBars: r.processed, snapshot: snap,
      week: reports.week.btc, day: reports.day.btc,
      curve: { official: hourlyCurve(S.books.official), benchmark: hourlyCurve(S.books.benchmark), startEq: S.books.official.startEq },
      archive: (S.weeks.official ?? []).slice(-12).map(w => ({ week: w.label, strategy: w.strategy, pnl: w.pnl, pct: w.pct, partial: w.partial })) };
    await atomicWrite(P.status, JSON.stringify(status));
    log(`${ok ? 'ok' : 'NIET BEVESTIGD'} | ${r.processed} nieuwe candles | ${events.length} gebeurtenissen | officieel € ${snap.books.official.equity.toFixed(2)} | champion ${snap.champion}${health.errors.length ? ' | ' + health.errors.join(' | ') : ''}`);
    return status;
  } catch (e) {
    requireOwner();
    const status = { ...prevStatus, ...health, ok: false, lastError: String(e.message).slice(0, 400), failStreak: (prevStatus.failStreak ?? 0) + 1 };
    try { await atomicWrite(P.status, JSON.stringify(status)); }
    catch (w) { log('FOUT bij schrijven status: ' + w.message + ' ' + JSON.stringify(w.failures ?? [])); e.statusWriteError = w; }
    log('FOUT: ' + e.message);
    throw e;
  } finally {
    try { store?.close(); } catch (e) { log('FOUT bij sluiten database: ' + e.message); }
    try { release(); } catch (e) { log('FOUT bij vrijgeven cyclusslot: ' + e.message); }
  }
}

async function main(cmd = 'once') {
  const P = paths();
  mkdirSync(P.data, { recursive: true });
  if (cmd === 'stop') { writeFileSync(P.stop, new Date().toISOString()); console.log('STOP-bestand gezet: volgende cyclus sluit posities en blokkeert instappen.'); return; }
  if (cmd === 'resume') { rmSync(P.stop, { force: true }); console.log('STOP-bestand verwijderd: volgende cyclus hervat.'); return; }
  if (cmd === 'status') { console.log(existsSync(P.status) ? readFileSync(P.status, 'utf8') : 'Nog geen status.'); return; }
  if (cmd === 'once') {
    // In GitHub Actions: fouten als annotatie en korte samenvatting, zodat een mislukte of niet-actuele run zichtbaar is.
    const gh = process.env.GITHUB_ACTIONS === 'true';
    const say = (lvl, msg) => gh && console.log(`::${lvl} title=Edium BTC::${String(msg).replace(/\r?\n/g, ' ')}`);
    let st = null;
    try { st = await cycle({ P }); if (!st.ok) { process.exitCode = 1; for (const e of st.errors ?? [st.reason]) say('error', e); } for (const w of st.warnings ?? []) say('warning', w); }
    catch (e) { process.exitCode = 1; say('error', e.message); }
    if (gh && process.env.GITHUB_STEP_SUMMARY) {
      const iso = t => (Number.isFinite(t) ? new Date(t).toISOString() : 'onbekend');
      try { writeFileSync(process.env.GITHUB_STEP_SUMMARY, `### Edium BTC (paper)\n\n| | |\n|---|---|\n| Bevestigd | ${st?.ok ? 'ja' : 'nee'} |\n| Laatste gesloten candle | ${iso(st?.lastCandleClose)} |\n| Laatste bevestigde meting | ${iso(st?.lastConfirmedClose)} |\n| Nieuwe candles | ${st?.newBars ?? 0} |\n| Uitgesteld | ${st?.deferred ? 'ja' : 'nee'} |\n`, { flag: 'a' }); } catch { /* samenvatting is niet kritiek */ }
    }
    return;
  }
  if (cmd === 'loop') {
    let stopped = false;
    process.on('SIGINT', () => { stopped = true; console.log('Stoppen na deze cyclus...'); });
    while (!stopped) {
      await cycle({ P }).catch(() => {});
      for (let i = 0; i < 60 && !stopped; i++) await new Promise(r => setTimeout(r, 1000));
    }
    return;
  }
  console.log('Gebruik: node edium/btc/run.mjs once|loop|stop|resume|status');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv[2]);
