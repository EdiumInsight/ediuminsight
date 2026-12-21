// MARKTEN-03 · volledigheid H1/H4/D1-historie vóór afhankelijke beslissingen. Synthetische data, nep-Coinbase,
// tijdelijke database per test; geen netwerk. Herstelde toestand wordt vergeleken met een ononderbroken referentie.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, futuresConfig } from '../edium/btc/config.mjs';
import { weekStart } from '../edium/btc/time.mjs';
import { cycle } from '../edium/btc/run.mjs';
import { BtcStore } from '../edium/btc/store.mjs';
import { checkHistory } from '../edium/btc/history.mjs';
import { synthetic, productOk } from './helpers.mjs';

const M = 15 * 60e3, H = 3600e3, D = 86400e3, cfg = futuresConfig(config);
const DATA = synthetic({ days: 330, seed: 9 }), END = DATA.m15.at(-1).t + M;
const START = weekStart(END - 30 * D);
delete process.env.EDIUM_BTC_START;

function home() {
  const h = mkdtempSync(join(tmpdir(), 'btc-hist-')), d = join(h, 'data', 'btc');
  return { home: h, data: d, db: join(d, 'btc.sqlite'), reports: join(d, 'reports'), status: join(d, 'status.json'), stop: join(d, 'STOP'), approval: join(d, 'a.json') };
}
// omit(span, t, now) -> true: de API levert die candle (nu) niet. down(now) -> true: API-storing.
const client = (omit = () => false, down = () => false) => ({ hasKey: false, now: 0,
  async product() { return productOk(); },
  async candles(s, a, b) { if (down(this.now)) throw new Error('ECONNRESET'); return DATA[s].filter(x => x.t >= a && x.t <= b && !omit(s, x.t, this.now)); } });
async function run(P, now, c = client(), start = START) {
  c.now = now;
  if (start != null) process.env.EDIUM_BTC_START = new Date(start).toISOString();
  try { return await cycle({ P, cfg, client: c, now, log: () => {} }); } finally { delete process.env.EDIUM_BTC_START; }
}
function core(P) {
  const st = new BtcStore(P.db);
  try {
    const S = st.load();
    const ev = st.db.prepare('SELECT type, payload FROM events ORDER BY id').all().map(r => r.type + ':' + r.payload);
    return JSON.stringify({ lastT: S.lastT, gaps: S.gaps, weeks: S.weeks, ev,
      books: Object.fromEntries(Object.entries(S.books).map(([k, b]) => [k, { cash: b.cash, qty: b.qty, position: b.position, pending: b.pending, trades: b.trades, weekStart: b.weekStart }])) });
  } finally { st.close(); }
}
const refs = new Map();
async function reference(T0, T1) {                       // ononderbroken: elk uur een run met volledige data
  const key = T0 + ':' + T1; if (refs.has(key)) return refs.get(key);
  const P = home(); await run(P, T0 + 60e3);
  for (let t = T0 + H; t <= T1; t += H) await run(P, t + 60e3);
  const r = core(P); refs.set(key, r); return r;
}
async function scenario(T0, T1, c, check = () => {}) {
  const P = home(); await run(P, T0 + 60e3);
  const seen = [];
  for (let t = T0 + H; t <= T1; t += H) { const st = await run(P, t + 60e3, c); seen.push(st); check(st, t); }
  return { P, seen };
}
const T0 = START + 7 * D;                                  // dinsdag; ruim aanloop vóór de eerste beslissing

test('ontbrekende H1 (2 dagen, kwartiercandles wel aanwezig): uitgesteld, reden zichtbaar, daarna identiek aan referentie', async () => {
  const gap = [T0 + D, T0 + 3 * D], T1 = T0 + 5 * D;
  const c = client((s, t, now) => s === 'h1' && t >= gap[0] && t < gap[1] && now < gap[1] + 6 * H);
  const { P, seen } = await scenario(T0, T1, c);
  const bad = seen.filter(s => !s.ok);
  assert.ok(bad.length >= 40, 'storing zichtbaar: ' + bad.length);
  for (const s of bad) { assert.equal(s.deferred, true); assert.equal(s.newBars, 0); assert.match(s.errors.join(' '), /Uurhistorie onvolledig/); }
  assert.ok(bad.every(s => s.lastConfirmedClose <= gap[0] + H), 'bevestigde meting niet verder dan het gat');
  assert.equal(core(P), await reference(T0, T1));
});

test('ontbrekende D1 (2 dagen): uitgesteld en daarna identiek aan referentie', async () => {
  const gap = [T0 + D, T0 + 3 * D], T1 = T0 + 5 * D;
  const c = client((s, t, now) => s === 'd1' && t >= gap[0] && t < gap[1] && now < gap[1] + 6 * H);
  const { P, seen } = await scenario(T0, T1, c);
  assert.ok(seen.some(s => !s.ok && /Daghistorie onvolledig/.test(s.errors.join(' '))));
  assert.equal(core(P), await reference(T0, T1));
});

test('ontbrekende H4-bron (één uurcandle binnen een H4-blok) en meerdere mislukte cycli: één inhaalcyclus, identiek', async () => {
  const miss = T0 + D + H, T1 = T0 + 3 * D;
  const c = client((s, t, now) => s === 'h1' && t === miss && now < miss + 8 * H);
  const { P, seen } = await scenario(T0, T1, c);
  const bad = seen.filter(s => !s.ok);
  assert.ok(bad.length >= 5, 'meerdere mislukte cycli: ' + bad.length);
  const firstOk = seen.findIndex((s, i) => i > seen.indexOf(bad.at(-1)) && s.ok);
  assert.ok(seen[firstOk].newBars > 4, 'één inhaalcyclus'); assert.ok(seen[firstOk + 1].newBars <= 4);
  assert.equal(core(P), await reference(T0, T1));
});

test('tijdelijk onderbroken API (koersbron weg) tijdens weekovergang: inhalen, identiek aan referentie', async () => {
  const W = weekStart(T0 + 7 * D), A = W - 12 * H, B = W + 12 * H;     // zondag 12:00 tot maandag 12:00
  const c = client(() => false, now => now >= A && now < B);
  const P = home(); await run(P, A - 2 * D + 60e3);
  for (let t = A - 2 * D + H; t <= B + D; t += H) { try { await run(P, t + 60e3, c); } catch (e) { assert.match(e.message, /ECONNRESET/); } }
  assert.equal(core(P), await reference(A - 2 * D, B + D));
});

test('weekovergang tijdens H1-storing: uitgesteld, nieuwe week correct geopend, identiek aan referentie', async () => {
  const W = weekStart(T0 + 7 * D), gap = [W - 10 * H, W + 6 * H];
  const c = client((s, t, now) => s === 'h1' && t >= gap[0] && t < gap[1] && now < gap[1] + 3 * H);
  const P = home(); await run(P, W - 2 * D + 60e3);
  for (let t = W - 2 * D + H; t <= W + D; t += H) await run(P, t + 60e3, c);
  assert.equal(core(P), await reference(W - 2 * D, W + D));
});

test('nieuwe database zonder voldoende aanloopdata: niet gestart, reden zichtbaar, geen toestand', async () => {
  for (const [name, omit] of [['uur', (s, t) => s === 'h1' && t < START - 10 * D], ['dag', (s, t) => s === 'd1' && t < START - 100 * D]]) {
    const P = home();
    await assert.rejects(run(P, START + 2 * H, client(omit)), /nog niet gestart.*Onvoldoende aanloopdata/, name);
    const st = JSON.parse(readFileSync(P.status, 'utf8'));
    assert.equal(st.ok, false); assert.match(st.errors.join(' '), /Onvoldoende aanloopdata/);
    const s = new BtcStore(P.db); assert.equal(s.load()?.books ?? null, null); s.close();
  }
});

test('bestaande database met gedeeltelijke historie (gat in opgeslagen H1): gericht opnieuw opgehaald, identiek', async () => {
  const T1 = T0 + 3 * D, P = home();
  await run(P, T0 + 60e3);
  for (let t = T0 + H; t <= T0 + D; t += H) await run(P, t + 60e3);
  const st = new BtcStore(P.db); st.db.prepare("DELETE FROM candles WHERE span='h1' AND t >= ? AND t < ?").run(T0 + 2 * H, T0 + 12 * H); st.close();
  for (let t = T0 + D + H; t <= T1; t += H) { const s = await run(P, t + 60e3); assert.equal(s.ok, true, s.errors?.join('; ')); }
  assert.equal(core(P), await reference(T0, T1));
});

test('echt gat in de bron (kwartier én uur ontbreken): zichtbaar, geen fout, geen verzonnen candle; geen beslissing op afhankelijke grenzen', async () => {
  const g = [T0 + D + 16 * H + M, T0 + D + 18 * H];
  const c = client((s, t) => (s === 'm15' && t >= g[0] && t < g[1]) || (s === 'h1' && t === T0 + D + 17 * H));   // zoals 19-12: uur 17:00 ontbreekt
  const { P, seen } = await scenario(T0, T0 + 3 * D, c);
  // Tijdens het gat zelf is de koersreeks terecht verouderd; nooit een historiefout, en daarna weer gezond.
  assert.ok(seen.every(s => !/historie onvolledig/i.test((s.errors ?? []).join(' '))));
  assert.ok(seen.filter(s => !s.ok).every(s => /Koersdata verouderd/.test(s.errors.join(' '))));
  assert.ok(seen.slice(-24).every(s => s.ok), 'na het gat gezond');
  const st = new BtcStore(P.db); const S = st.load();
  assert.equal(S.gaps, 7);
  assert.equal(st.db.prepare("SELECT count(*) n FROM candles WHERE span='h1' AND t = ?").get(T0 + D + 17 * H).n, 0, 'geen verzonnen uurcandle');
  st.close();
});

test('H1 blijft ontbreken terwijl kwartiercandles er zijn: eerst uitgesteld, na 24 uur waarneming expliciet als bron-gat vastgelegd; STOP werkt', async () => {
  const miss = T0 + D + 5 * H;
  const c = client((s, t) => s === 'h1' && t === miss);
  const { P, seen } = await scenario(T0, T0 + 3 * D, c);
  const firstBad = seen.findIndex(s => !s.ok), firstGood = seen.findIndex((s, i) => i > firstBad && s.ok);
  assert.ok(firstBad >= 0 && firstGood > firstBad);
  assert.ok(firstGood - firstBad >= 23, 'pas na 24 uur waarneming: ' + (firstGood - firstBad));
  const st = new BtcStore(P.db); const S = st.load(); st.close();
  assert.deepEqual(S.sourceGaps.map(g => [g.span, g.t]), [['h1', miss]]);
  assert.ok(S.notes.some(n => /BRON-GAT/.test(n.text)));
  mkdirSync(P.data, { recursive: true }); writeFileSync(P.stop, 'x');
  assert.equal((await run(P, T0 + 3 * D + 2 * H, c)).snapshot.halted.reason, 'STOP-bestand gevonden');
});

test('STOP tijdens H1-storing: verwerkt zonder instappen', async () => {
  const c = client((s, t) => s === 'h1' && t >= T0 + 2 * H);
  const P = home(); await run(P, T0 + 60e3);
  mkdirSync(P.data, { recursive: true }); writeFileSync(P.stop, 'x');
  const s = await run(P, T0 + 10 * H, c);
  assert.equal(s.snapshot.halted.reason, 'STOP-bestand gevonden');
});

test('checkHistory: publicatievertraging van de nieuwste H1/D1 is wachten, geen fout', () => {
  const now = T0 + 5 * H + 5 * 60e3, h1 = DATA.h1.filter(x => x.t < T0 + 4 * H), d1 = DATA.d1, m15 = DATA.m15.filter(x => x.t + M <= now);
  const r = checkHistory({ m15, h1, d1, from: T0 + 4 * H, lastClose: T0 + 5 * H, seriesStart: START, now });
  assert.deepEqual(r.errors, []); assert.equal(r.waiting.length, 1); assert.equal(r.cutoff, T0 + 5 * H - M);
});

test('checkHistory: echt brongat in H1 -> geen beslissing tot het volgende volledige H4-blok (UTC-blokken)', () => {
  const H4 = 4 * H, blk = Math.floor((T0 + D) / H4) * H4 + 4 * H4, t = blk + H;   // tweede uur van een UTC-H4-blok
  const now = blk + 2 * D;                                                     // uur t: kwartieren én uurcandle ontbreken bij de bron
  const m15 = DATA.m15.filter(x => x.t + M <= now && !(x.t >= t && x.t < t + H)), h1 = DATA.h1.filter(x => x.t !== t && x.t + H <= now);
  const r = checkHistory({ m15, h1, d1: DATA.d1, from: blk - D, lastClose: now, seriesStart: START, now });
  assert.deepEqual(r.errors, []); assert.deepEqual(r.excused, [{ span: 'h1', t }]);
  for (let c = t + H; c < blk + 2 * H4; c += H) assert.ok(r.noDecision.has(c), 'geen beslissing ' + new Date(c).toISOString());
  assert.ok(!r.noDecision.has(blk + 2 * H4), 'volgend volledig H4-blok: weer beslissen');
  assert.ok(!r.noDecision.has(t), 'grens vóór het gat ongemoeid');
  assert.equal(r.noDecision.size, (blk + 2 * H4 - (t + H)) / H);
});
