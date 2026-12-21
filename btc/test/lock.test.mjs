// MARKTEN-03 · exclusieve schrijftoegang per datamap. Bewijs met afzonderlijke processen dat nooit twee cycli
// tegelijk schrijven; herstel na hard beëindigd proces; geen tijdslimiet; open/sluitfouten. Alleen tijdelijke mappen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { acquireLock, LockError, LOCK_FILE } from '../edium/btc/atomic.mjs';
import { config, futuresConfig } from '../edium/btc/config.mjs';
import { weekStart } from '../edium/btc/time.mjs';
import { cycle } from '../edium/btc/run.mjs';
import { BtcStore } from '../edium/btc/store.mjs';
import { synthetic, productOk } from './helpers.mjs';

const dir = () => mkdtempSync(join(tmpdir(), 'btc-lock-'));
const ATOMIC = new URL('../edium/btc/atomic.mjs', import.meta.url).href;

test('Codex-geval A: tweede aanvraag tijdens aanmaak van het slot krijgt geen toestemming', () => {
  const d = dir();
  let second;
  const first = acquireLock(d, { fs: { ...fs, mkdirSync: (p, o) => { fs.mkdirSync(p, o); } } });
  second = acquireLock(d);
  assert.ok(first); assert.equal(second, null);
  first();
  const again = acquireLock(d); assert.ok(again); again();
});

test('Codex-geval B: geen overname door ouderdom of klokwijziging zolang de eigenaar actief is', () => {
  const d = dir(), first = acquireLock(d);
  for (const now of [1000, 902000, Date.now() + 7 * 86400e3, 0]) assert.equal(acquireLock(d, { now }), null, String(now));
  first();
});

test('alleen de eigenaar geeft vrij; dubbele vrijgave is onschadelijk', () => {
  const d = dir(), a = acquireLock(d);
  assert.equal(acquireLock(d), null);
  a(); a();
  const b = acquireLock(d); assert.ok(b);
  a();                                         // oude eigenaar kan het nieuwe slot niet vrijgeven
  assert.equal(acquireLock(d), null);
  b();
});

test('leeg, onleesbaar of half geschreven slotbestand en oud JSON-slot uit een vorige GitHub-run blokkeren niet', () => {
  for (const content of ['', '{"pid":', 'SQLite format 3\0rommel', null]) {
    const d = dir();
    if (content != null) writeFileSync(join(d, LOCK_FILE), content);
    writeFileSync(join(d, 'cycle.lock'), JSON.stringify({ pid: process.pid, host: 'vorige-runner', at: Date.now() }));
    let rel;
    try { rel = acquireLock(d); } catch (e) { assert.ok(e instanceof LockError, 'gecontroleerde fout: ' + e.message); continue; }
    assert.ok(rel, JSON.stringify(content));
    assert.ok(!existsSync(join(d, 'cycle.lock')), 'oud slot opgeruimd door de eigenaar');
    rel();
  }
});

test('openen van het slot mislukt: gecontroleerde fout, geen toestemming', () => {
  assert.throws(() => acquireLock(dir(), { open: () => { throw new Error('schijf weg'); } }), LockError);
});

// ---- afzonderlijke processen ----
const WORKER = `import {acquireLock} from ${JSON.stringify(ATOMIC)}; import fs from 'node:fs';
const [d,n]=process.argv.slice(1); const marker=d+'/binnen'; let got=0,overlap=0,refused=0;
for(let i=0;i<+n;i++){ const r=acquireLock(d); if(!r){refused++; continue;}
  try{ fs.writeFileSync(marker,String(process.pid),{flag:'wx'}); }catch(e){ if(e.code==='EEXIST') overlap++; else throw e; }
  got++; const end=Date.now()+Math.random()*3; while(Date.now()<end){}
  fs.rmSync(marker,{force:true}); r(); }
console.log(JSON.stringify({got,overlap,refused}));`;
const child = (code, args) => {
  const p = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', code, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = once(p, 'close');                 // afsluiting registreren vóórdat ze kan plaatsvinden
  let out = ''; p.stdout.on('data', d => (out += d));
  return { p, done: closed.then(([c]) => { if (c !== 0) throw new Error('kind ' + c); return JSON.parse(out); }), out: () => out };
};

test('vier processen, elk 300 pogingen: nooit twee houders tegelijk (herhaald 3×)', async () => {
  for (let rep = 0; rep < 3; rep++) {
    const d = dir();
    const res = await Promise.all([0, 1, 2, 3].map(() => child(WORKER, [d, '300']).done));
    const got = res.reduce((a, r) => a + r.got, 0), overlap = res.reduce((a, r) => a + r.overlap, 0);
    assert.equal(overlap, 0, 'nooit gelijktijdig');
    assert.ok(got > 0 && res.every(r => r.got + r.refused === 300));
    process.stdout.write(`# slot herhaling ${rep + 1}: ${got} toegekend, ${res.reduce((a, r) => a + r.refused, 0)} geweigerd, overlap ${overlap}\n`);
  }
});

const HOLDER = `import {acquireLock} from ${JSON.stringify(ATOMIC)};
const r=acquireLock(process.argv[1]); console.log(r?'houder':'geen'); setInterval(()=>{},1000);`;
test('houder hard beëindigd (SIGKILL / TerminateProcess): slot komt vrij, geen permanente blokkade', async () => {
  const d = dir(), h = child(HOLDER, [d]);
  const [buf] = await once(h.p.stdout, 'data');
  assert.equal(String(buf).trim(), 'houder', 'gereedsignaal pas na verkregen slot');
  assert.equal(acquireLock(d), null, 'actieve houder in ander proces');
  h.p.kill('SIGKILL');
  await h.done.catch(() => {});
  const t0 = Date.now(); let r = null;
  while (!r && Date.now() - t0 < 5000) { r = acquireLock(d); if (!r) await new Promise(x => setTimeout(x, 20)); }
  assert.ok(r, 'slot vrij na procesuitval'); r();
});

// ---- cycli ----
const M = 15 * 60e3, D = 86400e3, cfg = futuresConfig(config);
const DATA = synthetic({ days: 330, seed: 9 }), END = DATA.m15.at(-1).t + M, START = weekStart(END - 9 * D), T0 = START + 2 * D;
const client = { hasKey: false, async product() { return productOk(); }, async candles(s, a, b) { return DATA[s].filter(x => x.t >= a && x.t <= b); } };
function home() { const h = dir(), d = join(h, 'data', 'btc'); return { home: h, data: d, db: join(d, 'btc.sqlite'), reports: join(d, 'reports'), status: join(d, 'status.json'), stop: join(d, 'STOP'), approval: join(d, 'a.json') }; }
async function run(P, now) { process.env.EDIUM_BTC_START = new Date(START).toISOString(); try { return await cycle({ P, cfg, client, now, log: () => {} }); } finally { delete process.env.EDIUM_BTC_START; } }

test('database niet te openen: gecontroleerde fout met status, slot vrijgegeven', async () => {
  const P = home(); mkdirSync(P.db, { recursive: true });   // pad is een map: openen faalt
  await assert.rejects(run(P, T0 + 60e3));
  assert.equal(JSON.parse(readFileSync(P.status, 'utf8')).ok, false);
  const r = acquireLock(P.data); assert.ok(r, 'slot vrij'); r();
});

test('sluiten van de database faalt: slot toch vrijgegeven, volgende cyclus normaal', async () => {
  const P = home();
  await run(P, T0 + 60e3);
  const orig = BtcStore.prototype.close;
  BtcStore.prototype.close = function () { orig.call(this); throw new Error('sluiten mislukt (gesimuleerd)'); };
  try { await run(P, T0 + D); } finally { BtcStore.prototype.close = orig; }
  const r = acquireLock(P.data); assert.ok(r); r();
  const s = await run(P, T0 + D + 1000); assert.equal(s.ok, true); assert.equal(s.newBars, 0);
});

const CYCLE = `import {cycle} from ${JSON.stringify(new URL('../edium/btc/run.mjs', import.meta.url).href)};
import {config,futuresConfig} from ${JSON.stringify(new URL('../edium/btc/config.mjs', import.meta.url).href)};
import {synthetic,productOk} from ${JSON.stringify(new URL('./helpers.mjs', import.meta.url).href)};
const [home,now,at]=process.argv.slice(1).map((x,i)=>i?+x:x); const d=synthetic({days:330,seed:9});
const P={home,data:home+'/data/btc',db:home+'/data/btc/btc.sqlite',reports:home+'/data/btc/reports',status:home+'/data/btc/status.json',stop:home+'/data/btc/STOP',approval:home+'/data/btc/a.json'};
const client={hasKey:false,async product(){await new Promise(r=>setTimeout(r,400));return productOk()},async candles(s,a,b){await new Promise(r=>setTimeout(r,400));return d[s].filter(x=>x.t>=a&&x.t<=b)}};
while(Date.now()<at){}
const r=await cycle({P,cfg:futuresConfig(config),client,now,log:()=>{}});
console.log(JSON.stringify({skipped:!!r.skipped,newBars:r.newBars??null,start:at,end:Date.now()}));`;
// Veiligheid (elke herhaling): nooit twee verwerkende cycli; samen exact het referentieresultaat, geen dubbele gebeurtenissen.
// Gelijktijdigheid aantoonbaar: in ten minste één herhaling overlapten de cycli en week er één (skipped). Elke cyclus duurt
// door vertraagde nep-API ≥ 1,6 s en beide starten op hetzelfde tijdstip (3 s na het starten van de processen).
test('twee processen starten tegelijk een cyclus op dezelfde datamap: nooit twee verwerkend, gelijktijdigheid aangetoond (5×)', async () => {
  let overlapped = 0;
  for (let rep = 0; rep < 5; rep++) {
    const P = home();
    await run(P, T0 + 60e3);
    const at = Date.now() + 3000;
    const [a, b] = await Promise.all([child(CYCLE, [P.home, String(T0 + D), String(at)]).done, child(CYCLE, [P.home, String(T0 + D), String(at)]).done]);
    assert.ok([a, b].filter(x => x.newBars > 0).length <= 1, 'nooit twee verwerkend: ' + JSON.stringify([a, b]));
    if ([a, b].some(x => x.skipped)) overlapped++;
    const st = new BtcStore(P.db); const ev = st.db.prepare('SELECT count(*) n FROM events').get().n; const S = st.load(); st.close();
    const R = home(); await run(R, T0 + 60e3); await run(R, T0 + D);
    const sr = new BtcStore(R.db); const evR = sr.db.prepare('SELECT count(*) n FROM events').get().n; const SR = sr.load(); sr.close();
    assert.equal(ev, evR, 'geen dubbele gebeurtenissen'); assert.equal(S.lastT, SR.lastT);
  }
  assert.ok(overlapped >= 1, 'gelijktijdigheid in ten minste één herhaling aangetoond: ' + overlapped);
  process.stdout.write(`# slot cycli: ${overlapped}/5 herhalingen overlapten (één week), overige na elkaar\n`);
});
