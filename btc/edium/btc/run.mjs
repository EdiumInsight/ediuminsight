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
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertConfig, config as spotCfg, futuresConfig } from './config.mjs';
// EDIUM_BTC_MARKET=futures kiest de futures-modus (long/short, max 4x) — alleen paper.
const baseCfg = process.env.EDIUM_BTC_MARKET === 'futures' ? futuresConfig(spotCfg) : spotCfg;
import { CoinbaseClient } from './coinbase.mjs';
import { CoinbaseBroker } from './live-broker.mjs';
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

const atomicWrite = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file + '.tmp', text); renameSync(file + '.tmp', file); };

function writeReports(P, S, now) {
  const day = localDate(now - 1), out = {};
  for (const [type, name] of [['day', 'btc-dag'], ['week', 'btc-week'], ['month', 'btc-maand']]) {
    const r = buildReport(S, type, now, { market: S.market ?? 'spot' });
    atomicWrite(join(P.reports, day, name + '.json'), JSON.stringify(r.json, null, 2));
    atomicWrite(join(P.reports, day, name + '.md'), r.markdown);
    atomicWrite(join(P.reports, 'laatste', name + '.json'), JSON.stringify(r.json, null, 2));
    atomicWrite(join(P.reports, 'laatste', name + '.md'), r.markdown);
    out[type] = r.json;
  }
  // Afgesloten dag (eerste cyclus na middernacht): definitief dagrapport van gisteren
  const today = dayStart(now);
  if (S.lastReportDay != null && S.lastReportDay < today) {
    const r = buildReport(S, 'day', today);
    const label = localDate(today - 1);
    atomicWrite(join(P.reports, label, 'btc-dag-definitief.json'), JSON.stringify(r.json, null, 2));
    atomicWrite(join(P.reports, label, 'btc-dag-definitief.md'), r.markdown);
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

export async function cycle({ P = paths(), cfg = baseCfg, client = new CoinbaseClient({ product: baseCfg.product }), now = Date.now(), log = console.log } = {}) {
  assertConfig(cfg);
  if (cfg.mode !== 'paper') throw new Error('Deze kandidaat draait alleen paper. Live vereist een apart, goedgekeurd installatiebesluit.');
  const store = new BtcStore(P.db);
  const prevStatus = existsSync(P.status) ? JSON.parse(readFileSync(P.status, 'utf8')) : {};
  const health = { lastRun: now, source: 'Coinbase Advanced (publieke marktdata)', product: cfg.product, errors: [] };
  try {
    let S = store.load() ?? newEngine(cfg);
    if ((S.market ?? 'spot') !== (cfg.market ?? 'spot') && S.lastT != null) throw new Error(`Markt gewijzigd (${S.market ?? 'spot'} → ${cfg.market ?? 'spot'}). Start een nieuwe meetreeks met een lege data/btc-map.`);
    S.market = cfg.market ?? 'spot';
    let runCfg = cfg;
    try {
      const pr = await client.product();
      runCfg = { ...cfg, baseIncrement: pr.baseIncrement || cfg.baseIncrement, quoteIncrement: pr.quoteIncrement || cfg.quoteIncrement, baseMinSize: pr.baseMinSize || cfg.baseMinSize };
      health.productStatus = pr.status; health.tradingDisabled = pr.tradingDisabled;
    } catch (e) { health.errors.push('Productinfo niet opgehaald: ' + e.message); }

    const D = 86400e3, last = s => store.lastCandle(s);
    // EDIUM_BTC_START (ISO-tijd): eerste meetreeks begint op dat moment en wordt vanaf daar doorgerekend.
    const start = S.lastT == null && process.env.EDIUM_BTC_START ? Date.parse(process.env.EDIUM_BTC_START) : null;
    if (start != null && !(start < now && now - start < 60 * D)) throw new Error('EDIUM_BTC_START moet in de afgelopen 60 dagen liggen');
    const m15From = start != null ? start - 3600e3 : Math.max(now - 7 * D, (last('m15') ?? now - 3 * D) - 3600e3);
    const h1From = start != null ? start - 45 * D : Math.max(now - 45 * D, (last('h1') ?? now - 45 * D) - 3 * 3600e3);
    const d1From = (last('d1') ?? (start ?? now) - 320 * D) - 2 * D;
    store.addCandles('m15', await client.candles('m15', m15From, now));
    store.addCandles('h1', await client.candles('h1', h1From, now));
    store.addCandles('d1', await client.candles('d1', d1From, now));

    const from15 = Math.min(now - 8 * D, start != null ? start - 3600e3 : Infinity, S.lastT != null ? S.lastT - 3600e3 : Infinity);
    const data = { m15: store.candles('m15', from15), h1: store.candles('h1', Math.min(now, start ?? now) - 60 * D), d1: store.candles('d1', 0) };
    const lastBar = data.m15.filter(x => x.t + cfg.bar.m15 <= now).at(-1);
    health.lastCandleClose = lastBar ? lastBar.t + cfg.bar.m15 : null;
    health.dataAgeMs = lastBar ? now - health.lastCandleClose : null;
    // Verouderd = er ontbreekt een candle. De nieuwste 15m-candle mag nog onderweg zijn (Coinbase publiceert met
    // enige vertraging, GitHub start runs soms later); één gemiste candle daarbovenop blokkeert nieuwe instappen.
    // Zo hangt de uitkomst niet af van het tijdstip waarop een run toevallig start.
    const expectedClose = Math.floor(now / cfg.bar.m15) * cfg.bar.m15;
    health.dataStale = !lastBar || health.lastCandleClose < expectedClose - cfg.bar.m15;

    const stopRequested = existsSync(P.stop);
    const r = processBars(S, data, now, runCfg, start != null ? { startAt: start } : {});
    if (health.dataStale && S.books) {
      // Verouderde data: geen nieuwe instappen tot data weer vers is (bestaande posities blijven bewaakt).
      for (const b of Object.values(S.books)) if (b.pending && b.pending.type === 'market') b.pending = null;
      health.errors.push('Koersdata verouderd: nieuwe instappen geblokkeerd');
    }
    const events = [...r.events];
    if (stopRequested && !S.halted) events.push(...halt(S, now, 'STOP-bestand gevonden', runCfg).map(t => ({ type: 'trade', ...t })));
    if (!stopRequested && S.halted?.reason === 'STOP-bestand gevonden') resume(S, now);

    // Optioneel: elke nieuwe order ook laten controleren door Coinbase (preview, voert niets uit).
    if (process.env.EDIUM_BTC_PREVIEW === '1' && client.hasKey) {
      const broker = new CoinbaseBroker({ client, cfg: runCfg, approvalFile: P.approval });
      for (const ev of events.filter(x => x.type === 'order' && x.book === 'official')) {
        try { const pv = await broker.preview({ ...ev.order, type: ev.action.includes('markt') ? 'market' : 'limit' }, `edium-btc-${ev.t}`); ev.preview = { ok: pv.ok, errs: pv.errs }; }
        catch (e) { ev.preview = { ok: false, error: e.message }; }
      }
    }
    store.save(S, events, now);
    await notify(events, S, health);
    const reports = writeReports(P, S, now);
    store.save(S, [], now);
    const snap = snapshot(S, runCfg);
    const hourlyCurve = b => (b?.curve ?? []).filter(([t], i, a) => t % 3600e3 === 0 || i === a.length - 1);
    const status = { ...health, ok: health.errors.length === 0, lastOk: now, failStreak: 0, newBars: r.processed, snapshot: snap,
      week: reports.week.btc, day: reports.day.btc,
      curve: { official: hourlyCurve(S.books.official), benchmark: hourlyCurve(S.books.benchmark), startEq: S.books.official.startEq },
      archive: (S.weeks.official ?? []).slice(-12).map(w => ({ week: w.label, strategy: w.strategy, pnl: w.pnl, pct: w.pct, partial: w.partial })) };
    atomicWrite(P.status, JSON.stringify(status));
    log(`ok | ${r.processed} nieuwe candles | ${events.length} gebeurtenissen | officieel € ${snap.books.official.equity.toFixed(2)} | champion ${snap.champion}${health.dataStale ? ' | DATA VEROUDERD' : ''}`);
    return status;
  } catch (e) {
    const status = { ...prevStatus, ...health, ok: false, lastError: String(e.message).slice(0, 400), failStreak: (prevStatus.failStreak ?? 0) + 1 };
    atomicWrite(P.status, JSON.stringify(status));
    log('FOUT: ' + e.message);
    throw e;
  } finally { store.close(); }
}

async function main(cmd = 'once') {
  const P = paths();
  mkdirSync(P.data, { recursive: true });
  if (cmd === 'stop') { writeFileSync(P.stop, new Date().toISOString()); console.log('STOP-bestand gezet: volgende cyclus sluit posities en blokkeert instappen.'); return; }
  if (cmd === 'resume') { rmSync(P.stop, { force: true }); console.log('STOP-bestand verwijderd: volgende cyclus hervat.'); return; }
  if (cmd === 'status') { console.log(existsSync(P.status) ? readFileSync(P.status, 'utf8') : 'Nog geen status.'); return; }
  if (cmd === 'once') { await cycle({ P }).catch(() => { process.exitCode = 1; }); return; }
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
