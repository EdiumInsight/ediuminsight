// Testsuite BTC-module. Draaien: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify, createPublicKey } from 'node:crypto';
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, futuresConfig, assertConfig } from '../edium/btc/config.mjs';
import { aggregate } from '../edium/btc/candles.mjs';
import { weekStart, dayStart, localParts, nextWeekStart } from '../edium/btc/time.mjs';
import { checkSignal, rewardRisk, costModel } from '../edium/btc/risk.mjs';
import { newEngine, processBars, halt, snapshot } from '../edium/btc/engine.mjs';
import { selectChampion } from '../edium/btc/selection.mjs';
import { buildJwt, loadKey, bracketOrderBody, futuresBracketOrderBody, CoinbaseClient } from '../edium/btc/coinbase.mjs';
import { liveLocks, CoinbaseBroker } from '../edium/btc/live-broker.mjs';
import { buildReport } from '../edium/btc/reports.mjs';
import { cycle } from '../edium/btc/run.mjs';
import { prepare, contextAt, evaluate } from '../edium/btc/strategies.mjs';
import { atr, rsi, ema } from '../edium/btc/indicators.mjs';
import { synthetic, productOk } from './helpers.mjs';

const M = 15 * 60e3, H = 3600e3;
// Hermetisch: de workflow zet EDIUM_BTC_START voor de echte meetreeks; cycle() leest die bij elke aanroep.
// Tests die een start nodig hebben zetten hem zelf (zie de cloud-test).
delete process.env.EDIUM_BTC_START;
const MON = Date.UTC(2026, 11, 6, 23); // maandag 7 dec 2026 00:00 Amsterdam

// Vlakke 15m-candles rond 40 000, met overschrijvingen per index.
function bars(n, over = {}, start = MON) {
  return Array.from({ length: n }, (_, i) => ({ t: start + i * M, o: 40000, h: 40010, l: 39990, c: 40000, v: 1, ...(over[i] ?? {}) }));
}
const sig = (o = {}) => ({ strategy: 'trend', version: 't', side: 'long', type: 'market', price: 40000, stop: 39000, target: 43000, atr: 1000, timeStopMs: 2 * 86400e3, reason: 'test', ...o });
// Signaal alleen op tijdstip `at` en alleen voor de trendstrategie.
const inject = (at, s = sig()) => (strategy, P, ctx) => (strategy === 'trend' && ctx.t === at ? { strategy, signal: s, reason: 'test' } : { strategy, signal: null, reason: 'wacht' });
function run(m15, at, s, opts = {}, cfg = config) {
  const S = newEngine(cfg);
  processBars(S, { m15, h1: aggregate(m15, M, H), d1: [] }, m15.at(-1).t + M, cfg, { startAt: m15[0].t, evaluate: inject(at, s), ...opts });
  return S;
}

// ---------- tijd ----------
test('weekgrens is maandag 00:00 Amsterdam, ook rond zomertijd', () => {
  for (const d of ['2026-03-29T12:00:00Z', '2026-03-30T12:00:00Z', '2026-10-25T12:00:00Z', '2026-10-26T01:00:00Z', '2026-12-20T09:00:00Z']) {
    const ws = weekStart(Date.parse(d)), p = localParts(ws);
    assert.equal(p.wd, 0, d); assert.equal(p.h, 0, d); assert.equal(p.min, 0, d);
    assert.ok(ws <= Date.parse(d) && Date.parse(d) < nextWeekStart(ws));
  }
  assert.equal(weekStart(Date.parse('2026-12-20T09:00:00Z')), MON + 7 * 86400e3, 'zondag 20 dec hoort bij week van maandag 14 dec');
  assert.equal(weekStart(Date.parse('2026-12-13T22:59:00Z')), MON, 'zondag 23:59 Amsterdam hoort nog bij week van 7 dec');
  assert.equal(dayStart(Date.parse('2026-12-07T22:30:00Z')), MON, '23:30 Amsterdam op 7 dec hoort bij 7 dec');
  assert.equal(dayStart(Date.parse('2026-12-07T23:30:00Z')), MON + 86400e3);
});

// ---------- indicatoren ----------
test('indicatoren: EMA/RSI/ATR geven null tijdens opwarming en kloppen op constante reeks', () => {
  const c = Array(30).fill(100);
  assert.equal(ema(c, 10)[8], null); assert.equal(ema(c, 10)[20], 100);
  assert.equal(rsi(c)[20], 100); // geen verlies -> 100
  const b = c.map((x, i) => ({ t: i, o: x, h: x + 1, l: x - 1, c: x, v: 1 }));
  assert.equal(atr(b)[12], null); assert.ok(Math.abs(atr(b)[29] - 2) < 1e-9);
});

// ---------- risico ----------
const book = (o = {}) => ({ startEq: 1000, cash: 1000, position: null, pending: null, dayLocked: false, weekLocked: false, pauseUntil: 0, ...o });
test('risico: order zonder SL of TP wordt geweigerd', () => {
  assert.match(checkSignal(sig({ stop: null }), book(), { t: 0, dataAgeMs: 0 }).reason, /stop-loss of take-profit ontbreekt/);
  assert.match(checkSignal(sig({ target: undefined }), book(), { t: 0, dataAgeMs: 0 }).reason, /ontbreekt/);
  assert.match(checkSignal(sig({ stop: 41000 }), book(), { t: 0, dataAgeMs: 0 }).reason, /verkeerde kant/);
});
test('risico: R:R na kosten, ATR-grenzen, verse data, open positie en limieten', () => {
  assert.match(checkSignal(sig({ target: 41500 }), book(), { t: 0, dataAgeMs: 0 }).reason, /R:R na kosten/);
  assert.match(checkSignal(sig({ stop: 39800 }), book(), { t: 0, dataAgeMs: 0 }).reason, /stop te krap/);
  assert.match(checkSignal(sig({ stop: 36000, target: 52000 }), book(), { t: 0, dataAgeMs: 0 }).reason, /stop te ruim/);
  assert.match(checkSignal(sig(), book(), { t: 0, dataAgeMs: 11 * 60e3 }).reason, /niet vers/);
  assert.match(checkSignal(sig(), book({ position: {} }), { t: 0, dataAgeMs: 0 }).reason, /al een positie/);
  assert.match(checkSignal(sig(), book({ dayLocked: true }), { t: 0, dataAgeMs: 0 }).reason, /dagverlies/);
  assert.match(checkSignal(sig(), book({ weekLocked: true }), { t: 0, dataAgeMs: 0 }).reason, /weekverlies/);
  assert.match(checkSignal(sig(), book({ pauseUntil: 10 }), { t: 5, dataAgeMs: 0 }).reason, /pauze/);
});
test('risico: positiegrootte = 1% van weekbegin gedeeld door risico per BTC, afgerond naar beneden', () => {
  const r = checkSignal(sig(), book(), { t: 0, dataAgeMs: 0 });
  assert.ok(r.ok);
  const rr = rewardRisk(sig());
  assert.ok(Math.abs(r.order.riskEur - 10) < 0.01, `risico ${r.order.riskEur}`);
  assert.ok(Math.abs(r.order.qty - Math.floor(10 / rr.risk * 1e8) / 1e8) < 1e-12);
  const small = checkSignal(sig(), book({ cash: 50 }), { t: 0, dataAgeMs: 0 });
  assert.ok(small.order.qty * 40000 <= 50, 'begrensd op beschikbaar saldo');
});

// ---------- engine: fills, SL/TP ----------
test('marktorder vult op open van volgende candle met slippage; TP alleen bij handel door het doel', () => {
  const at = MON + H, k = costModel(config);
  const m = bars(12, { 4: { o: 40000 }, 6: { h: 43000 }, 7: { h: 43001, c: 42900 } });
  const S = run(m, at);
  const t = S.books.trend.trades[0];
  assert.equal(t.entryT, MON + 4 * M);
  assert.ok(Math.abs(t.entry - 40000 * (1 + k.slip)) < 1e-6);
  assert.equal(t.exitT, MON + 7 * M, 'aanraken op 43000 vult niet, door 43000 heen wel');
  assert.equal(t.exit, 43000); assert.equal(t.why, 'Take-profit');
  const fees = t.entry * t.qty * config.fees.taker + 43000 * t.qty * config.fees.maker;
  assert.ok(Math.abs(t.net - ((43000 - t.entry) * t.qty - fees)) < 1e-6);
  assert.ok(t.stop > 0 && t.target > 0);
});
test('SL en TP in dezelfde candle: conservatief SL', () => {
  const S = run(bars(10, { 5: { h: 43500, l: 38900 } }), MON + H);
  const t = S.books.trend.trades[0];
  assert.match(t.why, /Stop-loss/); assert.ok(t.net < 0);
  assert.ok(Math.abs(t.exit - 39000 * (1 - costModel(config).slip)) < 1e-6);
});
test('koersgat onder de stop: uitstap tegen de (slechtere) openingskoers', () => {
  const S = run(bars(10, { 5: { o: 38000, h: 38100, l: 37900, c: 38000 } }), MON + H);
  const t = S.books.trend.trades[0];
  assert.match(t.why, /koersgat/);
  assert.ok(t.exit < 38000 && t.exit > 37900);
  assert.ok(t.net < -10, 'verlies kan groter zijn dan gepland risico bij een gat');
});
test('limietorder: aanraken vult niet, doorhandelen wel; vervalt na 2 candles', () => {
  const lim = sig({ type: 'limit', price: 39990 });
  const touch = run(bars(10), MON + H, lim); // laag = 39990 = limiet -> geen fill
  assert.equal(touch.books.trend.trades.length + (touch.books.trend.position ? 1 : 0), 0);
  assert.match(touch.books.trend.lastDecision.reason, /Limietorder niet gevuld|wacht/);
  const through = run(bars(10, { 5: { l: 39980 } }), MON + H, lim);
  assert.equal(through.books.trend.position.entry, 39990);
  assert.equal(through.books.trend.position.type, 'limit');
});
test('break-even: stop gaat na +1R omhoog en nooit omlaag; terugval sluit met winst vastgezet', () => {
  const up = { 5: { h: 41100, c: 41000 }, 6: { o: 41000, h: 41050, l: 40500, c: 40600 }, 7: { o: 40600, h: 40700, l: 40400, c: 40500 } };
  const open = run(bars(7, up), MON + H).books.trend.position;
  assert.ok(open.beMoved); assert.ok(open.stop > open.entry); assert.ok(open.stop > open.stop0);
  const t = run(bars(12, up), MON + H).books.trend.trades[0];
  assert.match(t.why, /winst vastgezet/); assert.ok(t.finalStop > t.stop);
  assert.ok(t.net >= -0.01, `na break-even geen verlies behalve afronding: ${t.net}`);
});
test('tijdstop sluit tegen open van de candle na verloop', () => {
  const S = run(bars(20), MON + H, sig({ timeStopMs: 2 * H }));
  assert.equal(S.books.trend.trades[0].why, 'Tijdstop');
  assert.equal(S.books.trend.trades[0].exitT, MON + 4 * M + 2 * H);
});

// ---------- engine: weken, benchmark, limieten, kill switch ----------
test('weekreset (modus close, gedrag 1.0.0): positie gesloten, archief gemaakt, alle boeken herstarten op € 1000', () => {
  const n = 7 * 96 + 8;
  const m = bars(n, Object.fromEntries(Array.from({ length: n }, (_, i) => [i, { c: 40000 + i, h: 40010 + i, o: 40000 + i - 1, l: 39990 + i - 1 }])));
  const S = run(m, MON + H, sig({ price: 40003, stop: 39003, target: 50000, timeStopMs: 30 * 86400e3 }), {}, { ...config, weekMode: 'close' });
  const w = S.weeks.trend[0];
  assert.equal(w.trades.at(-1).why, 'Weekafsluiting');
  assert.equal(S.books.trend.startEq, 1000); assert.equal(S.books.trend.cash, 1000);
  assert.equal(S.books.official.weekStart, MON + 7 * 86400e3);
  assert.ok(S.weeks.benchmark[0].pnl > 0, 'stijgende markt: kopen-en-houden wint');
  assert.equal(S.weeks.official.length, 1);
});
test('dagverlieslimiet blokkeert nieuwe instappen', () => {
  const S = newEngine(config);
  const m = bars(20);
  processBars(S, { m15: m, h1: aggregate(m, M, H), d1: [] }, m.at(-1).t + M, config, { startAt: m[0].t, evaluate: inject(-1) });
  S.books.trend.dayLocked = true;
  const m2 = bars(8, {}, m.at(-1).t + M);
  processBars(S, { m15: [...m, ...m2], h1: aggregate([...m, ...m2], M, H), d1: [] }, m2.at(-1).t + M, config, { evaluate: inject(MON + 24 * M) });
  assert.equal(S.books.trend.trades.length, 0);
  assert.ok(S.books.trend.refused.some(x => x.t === MON + 24 * M && /dagverlies/.test(x.reason)), 'signaal geweigerd met reden dagverlies');
});
test('kill switch sluit posities en blokkeert nieuwe instappen', () => {
  const S = run(bars(8), MON + H, sig({ timeStopMs: 30 * 86400e3 }));
  assert.ok(S.books.trend.position);
  const closed = halt(S, MON + 8 * M, 'test');
  assert.ok(closed.length >= 1); assert.equal(S.books.trend.position, null);
  assert.equal(snapshot(S).halted.reason, 'test');
});
test('deterministisch: in stukken verwerken = in één keer verwerken', () => {
  const D = synthetic({ days: 280, seed: 11 });
  const startAt = D.m15[0].t + 250 * 86400e3, end = D.m15.at(-1).t + M;
  const A = newEngine(config); processBars(A, D, end, config, { startAt });
  const B = newEngine(config);
  for (let t = startAt + 7 * H; t < end; t += 13 * H) processBars(B, D, t, config, { startAt });
  processBars(B, D, end, config, { startAt });
  assert.deepEqual(JSON.parse(JSON.stringify(B.weeks)), JSON.parse(JSON.stringify(A.weeks)));
  assert.deepEqual(JSON.parse(JSON.stringify(B.books.official.trades)), JSON.parse(JSON.stringify(A.books.official.trades)));
});
test('elke trade in een synthetische run heeft SL en TP; eigen rapport bevestigt dat', () => {
  const D = synthetic({ days: 300, seed: 3 });
  const S = newEngine(config); processBars(S, D, D.m15.at(-1).t + M, config, { startAt: D.m15[0].t + 230 * 86400e3 });
  const all = Object.values(S.weeks).flat().flatMap(w => w.trades);
  assert.ok(all.length > 0, 'er zijn trades');
  for (const t of all) assert.ok(t.stop > 0 && t.target > 0 && t.stop < t.entry * 1.01, t.id);
  const r = buildReport(S, 'week', D.m15.at(-1).t + M);
  assert.equal(r.json.btc.sl_tp_check.all_have_sl_tp, true);
  assert.match(r.markdown, /Afwijkingen/);
});
test('strategieën gebruiken geen toekomstige candles', () => {
  const D = synthetic({ days: 260, seed: 5 });
  const t = D.h1[240 * 24].t + H;
  const full = prepare(D), cut = prepare({ d1: D.d1.filter(x => x.t + 86400e3 <= t), h1: D.h1.filter(x => x.t + H <= t) });
  for (const s of ['trend', 'donchian', 'meanrev', 'squeeze']) {
    const a = evaluate(s, full, contextAt(full, t)), b = evaluate(s, cut, contextAt(cut, t));
    assert.equal(a.reason, b.reason, s); assert.deepEqual(a.signal, b.signal, s);
  }
});

// ---------- strategiekeuze ----------
const wk = (pnl, trades = 0, o = {}) => ({ pnl, pct: pnl / 1000, maxDdEur: Math.abs(Math.min(pnl, 0)) + 5, dailyReturns: [pnl / 7000, -0.001, pnl / 7000, 0.002, -0.0005, pnl / 7000, 0.001], weekLocked: false,
  trades: Array.from({ length: trades }, (_, i) => ({ net: i % 3 ? 5 : -3, fees: 1, r: 0.5 })), ...o });
test('wisselregel: challenger met genoeg bewijs wint; zonder bewijs blijft champion', () => {
  const S = { champion: 'trend', strategies: ['trend', 'donchian'], weeks: { benchmark: Array(26).fill(0).map(() => wk(1)), trend: Array(26).fill(0).map(() => wk(2, 1)), donchian: Array(26).fill(0).map(() => wk(30, 2)) } };
  assert.equal(selectChampion(S, { ...config, excludedFromChampion: [] }).champion, 'donchian');
  S.weeks.donchian = Array(3).fill(0).map(() => wk(30, 20));
  const r = selectChampion(S, { ...config, excludedFromChampion: [] });
  assert.equal(r.champion, 'trend'); assert.match(r.log.join(' '), /schaduwweken/);
});
test('degradatie: 4 weken onder kopen-en-houden en geen opvolger -> geen handel', () => {
  const S = { champion: 'trend', strategies: ['trend', 'donchian'], weeks: { benchmark: Array(4).fill(0).map(() => wk(50)), trend: Array(4).fill(0).map(() => wk(-5, 2)), donchian: [] } };
  assert.equal(selectChampion(S, config).champion, 'none');
});

// ---------- Coinbase ----------
test('bracket-orderbody: TP/SL hangen aan de instaporder, zonder size; weigert zonder SL/TP', () => {
  const b = bracketOrderBody({ clientOrderId: 'x1', qty: 0.0070097, type: 'limit', limitPrice: 40000, stop: 39000, target: 43000 });
  assert.deepEqual(b.attached_order_configuration, { trigger_bracket_gtc: { limit_price: '43000.00', stop_trigger_price: '39000.00' } });
  assert.equal(b.order_configuration.limit_limit_gtc.base_size, '0.00700970');
  assert.equal(b.order_configuration.limit_limit_gtc.post_only, true);
  assert.equal(b.side, 'BUY'); assert.equal(b.product_id, 'BTC-EUR');
  assert.throws(() => bracketOrderBody({ clientOrderId: 'x', qty: 1, type: 'market', stop: 0, target: 43000 }), /zonder stop-loss/);
  assert.ok(bracketOrderBody({ clientOrderId: 'm', qty: 0.001, type: 'market', stop: 1, target: 2 }).order_configuration.market_market_ioc);
});
test('JWT voor CDP-sleutel: ES256 en Ed25519 handtekeningen zijn geldig, uri zonder query', () => {
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = ec.privateKey.export({ type: 'sec1', format: 'pem' });
  const jwt = buildJwt('organizations/o/apiKeys/k', loadKey(pem), 'GET', '/api/v3/brokerage/accounts?limit=5', 1.8e12);
  const [h, p, s] = jwt.split('.');
  const payload = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(payload.uri, 'GET api.coinbase.com/api/v3/brokerage/accounts'); assert.equal(payload.iss, 'cdp');
  assert.equal(payload.exp - payload.nbf, 120);
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  const ed = generateKeyPairSync('ed25519');
  const seed = ed.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
  const raw = Buffer.concat([seed, ed.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)]).toString('base64');
  const j2 = buildJwt('kid', loadKey(raw), 'POST', '/api/v3/brokerage/orders').split('.');
  assert.equal(JSON.parse(Buffer.from(j2[0], 'base64url')).alg, 'EdDSA');
  assert.ok(verify(null, Buffer.from(`${j2[0]}.${j2[1]}`), ed.publicKey, Buffer.from(j2[2], 'base64url')));
});
test('client: candles in pagina\'s van maximaal 300, en opnieuw proberen na 429', async () => {
  const calls = []; let first = true;
  const fetchImpl = async url => {
    calls.push(url);
    if (first) { first = false; return new Response('{}', { status: 429 }); }
    const u = new URL(url), a = +u.searchParams.get('start'), b = +u.searchParams.get('end');
    const candles = []; for (let t = a; t < b; t += 3600) candles.push({ start: String(t), open: '1', high: '2', low: '0.5', close: '1.5', volume: '3' });
    return new Response(JSON.stringify({ candles }), { status: 200 });
  };
  const c = new CoinbaseClient({ fetchImpl, keyName: null });
  const out = await c.candles('h1', 0, 700 * 3600e3);
  assert.equal(out.length, 700); assert.ok(calls.length >= 4);
  assert.ok(calls.every(u => u.includes('/market/products/BTC-EUR/candles') && u.includes('granularity=ONE_HOUR')));
});

// ---------- live geblokkeerd ----------
test('live is standaard geblokkeerd; alle drie de sloten nodig', () => {
  const dir = mkdtempSync(join(tmpdir(), 'btc-'));
  const f = join(dir, 'live-approval.json');
  let l = liveLocks({ cfg: config, env: {}, approvalFile: f });
  assert.equal(l.allowed, false); assert.equal(l.closed.length, 3);
  writeFileSync(f, JSON.stringify({ approvedBy: 'eigenaar', approvedAt: new Date().toISOString(), maxOrderEur: 100 }));
  l = liveLocks({ cfg: { ...config, mode: 'live' }, env: { EDIUM_BTC_LIVE: 'JA-ECHT-GELD' }, approvalFile: f });
  assert.equal(l.allowed, true);
  writeFileSync(f, JSON.stringify({ approvedBy: 'eigenaar', approvedAt: '2026-01-01T00:00:00Z', maxOrderEur: 100 }));
  assert.equal(liveLocks({ cfg: { ...config, mode: 'live' }, env: { EDIUM_BTC_LIVE: 'JA-ECHT-GELD' }, approvalFile: f, now: Date.parse('2026-12-20') }).allowed, false, 'verlopen goedkeuring');
});
test('live-broker: transfer-recht stopt; zonder sloten geen order; met sloten precies één preview + één order', async () => {
  const mk = perms => ({ calls: [], async keyPermissions() { return perms; },
    async previewOrder(b) { this.calls.push(['preview', b.client_order_id]); return { errs: [] }; },
    async createOrder(b) { this.calls.push(['create', b.client_order_id]); return { success: true, success_response: { order_id: 'o1' } }; } });
  await assert.rejects(new CoinbaseBroker({ client: mk({ can_view: true, can_trade: true, can_transfer: true }), cfg: config }).startupChecks(), /transfer/);
  const order = { qty: 0.002, price: 40000, stop: 39000, target: 43000, type: 'limit' };
  const c1 = mk({ can_view: true, can_trade: true, can_transfer: false });
  const b1 = new CoinbaseBroker({ client: c1, cfg: config, env: {}, approvalFile: '/bestaat/niet' });
  await b1.startupChecks();
  await assert.rejects(b1.place(order, 'id-1'), /Live geblokkeerd/);
  assert.equal(c1.calls.length, 0);
  const dir = mkdtempSync(join(tmpdir(), 'btc-')), f = join(dir, 'a.json');
  writeFileSync(f, JSON.stringify({ approvedBy: 'eigenaar', approvedAt: new Date().toISOString(), maxOrderEur: 100 }));
  const c2 = mk({ can_view: true, can_trade: true, can_transfer: false });
  const b2 = new CoinbaseBroker({ client: c2, cfg: { ...config, mode: 'live' }, env: { EDIUM_BTC_LIVE: 'JA-ECHT-GELD' }, approvalFile: f });
  await b2.startupChecks();
  await b2.place(order, 'id-2');
  assert.deepEqual(c2.calls, [['preview', 'id-2'], ['create', 'id-2']]);
  await assert.rejects(b2.place({ ...order, qty: 0.01 }, 'id-3'), /boven goedgekeurd maximum/);
});

// ---------- runner en server (volledige keten met nep-Coinbase) ----------
function fakeClient(D) {
  return { hasKey: false,
    async product() { return productOk({ baseMinSize: 1e-6 }); },   // MARKTEN-02: volledige respons (fixture, geen gedragswijziging)
    async candles(span, a, b) { return D[span].filter(x => x.t >= a && x.t <= b); } };
}
test('keten: nep-koers -> cyclus -> opslag -> rapport -> status; STOP-bestand blokkeert', async () => {
  const D = synthetic({ days: 330, seed: 9 }), now = D.m15.at(-1).t + M + 60e3;
  const home = mkdtempSync(join(tmpdir(), 'btc-home-'));
  const P = { home, data: join(home, 'data', 'btc'), db: join(home, 'data', 'btc', 'btc.sqlite'), reports: join(home, 'data', 'btc', 'reports'),
    status: join(home, 'data', 'btc', 'status.json'), stop: join(home, 'data', 'btc', 'STOP'), approval: join(home, 'data', 'btc', 'live-approval.json') };
  const st = await cycle({ P, client: fakeClient(D), now, log: () => {} });
  assert.equal(st.ok, true); assert.equal(st.dataStale, false);
  assert.equal(st.snapshot.books.official.startEq, 1000);
  assert.ok(existsSync(join(P.reports, 'laatste', 'btc-week.json')) && existsSync(join(P.reports, 'laatste', 'btc-dag.md')));
  const week = JSON.parse(readFileSync(join(P.reports, 'laatste', 'btc-week.json'), 'utf8'));
  assert.equal(week.btc.mode, 'paper'); assert.equal(week.btc.product, 'BTC-EUR');
  // tweede cyclus zonder nieuwe data verwerkt niets dubbel
  const st2 = await cycle({ P, client: fakeClient(D), now: now + 30e3, log: () => {} });
  assert.equal(st2.newBars, 0);
  mkdirSync(P.data, { recursive: true }); writeFileSync(P.stop, 'x');
  const st3 = await cycle({ P, client: fakeClient(D), now: now + 60e3, log: () => {} });
  assert.equal(st3.snapshot.halted.reason, 'STOP-bestand gevonden');
  // verouderde data wordt gemeld
  const st4 = await cycle({ P, client: fakeClient(D), now: now + 3 * H, log: () => {} });
  assert.equal(st4.dataStale, true);
});
test('cyclus weigert live-modus in deze kandidaat', async () => {
  await assert.rejects(cycle({ cfg: { ...config, mode: 'live' }, client: fakeClient(synthetic({ days: 5 })), log: () => {} }), /alleen paper/);
});

// ---------- versie 1.1.0 ----------
test('carry: positie loopt door over de weekgrens; nieuwe week start exact op € 1000 zonder trade', () => {
  const n = 7 * 96 + 8;
  const m = bars(n, Object.fromEntries(Array.from({ length: n }, (_, i) => [i, { c: 40000 + i, h: 40010 + i, o: 40000 + i - 1, l: 39990 + i - 1 }])));
  const cfg = { ...config, weekMode: 'carry' }, S = newEngine(cfg);
  processBars(S, { m15: m, h1: aggregate(m, M, H), d1: [] }, m.at(-1).t + M, cfg, { startAt: m[0].t, evaluate: inject(MON + H, sig({ price: 40003, stop: 39003, target: 50000, timeStopMs: 30 * 86400e3 })) });
  assert.equal(S.weeks.trend[0].trades.length, 0, 'geen gedwongen weekafsluiting');
  assert.ok(S.weeks.trend[0].pnl > 0, 'week 1 toont het ongerealiseerde resultaat');
  const p = S.books.trend.position;
  assert.ok(p && p.carriedFrom === MON, 'positie doorgeschoven');
  const k = costModel(cfg), firstEq = S.books.trend.curve[0][1];
  assert.ok(Math.abs(S.books.trend.cash + p.qty * m[7 * 96].c * (1 - cfg.fees.taker - k.slip) - firstEq) < 1, `week 2 start rond € 1000: ${firstEq}`);
  assert.ok(p.stop === 39003 && p.target === 50000, 'SL en TP blijven staan');
});
test('benchmark betaalt geen wekelijkse kosten meer (één aankoop)', () => {
  const n = 14 * 96 + 4, m = bars(n);
  const S = run(m, -1);
  const w = S.weeks.benchmark;
  assert.equal(w.length, 2);
  assert.ok(Math.abs(w[1].pnl) < 0.01, `vlakke markt, week 2 zonder kosten: ${w[1].pnl}`);
  assert.ok(w[0].pnl < -4, 'alleen de eerste week draagt de aankoopkosten');
});
test('uitgesloten strategie kan geen champion worden, ook niet met goede cijfers', () => {
  const S = { champion: 'trend', strategies: ['trend', 'donchian'], weeks: { benchmark: Array(26).fill(0).map(() => wk(1)), trend: Array(26).fill(0).map(() => wk(2, 1)), donchian: Array(26).fill(0).map(() => wk(30, 2)) } };
  const r = selectChampion(S, { ...config, excludedFromChampion: ['donchian'] });
  assert.equal(r.champion, 'trend'); assert.match(r.log.join(' '), /uitgesloten/);
});

// ---------- futures-modus (BTC-OPT-03) ----------
const FUT = futuresConfig(config);
const shortSig = (o = {}) => ({ strategy: 'trend', version: 't', side: 'short', type: 'market', price: 40000, stop: 41000, target: 37000, atr: 1000, timeStopMs: 2 * 86400e3, reason: 'test', ...o });
test('futures: short met TP alleen bij handel door het doel; winst = (instap − uitstap) × hoeveelheid − kosten − funding', () => {
  const S = run(bars(12, { 9: { l: 36999, c: 37100 } }), MON + H, shortSig(), {}, FUT);
  const t = S.books.trend.trades[0];
  assert.equal(t.side, 'short'); assert.equal(t.why, 'Take-profit'); assert.equal(t.exit, 37000);
  const fees = t.entry * t.qty * FUT.fees.taker + 37000 * t.qty * FUT.fees.maker;
  assert.ok(Math.abs(t.net - ((t.entry - 37000) * t.qty - fees - t.funding)) < 1e-6);
  assert.ok(t.funding > 0, 'funding betaald');
  assert.ok(Math.abs(t.qty * 100 - Math.round(t.qty * 100)) < 1e-9, 'hele contracten');
});
test('futures: short stop-loss en koersgat omhoog', () => {
  const a = run(bars(10, { 5: { h: 41200 } }), MON + H, shortSig(), {}, FUT).books.trend.trades[0];
  assert.match(a.why, /Stop-loss/); assert.ok(a.net < 0);
  const g = run(bars(10, { 5: { o: 42000, h: 42100, l: 41900, c: 42000 } }), MON + H, shortSig(), {}, FUT).books.trend.trades[0];
  assert.match(g.why, /koersgat/); assert.ok(g.exit > 42000);
});
test('futures: positiegrootte 2% risico, nooit boven 4x hefboom, en geweigerd onder 1 contract', () => {
  const ok = checkSignal(shortSig(), book(), { t: 0, dataAgeMs: 0 }, FUT);
  assert.ok(ok.ok); assert.ok(ok.order.riskEur <= 20 + 1e-9); assert.ok(ok.order.leverage <= 4 + 1e-9);
  const normal = checkSignal(shortSig({ stop: 40600, target: 38000, atr: 1000 }), book(), { t: 0, dataAgeMs: 0 }, FUT);
  assert.ok(normal.ok && normal.order.leverage < 1, 'bij normale stop bindt het risicobudget, niet de hefboom');
  const tight = checkSignal(shortSig({ stop: 40100, target: 39000, atr: 150 }), book(), { t: 0, dataAgeMs: 0 }, FUT);
  assert.ok(tight.ok); assert.ok(Math.abs(tight.order.qty - 0.1) < 1e-9, `krappe stop: hefboomgrens 4x begrenst (${tight.order.qty})`);
  assert.ok(tight.order.riskEur < 20);
  const wide = checkSignal(shortSig({ stop: 42900, target: 31000, atr: 1000 }), book(), { t: 0, dataAgeMs: 0 }, FUT);
  assert.match(wide.reason, /1 contract/);
  assert.match(checkSignal(shortSig(), book(), { t: 0, dataAgeMs: 0 }, config).reason, /alleen in futures/);
  assert.throws(() => assertConfig({ ...FUT, futures: { ...FUT.futures, maxLeverage: 5 } }), /4x/);
});
test('futures: liquidatie als de marge onder de onderhoudsmarge zakt (bij extreme koerssprong)', () => {
  const cfg = { ...FUT, futures: { ...FUT.futures, maintenance: 5 } }; // kunstmatig hoog om liquidatie te forceren
  const S = run(bars(8, { 5: { h: 40300 } }), MON + H, shortSig({ stop: 41500, target: 35000 }), {}, cfg);
  assert.equal(S.books.trend.trades[0].why, 'LIQUIDATIE');
});
test('futures: carry over de weekgrens houdt de short open en schaalt naar € 1000', () => {
  const n = 7 * 96 + 8, m = bars(n, Object.fromEntries(Array.from({ length: n }, (_, i) => [i, { c: 40000 - i, o: 40000 - i + 1, h: 40010 - i + 1, l: 39990 - i }])));
  const S = run(m, MON + H, shortSig({ price: 39997, stop: 40997, target: 30000, timeStopMs: 30 * 86400e3 }), {}, { ...FUT, weekMode: 'carry' });
  assert.ok(S.books.trend.position && S.books.trend.position.d === -1);
  assert.ok(S.weeks.trend[0].pnl > 0, 'dalende markt: short wint in week 1');
});

test('futures-orderbody: SELL voor short, hele contracten, bracket verplicht', () => {
  const b = futuresBracketOrderBody({ clientOrderId: 'f1', side: 'short', contracts: 2, type: 'limit', limitPrice: 50000, stop: 51000, target: 46000 });
  assert.equal(b.side, 'SELL'); assert.equal(b.product_id, 'BIP-20DEC30-CDE');
  assert.equal(b.order_configuration.limit_limit_gtc.base_size, '2');
  assert.deepEqual(b.attached_order_configuration.trigger_bracket_gtc, { limit_price: '46000.00', stop_trigger_price: '51000.00' });
  assert.throws(() => futuresBracketOrderBody({ clientOrderId: 'f', side: 'short', contracts: 1.5, type: 'market', stop: 1, target: 2 }), /geheel getal/);
  assert.throws(() => futuresBracketOrderBody({ clientOrderId: 'f', side: 'long', contracts: 1, type: 'limit', limitPrice: 50000, stop: 51000, target: 52000 }), /verkeerde kant/);
  assert.throws(() => futuresBracketOrderBody({ clientOrderId: 'f', side: 'long', contracts: 1, type: 'market', stop: 0, target: 2 }), /zonder stop-loss/);
});

test('cloud: EDIUM_BTC_START rekent de eerste meetreeks door vanaf de startdatum; daarna normaal verder', async () => {
  const D = synthetic({ days: 330, seed: 9 }), end = D.m15.at(-1).t + M, now = end + 60e3;
  const home = mkdtempSync(join(tmpdir(), 'btc-start-'));
  const P = { home, data: join(home, 'data', 'btc'), db: join(home, 'data', 'btc', 'btc.sqlite'), reports: join(home, 'data', 'btc', 'reports'),
    status: join(home, 'data', 'btc', 'status.json'), stop: join(home, 'data', 'btc', 'STOP'), approval: join(home, 'data', 'btc', 'a.json') };
  const start = weekStart(end - 9 * 86400e3);
  process.env.EDIUM_BTC_START = new Date(start).toISOString();
  try {
    const st = await cycle({ P, cfg: futuresConfig(config), client: fakeClient(D), now, log: () => {} });
    assert.equal(st.ok, true);
    assert.ok(st.newBars >= (end - start) / M - 1, `teruggerekend vanaf start: ${st.newBars} candles`);
    assert.equal(st.archive.length, Math.round((weekStart(end) - start) / (7 * 86400e3)), 'afgesloten weken sinds de start');
    assert.equal(st.archive[0].partial, false, 'start op maandag: volle eerste week');
    const st2 = await cycle({ P, cfg: futuresConfig(config), client: fakeClient(D), now: now + 60e3, log: () => {} });
    assert.equal(st2.newBars, 0, 'tweede run: niets dubbel');
  } finally { delete process.env.EDIUM_BTC_START; }
});

test('CoinbaseClient: product() blijft een methode als het product is opgegeven', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return { ok: true, status: 200, text: async () => JSON.stringify({ price: '90000', base_increment: '0.00000001', quote_increment: '0.01', base_min_size: '0.000001', status: 'online', trading_disabled: false }) }; };
  const c = new CoinbaseClient({ fetchImpl, keyName: null, product: 'BTC-EUR' });
  const p = await c.product();
  assert.equal(p.status, 'online');
  assert.equal(p.quoteIncrement, 0.01);
  assert.match(calls[0], /\/market\/products\/BTC-EUR$/);
});

test('runner: verouderd = ontbrekende candle, niet het tijdstip van de run', async () => {
  const D = synthetic({ days: 330, seed: 4 }), close = D.m15.at(-1).t + M;
  const mk = () => { const home = mkdtempSync(join(tmpdir(), 'btc-age-'));
    return { home, data: join(home, 'data', 'btc'), db: join(home, 'data', 'btc', 'btc.sqlite'), reports: join(home, 'data', 'btc', 'reports'),
      status: join(home, 'data', 'btc', 'status.json'), stop: join(home, 'data', 'btc', 'STOP'), approval: join(home, 'data', 'btc', 'live-approval.json') }; };
  // run 12 min na sluiting van de laatste candle (de volgende is nog niet klaar): vers
  assert.equal((await cycle({ P: mk(), client: fakeClient(D), now: close + 12 * 60e3, log: () => {} })).dataStale, false);
  // late run, 27 min na sluiting: de candle daarna had er nog onderweg mogen zijn -> nog vers
  assert.equal((await cycle({ P: mk(), client: fakeClient(D), now: close + 27 * 60e3, log: () => {} })).dataStale, false);
  // 31 min na sluiting: er ontbreekt een volledige candle -> verouderd. Een nog niet gestarte reeks start dan niet
  // (MARKTEN-01: verwerking wacht op een bevestigde bron); de status meldt het wel.
  const P3 = mk();
  await assert.rejects(cycle({ P: P3, client: fakeClient(D), now: close + 31 * 60e3, log: () => {} }), /nog niet gestart/);
  assert.equal(JSON.parse(readFileSync(P3.status, 'utf8')).dataStale, true);
});
