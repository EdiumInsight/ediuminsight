// MARKTEN-01 · continuïteit van de papertraining. Uitsluitend synthetische fixtures en tijdelijke databases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, futuresConfig } from '../edium/btc/config.mjs';
import { weekStart } from '../edium/btc/time.mjs';
import { cycle } from '../edium/btc/run.mjs';
import { BtcStore } from '../edium/btc/store.mjs';
import { synthetic, productOk } from './helpers.mjs';

const M = 15 * 60e3, H = 3600e3, D = 86400e3;
const cfg = futuresConfig(config);
const D9 = synthetic({ days: 330, seed: 9 });
const END = D9.m15.at(-1).t + M;
const START = weekStart(END - 9 * D);

function home() {
  const h = mkdtempSync(join(tmpdir(), 'btc-cont-')), d = join(h, 'data', 'btc');
  return { home: h, data: d, db: join(d, 'btc.sqlite'), reports: join(d, 'reports'), status: join(d, 'status.json'), stop: join(d, 'STOP'), approval: join(d, 'a.json') };
}
// Nep-Coinbase: levert alleen wat op `now` bestaat; productstatus en uitval per aanroep instelbaar.
function client(data, state = {}) {
  return {
    hasKey: false,
    async product() { if (state.productDown) throw new Error('netwerk'); return productOk(state.offline ? { status: 'offline', tradingDisabled: true } : {}); },
    async candles(span, a, b) { if (state.marketDown) throw new Error('netwerk'); return data[span].filter(x => x.t >= a && x.t <= b && !(state.hole && x.t >= state.hole[0] && x.t < state.hole[1])); },
  };
}
async function run(P, now, state = {}, data = D9) {
  process.env.EDIUM_BTC_START = new Date(START).toISOString();
  try { return await cycle({ P, cfg, client: client(data, state), now, log: () => {} }); }
  finally { delete process.env.EDIUM_BTC_START; }
}
// Inhoudelijke toestand, zonder looptijd-velden (wanneer een run toevallig plaatsvond).
function core(P) {
  const st = new BtcStore(P.db), S = st.load(); st.close();
  return { lastT: S.lastT, lastClose: S.lastClose, gaps: S.gaps, champion: S.champion, halted: S.halted && { reason: S.halted.reason },
    books: Object.fromEntries(Object.entries(S.books).map(([k, b]) => [k, { cash: +b.cash.toFixed(6), qty: b.qty, position: b.position, pending: b.pending,
      trades: b.trades.map(t => JSON.stringify(t)), weekLocked: b.weekLocked, dayLocked: b.dayLocked }])),
    weeks: JSON.stringify(S.weeks) };
}

// Referentie: elke 15 minuten een run, zonder onderbreking.
const T0 = START + 2 * D;
async function reference(until = END + 60e3) {
  const P = home();
  for (let t = T0; t <= until; t += M) await run(P, t + 60e3);
  return P;
}
let REF;
test.before(async () => { REF = core(await reference()); });

test('na een onderbreking van dagen: identiek aan ononderbroken verwerking', async () => {
  const P = home();
  await run(P, T0 + 60e3);
  const st = await run(P, END + 60e3);           // eerste run na de uitval verwerkt alle gesloten candles
  assert.equal(st.ok, true);
  assert.deepEqual(core(P), REF);
  const again = await run(P, END + 90e3);        // herhaling verwerkt niets dubbel
  assert.equal(again.newBars, 0);
  assert.deepEqual(core(P), REF);
  const archived = Object.values(JSON.parse(REF.weeks)).flat().reduce((a, w) => a + w.trades.length, 0);
  assert.ok(archived > 0, `fixture bevat trades (${archived})`);
});

test('herstart midden in een open simulatiepositie: positie blijft, afwikkeling gelijk', async () => {
  const P = home();
  let t = T0, open = null;
  for (; t <= END && !open; t += M) {                // zoek een moment met een open positie in enig boek
    await run(P, t + 60e3);
    const c = core(P); open = Object.entries(c.books).find(([, b]) => b.position && b.qty !== 0);
  }
  assert.ok(open, 'fixture opent een positie');
  const [id, before] = open;
  const after = core(P).books[id];                    // nieuwe procesinstantie = nieuwe store.load()
  assert.deepEqual(after.position, before.position);
  await run(P, t + 6 * H);                            // uitval van zes uur, daarna doorgaan
  await run(P, END + 60e3);
  assert.deepEqual(core(P), REF);
});

test('productstatus offline of productinfo onbereikbaar na uitval: geen verlies van beslissingen', async () => {
  for (const state of [{ offline: true }, { productDown: true }]) {
    const P = home();
    await run(P, T0 + 60e3);
    const blocked = await run(P, END + 60e3, state);  // eerste run na uitval: product niet bevestigd
    assert.equal(blocked.ok, false);
    await run(P, END + 120e3);                         // volgende run: product weer online
    assert.deepEqual(core(P), REF, JSON.stringify(state));
  }
});

test('koersbron onbereikbaar: geen toestandswijziging, daarna inhalen', async () => {
  const P = home();
  await run(P, T0 + 60e3);
  const before = core(P);
  await assert.rejects(run(P, T0 + 5 * H, { marketDown: true }));
  assert.deepEqual(core(P), before);
  await run(P, END + 60e3);
  assert.deepEqual(core(P), REF);
});

test('gat in de bron: geen verzonnen fills, gat geteld, zelfde uitkomst ongeacht runmoment', async () => {
  const hole = [START + 4 * D + 16 * H + M, START + 4 * D + 18 * H];   // 7 kwartieren, zoals 19-12 16:15–18:00 UTC
  const data = { m15: D9.m15.filter(x => !(x.t >= hole[0] && x.t < hole[1])), h1: D9.h1.filter(x => !(x.t >= hole[0] + H - M && x.t < hole[1])), d1: D9.d1 };
  // MARKTEN-03: zoals Coinbase op 19-12 ontbreekt alleen de uurcandle van 17:00; die van 16:00 bestaat (kwartier 16:00 is er).
  // Een ontbrekende H1 met aanwezige kwartieren is onvolledige invoer (history.test.mjs), geen gat in de bron.
  const A = home(), B = home();
  for (let t = T0; t <= END; t += M) await run(A, t + 60e3, {}, data);
  await run(B, T0 + 60e3, {}, data); await run(B, END + 60e3, {}, data);
  const a = core(A), b = core(B);
  assert.equal(a.gaps, 7);
  assert.deepEqual(a, b);
  for (const bk of Object.values(a.books)) for (const s of bk.trades) {
    const tr = JSON.parse(s);
    for (const k of ['entryT', 'exitT']) if (tr[k] != null) assert.ok(!(tr[k] >= hole[0] && tr[k] < hole[1]), `geen fill in het gat (${k})`);
  }
});

test('STOP tijdens uitval: posities dicht bij eerste run, geen instappen, hervatten idempotent', async () => {
  const P = home();
  await run(P, T0 + 60e3);
  mkdirSync(P.data, { recursive: true }); writeFileSync(P.stop, 'x');
  const s1 = await run(P, END + 60e3);
  assert.equal(s1.snapshot.halted.reason, 'STOP-bestand gevonden');
  for (const b of Object.values(core(P).books)) if (b.position) assert.equal(b.qty, 0);
  const s2 = await run(P, END + 90e3);
  assert.equal(s2.newBars, 0); assert.equal(s2.snapshot.halted.reason, 'STOP-bestand gevonden');
  rmSync(P.stop);
  const s3 = await run(P, END + 120e3);
  assert.equal(s3.snapshot.halted, null);
});

test('status: laatste bevestigde meting blijft staan bij een mislukte run', async () => {
  const P = home();
  const ok = await run(P, T0 + 60e3);
  assert.equal(ok.lastConfirmedClose, ok.lastCandleClose);
  const bad = await run(P, T0 + 2 * H, { offline: true });
  assert.equal(bad.ok, false);
  assert.equal(bad.lastConfirmedClose, ok.lastConfirmedClose);
  assert.equal(bad.lastConfirmedRun, ok.lastConfirmedRun);
});
