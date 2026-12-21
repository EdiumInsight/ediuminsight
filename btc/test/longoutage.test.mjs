// MARKTEN-02 · langdurige data-uitval. Onderbrekingen van 1 uur tot meer dan 60 dagen versus een doorlopende referentie
// (één run per uur). Vergelijkt indicatoren, beslissingen, open en gesloten posities, verwerkte candles, weekovergangen,
// portefeuille, gebeurtenissen en datagaten. Synthetische data, tijdelijke databases, geen netwerk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { config, futuresConfig } from '../edium/btc/config.mjs';
import { weekStart } from '../edium/btc/time.mjs';
import { cycle, HORIZON } from '../edium/btc/run.mjs';
import { BtcStore } from '../edium/btc/store.mjs';
import { prepare } from '../edium/btc/strategies.mjs';
import { synthetic, productOk } from './helpers.mjs';

const M = 15 * 60e3, H = 3600e3, D = 86400e3;
const cfg = futuresConfig(config);
const DATA = synthetic({ days: 330, seed: 9 });
const END = DATA.m15.at(-1).t + M;
const START = weekStart(END - 75 * D), T0 = START + 2 * D;
delete process.env.EDIUM_BTC_START;

const GAPS = { '1 uur': H, '24 uur': D, '7 dagen': 7 * D, '14 dagen': 14 * D, '30 dagen': 30 * D, '45 dagen': 45 * D,
  '46 dagen': 46 * D, '59 dagen': 59 * D, '60 dagen': 60 * D };

function home() {
  const h = mkdtempSync(join(tmpdir(), 'btc-long-')), d = join(h, 'data', 'btc');
  return { home: h, data: d, db: join(d, 'btc.sqlite'), reports: join(d, 'reports'), status: join(d, 'status.json'), stop: join(d, 'STOP'), approval: join(d, 'a.json') };
}
const client = { hasKey: false, async product() { return productOk(); }, async candles(span, a, b) { return DATA[span].filter(x => x.t >= a && x.t <= b); } };
async function run(P, now, withStart = false) {
  if (withStart) process.env.EDIUM_BTC_START = new Date(START).toISOString();
  try { return await cycle({ P, cfg, client, now, log: () => {} }); } finally { delete process.env.EDIUM_BTC_START; }
}
const digest = x => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
// Volledige inhoudelijke toestand + indicatoren + gebeurtenissen (zonder looptijdvelden zoals 'at').
function measure(P) {
  const st = new BtcStore(P.db);
  try {
    const S = st.load();
    const h1 = st.candles('h1', S.h1From), d1 = st.candles('d1', 0), Pp = prepare({ d1, h1 });
    const tail = a => a.slice(-1500);
    const ind = Object.fromEntries(['h4ema20', 'h4ema50', 'h4atr', 'h1atr', 'h1rsi', 'h1adx', 'h1bwPct', 'h1atrPct', 'd1ema200'].map(k => [k, digest(tail(Pp[k]))]));
    const ev = st.db.prepare('SELECT type, payload FROM events ORDER BY id').all().map(r => r.type + ':' + r.payload);
    const books = Object.fromEntries(Object.entries(S.books).map(([k, b]) => [k, { cash: b.cash, qty: b.qty, position: b.position, pending: b.pending,
      trades: b.trades, decision: b.lastDecision && { action: b.lastDecision.action, t: b.lastDecision.t, reason: b.lastDecision.reason }, weekStart: b.weekStart }]));
    return { lastT: S.lastT, lastClose: S.lastClose, gaps: S.gaps, h1From: S.h1From, champion: S.champion,
      books: digest(books), openPositions: Object.values(S.books).filter(b => b.position).length,
      closed: Object.values(S.books).reduce((a, b) => a + b.trades.length, 0) + Object.values(S.weeks).flat().reduce((a, w) => a + w.trades.length, 0),
      weeks: digest(S.weeks), weekCount: Object.values(S.weeks).flat().length, ind, events: digest(ev), eventCount: ev.length };
  } finally { st.close(); }
}

const REF = {};
test.before(async () => {
  const P = home();
  await run(P, T0, true);
  const want = new Set(Object.values(GAPS).map(g => T0 + g));
  for (let t = T0 + H; t <= T0 + 61 * D; t += H) { await run(P, t); if (want.has(t)) REF[t] = measure(P); }
  REF.final = measure(P);
});

for (const [name, gap] of Object.entries(GAPS)) {
  test(`onderbreking ${name}: identiek aan doorlopende referentie`, async () => {
    const P = home();
    await run(P, T0, true);
    const st = await run(P, T0 + gap);                    // bestaande database, geen startdatum meer opgegeven
    assert.equal(st.ok, true, st.errors?.join('; '));
    const got = measure(P), ref = REF[T0 + gap];
    assert.deepEqual(got.ind, ref.ind, 'indicatoren');
    assert.deepEqual(got, ref, 'toestand, beslissingen, posities, weken, gebeurtenissen');
    const again = await run(P, T0 + gap + 1000);
    assert.equal(again.newBars, 0, 'geen dubbele verwerking');
    assert.deepEqual(measure(P), ref);
  });
}

test('onderbreking > 60 dagen: expliciet geblokkeerd, niets gereconstrueerd, STOP blijft werken', async () => {
  const P = home();
  await run(P, T0, true);
  const before = measure(P);
  for (const extra of [M, H, 5 * D]) {
    const st = await run(P, T0 + HORIZON + extra);
    assert.equal(st.ok, false); assert.equal(st.deferred, true); assert.equal(st.newBars, 0);
    assert.ok(st.catchupLimit && st.catchupLimit.limitDays === 60, 'grens expliciet in status');
    assert.match(st.errors.join(' '), /Inhaalgrens overschreden.*nieuwe beslissingen geblokkeerd/);
    assert.deepEqual(measure(P), before, 'geen verzonnen data of transacties');
  }
  mkdirSync(P.data, { recursive: true }); writeFileSync(P.stop, 'x');
  const s = await run(P, T0 + HORIZON + 6 * D);
  assert.equal(s.snapshot.halted.reason, 'STOP-bestand gevonden');
});

test('bestaande reeks van vóór MARKTEN-02 (geen ankertijd, uurhistorie 45 d): eenmalig aangevuld, daarna gelijk aan referentie', async () => {
  const P = home();
  await run(P, T0, true);
  const st = new BtcStore(P.db);
  const S = st.load(); delete S.h1From; st.save(S, [], T0);
  st.db.prepare("DELETE FROM candles WHERE span='h1' AND t < ?").run(START - 45 * D);   // zoals 3d88847 ophaalde
  st.close();
  await run(P, T0 + 7 * D);
  const got = measure(P);
  assert.equal(got.h1From, START - 60 * D);
  assert.deepEqual(got, REF[T0 + 7 * D]);
});

test('fixture is inhoudelijk: referentie bevat gesloten trades, gebeurtenissen en weekovergangen', () => {
  assert.ok(REF.final.closed > 0, `gesloten trades: ${REF.final.closed}`);
  assert.ok(REF.final.eventCount > 0, `gebeurtenissen: ${REF.final.eventCount}`);
  assert.ok(REF.final.weekCount >= 6 * 8, `afgesloten boekweken: ${REF.final.weekCount}`);
  process.stdout.write(`# referentie: ${REF.final.closed} gesloten trades, ${REF.final.eventCount} gebeurtenissen, ${REF.final.weekCount} boekweken, ${REF.final.openPositions} open\n`);
});
