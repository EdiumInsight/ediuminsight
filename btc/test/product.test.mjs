// MARKTEN-02 · productstatus Coinbase. Nieuwe simulatiebeslissingen alleen bij expliciet bevestigd, verhandelbaar product.
// Synthetische candles, nep-Coinbase, tijdelijke database per test. Geen netwerk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, futuresConfig } from '../edium/btc/config.mjs';
import { weekStart } from '../edium/btc/time.mjs';
import { cycle } from '../edium/btc/run.mjs';
import { CoinbaseClient, productCheck } from '../edium/btc/coinbase.mjs';
import { BtcStore } from '../edium/btc/store.mjs';
import { synthetic, productOk } from './helpers.mjs';

const M = 15 * 60e3, H = 3600e3, D = 86400e3;
const cfg = futuresConfig(config);
const DATA = synthetic({ days: 330, seed: 9 });
const END = DATA.m15.at(-1).t + M, START = weekStart(END - 9 * D), T0 = START + 2 * D;
delete process.env.EDIUM_BTC_START;

const RAW = { product_id: 'BTC-EUR', price: '43961.47', base_increment: '0.00000001', quote_increment: '0.01', base_min_size: '0.00000001',
  status: 'online', trading_disabled: false, is_disabled: false, cancel_only: false, view_only: false, limit_only: false, post_only: false, auction_mode: false };
const parse = async raw => new CoinbaseClient({ keyName: null, fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify(raw) }) }).product();

test('productCheck: alleen een volledige, expliciet online en verhandelbare respons is geldig', async () => {
  assert.equal(productCheck(await parse(RAW)), null, 'echte respons van 20-12-2026');
  const bad = {
    offline: { status: 'offline' }, 'status ontbreekt': { status: undefined }, 'status leeg': { status: '' }, 'status null': { status: null },
    'status anders geschreven': { status: 'Online' }, 'handelsstatus ontbreekt': { trading_disabled: undefined }, 'handelsstatus null': { trading_disabled: null },
    'handelsstatus als tekst': { trading_disabled: 'false' }, 'handel uit': { trading_disabled: true }, 'product uit': { is_disabled: true },
    'alleen annuleren': { cancel_only: true }, 'alleen bekijken': { view_only: true }, 'veiling': { auction_mode: true }, 'limit only': { limit_only: true },
    'cancel_only ontbreekt': { cancel_only: undefined }, 'ander product': { product_id: 'BTC-USD' }, 'product_id ontbreekt': { product_id: undefined },
    'increment ontbreekt': { base_increment: undefined }, 'increment leeg': { quote_increment: '' }, 'increment 0': { base_min_size: '0' },
  };
  for (const [name, over] of Object.entries(bad)) {
    const raw = { ...RAW, ...over };
    for (const k of Object.keys(over)) if (over[k] === undefined) delete raw[k];
    assert.notEqual(productCheck(await parse(raw)), null, name);
  }
  for (const raw of [{}, null, [], 'online']) assert.notEqual(productCheck(await parse(raw)), null, JSON.stringify(raw));
  assert.notEqual(productCheck(null), null); assert.notEqual(productCheck(undefined), null);
});

function home() {
  const h = mkdtempSync(join(tmpdir(), 'btc-prod-')), d = join(h, 'data', 'btc');
  return { home: h, data: d, db: join(d, 'btc.sqlite'), reports: join(d, 'reports'), status: join(d, 'status.json'), stop: join(d, 'STOP'), approval: join(d, 'a.json') };
}
function client(state) {
  return { hasKey: false, calls: 0,
    async product() { if (state.productDown) throw new Error('HTTP 503'); return state.product === undefined ? productOk() : state.product; },
    async candles(span, a, b) { if (state.marketDown) throw new Error('ECONNRESET'); return DATA[span].filter(x => x.t >= a && x.t <= b); } };
}
async function run(P, now, state = {}) {
  process.env.EDIUM_BTC_START = new Date(START).toISOString();
  try { return await cycle({ P, cfg, client: client(state), now, log: () => {} }); } finally { delete process.env.EDIUM_BTC_START; }
}
const load = P => { const s = new BtcStore(P.db); try { return s.load(); } finally { s.close(); } };
const core = S => JSON.stringify({ lastT: S.lastT, books: Object.fromEntries(Object.entries(S.books).map(([k, b]) => [k, { cash: b.cash, qty: b.qty, position: b.position, pending: b.pending, trades: b.trades }])), weeks: S.weeks, gaps: S.gaps });
const events = P => { const s = new BtcStore(P.db); try { return s.db.prepare('SELECT count(*) n FROM events').get().n; } finally { s.close(); } };

let REF;
test.before(async () => {                     // referentie: elke 15 min een geldige run van T0 tot T0+3d
  const P = home();
  for (let t = T0; t <= T0 + 3 * D; t += M) await run(P, t + 60e3);
  REF = { core: core(load(P)), events: events(P) };
});

test('ongeldige productstatus bij de inhaalrun: niets verwerkt, daarna exact één inhaalcyclus en identiek aan referentie', async () => {
  const cases = { offline: productOk({ status: 'offline' }), ontbrekend: productOk({ status: null }), leeg: productOk({ status: '' }),
    null: null, onvolledig: { productId: 'BTC-EUR', status: 'online' }, 'handelsstatus ontbreekt': productOk({ tradingDisabled: null }),
    'handelsstatus ongeldig': productOk({ tradingDisabled: 'false' }) };
  for (const [name, product] of Object.entries(cases)) {
    const P = home();
    await run(P, T0 + 60e3);
    const before = core(load(P));
    for (const n of [1, 2]) {                                          // twee keer: herhaalde storing verandert niets
      const st = await run(P, T0 + 3 * D + 60e3 + n * 1000, { product });
      assert.equal(st.ok, false, name); assert.equal(st.deferred, true, name); assert.equal(st.newBars, 0, name);
      assert.match(st.errors.join(' '), /Product niet bevestigd/, name);
      assert.equal(core(load(P)), before, name + ': geen toestandswijziging');
    }
    const ok = await run(P, T0 + 3 * D + 60e3 + 5000);
    assert.equal(ok.ok, true, name); assert.ok(ok.newBars > 0, name);
    const again = await run(P, T0 + 3 * D + 60e3 + 6000);
    assert.equal(again.newBars, 0, name + ': geen tweede inhaalcyclus');
    assert.equal(core(load(P)), REF.core, name + ': identiek aan referentie');
  }
});

test('tijdelijke API-storing (product of candles) en verouderde data: daarna herstel zonder verlies of dubbeling', async () => {
  const P = home();
  await run(P, T0 + 60e3);
  const s1 = await run(P, T0 + D, { productDown: true });
  assert.equal(s1.ok, false); assert.match(s1.errors.join(' '), /Productinfo niet opgehaald/);
  await assert.rejects(run(P, T0 + 2 * D, { marketDown: true }));
  const stale = await run(P, END + 3 * H);                           // na de laatste candle: data verouderd
  assert.equal(stale.dataStale, true); assert.equal(stale.ok, false);
  const s = load(P), evBefore = events(P);
  assert.ok(s.lastT <= END, 'verwerkt hoogstens tot de laatste gesloten candle');
  const P2 = home();                                                 // vergelijking: zelfde reeks met referentieschema tot T0+3d
  await run(P2, T0 + 60e3); await run(P2, T0 + 3 * D + 60e3);
  const P3 = home(); await run(P3, T0 + 60e3); await run(P3, T0 + D, { productDown: true }); await run(P3, T0 + 3 * D + 60e3);
  assert.equal(core(load(P3)), core(load(P2)), 'storing verandert de uitkomst niet');
  assert.equal(events(P3), events(P2), 'geen dubbele gebeurtenissen');
  assert.ok(evBefore >= 0);
});

test('STOP tijdens storing: altijd verwerkt, ook zonder productbevestiging of koersbron', async () => {
  for (const state of [{ product: productOk({ status: 'offline' }) }, { productDown: true }, { marketDown: true, productDown: true }]) {
    const P = home();
    await run(P, T0 + 60e3);
    let open = false;
    for (let t = T0 + M; t <= T0 + 3 * D && !open; t += H) { await run(P, t + 60e3); open = Object.values(load(P).books).some(b => b.position); }
    assert.ok(open, 'fixture heeft een open positie');
    mkdirSync(P.data, { recursive: true }); writeFileSync(P.stop, 'x');
    const st = await run(P, T0 + 3 * D + 2 * H, state);
    assert.equal(st.snapshot.halted.reason, 'STOP-bestand gevonden', JSON.stringify(state));
    for (const b of Object.values(load(P).books)) if (b.kind !== 'benchmark') { assert.equal(b.position, null); assert.equal(b.pending, null); }
    const again = await run(P, T0 + 3 * D + 3 * H, state);
    assert.equal(again.snapshot.halted.reason, 'STOP-bestand gevonden');
    rmSync(P.stop);
    const back = await run(P, T0 + 3 * D + 4 * H);
    assert.equal(back.snapshot.halted, null);
  }
});
