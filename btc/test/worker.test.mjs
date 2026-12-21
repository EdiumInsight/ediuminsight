// MARKTEN-01 · privéworker (training.mjs → server.mjs) na uitval en herstart, uitsluitend met mocks.
// Geen netwerk: Coinbase-REST, Coinbase-WebSocket en de FX-app worden nagebootst. Eigen tijdelijke map en poort.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { synthetic } from './helpers.mjs';

const M = 15 * 60e3, D = 86400e3;
const HOME = mkdtempSync(join(tmpdir(), 'btc-worker-'));
const PORT = 40000 + (process.pid % 20000);   // uniek per proces: parallelle suites botsen niet
for (const k of ['EDIUM_BTC_START', 'EDIUM_BTC_LIVE', 'EDIUM_BTC_PREVIEW', 'NTFY_TOPIC']) delete process.env[k];
process.env.EDIUM_BTC_HOME = HOME;
process.env.EDIUM_BTC_MARKET = 'futures';
process.env.EDIUM_BTC_PORT = String(PORT);

// Synthetische reeks die eindigt bij de laatste gesloten candle van nu.
const lastOpen = Math.floor(Date.now() / M) * M - M;
const SYN = synthetic({ days: 330, seed: 9, start: lastOpen - (330 * 96 - 1) * M });
const series = { FIFTEEN_MINUTE: SYN.m15, ONE_HOUR: SYN.h1, ONE_DAY: SYN.d1 };

const net = { coinbaseDown: false, calls: 0 };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opt) => {
  const u = new URL(String(url));
  if (u.hostname === '127.0.0.1' && u.port === String(PORT)) return realFetch(url, opt);
  net.calls++;
  const json = body => ({ ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body });
  if (u.hostname === '127.0.0.1') throw new Error('FX-app niet actief');           // 4318: privé FX-app uit
  if (net.coinbaseDown) throw new Error('getRandomValues: ECONNRESET (gesimuleerd)');
  if (u.hostname === 'api.exchange.coinbase.com')                                    // REST-terugval van de ticker
    return json({ time: new Date().toISOString(), price: '43950.1', bid: '43949.5', ask: '43951.2' });
  if (u.pathname.endsWith('/candles')) {
    const a = +u.searchParams.get('start') * 1000, b = +u.searchParams.get('end') * 1000;
    const rows = series[u.searchParams.get('granularity')].filter(x => x.t >= a && x.t <= b);
    return json({ candles: rows.map(x => ({ start: String(x.t / 1000), open: x.o, high: x.h, low: x.l, close: x.c, volume: x.v })).reverse() });
  }
  if (u.pathname.endsWith('/products/BTC-EUR'))
    return json({ product_id: 'BTC-EUR', price: '43950', base_increment: '0.00000001', quote_increment: '0.01', base_min_size: '0.000001', status: 'online', trading_disabled: false,
      is_disabled: false, cancel_only: false, view_only: false, limit_only: false, post_only: false, auction_mode: false });
  return { ok: false, status: 404, text: async () => '{}' };
};
// Nagebootste WebSocket: telt verbindingen, kan van buitenaf worden verbroken.
const sockets = [];
globalThis.WebSocket = class {
  constructor(url) { this.url = url; sockets.push(this); queueMicrotask(() => this.onopen?.()); }
  send(m) { this.sent = m; }
  close() { if (this.closed) return; this.closed = true; queueMicrotask(() => this.onclose?.()); }
  push(x) { this.onmessage?.({ data: JSON.stringify(x) }); }
};

const P = { data: join(HOME, 'data', 'btc') };
const status = () => JSON.parse(readFileSync(join(P.data, 'status.json'), 'utf8'));
const waitFor = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (fn()) return true; } catch {} await new Promise(r => setTimeout(r, 100)); } return false; };
const quotes = () => { const db = new DatabaseSync(join(P.data, 'market.sqlite'), { readOnly: true }); try { return db.prepare('SELECT count(*) n FROM quotes').get().n; } finally { db.close(); } };

test('worker: start, uitval van bron en verbinding, herstart, inhalen zonder dubbelingen', async () => {
  // 1. Eerste start met werkende bron.
  let mod = await import('../edium/btc/server.mjs?start=1');
  mod.start();
  assert.ok(await waitFor(() => status().ok === true), 'eerste cyclus bevestigd');
  const s1 = status();
  assert.equal(s1.snapshot.market, 'futures'); assert.equal(s1.snapshot.mode, 'paper');
  assert.equal(s1.lastConfirmedClose, s1.lastCandleClose);
  const r = await realFetch(`http://127.0.0.1:${PORT}/api/btc/status`, { headers: { host: `127.0.0.1:${PORT}` } });
  assert.equal(r.status, 200);
  assert.equal((await realFetch(`http://127.0.0.1:${PORT}/api/fx`)).status, 503, 'FX-app uit: onbekend, geen verzonnen demo');

  // Ticker via WebSocket, dan verbinding weg: worker verbindt opnieuw (backoff 1 s).
  const ws = sockets.at(-1);
  ws.push({ type: 'ticker', product_id: 'BTC-EUR', time: new Date().toISOString(), price: '43950', best_bid: '43949', best_ask: '43951' });
  assert.equal((await (await realFetch(`http://127.0.0.1:${PORT}/api/quote`)).json()).price, 43950);
  ws.close();
  assert.ok(await waitFor(() => sockets.length >= 2, 4000), 'herverbinding na uitval');

  // 2. Uitval van Coinbase tijdens een herstart: cyclus mislukt, laatste bevestigde meting blijft staan.
  await mod.stop();
  net.coinbaseDown = true;
  mod = await import('../edium/btc/server.mjs?start=2');
  mod.start();
  assert.ok(await waitFor(() => status().failStreak >= 1), 'mislukte cyclus vastgelegd');
  const s2 = status();
  assert.equal(s2.ok, false);
  assert.equal(s2.lastConfirmedClose, s1.lastConfirmedClose, 'bevestigde meting niet overschreven');
  assert.equal(s2.snapshot.lastT, s1.snapshot.lastT, 'geen voortgang zonder bron');

  // 3. Herstart met werkende bron: zelfde reeks, geen dubbele candles of ticks, toestand loopt door.
  await mod.stop();
  net.coinbaseDown = false;
  const q = quotes();
  mod = await import('../edium/btc/server.mjs?start=3');
  mod.start();
  assert.ok(await waitFor(() => status().ok === true && status().lastRun > s2.lastRun), 'herstel bevestigd');
  const s3 = status();
  assert.equal(s3.failStreak, 0);
  assert.equal(s3.snapshot.lastT, s1.snapshot.lastT, 'geen nieuwe candles: niets dubbel verwerkt');
  assert.equal(s3.newBars, 0);
  assert.ok(quotes() >= q, 'tickhistorie bewaard');
  const db = new DatabaseSync(join(P.data, 'btc.sqlite'), { readOnly: true });
  const dup = db.prepare("SELECT count(*) n FROM (SELECT span,t FROM candles GROUP BY span,t HAVING count(*)>1)").get().n; db.close();
  assert.equal(dup, 0);
  await mod.stop();
});
