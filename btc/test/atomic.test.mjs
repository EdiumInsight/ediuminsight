// MARKTEN-02 · bestandsvervanging onder gelijktijdige toegang (Windows-bestandsslot EPERM/EBUSY), herpogingen,
// lockbestand, onderbroken schrijfacties en stresstest met gelijktijdige lezer. Alleen tijdelijke bestanden.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, mkdirSync, utimesSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic, writeFileAtomicAsync, readJsonRetry, cleanupTemp, acquireLock, FileReplaceError, DELAYS } from '../edium/btc/atomic.mjs';
import { config, futuresConfig } from '../edium/btc/config.mjs';
import { weekStart } from '../edium/btc/time.mjs';
import { cycle } from '../edium/btc/run.mjs';
import { BtcStore } from '../edium/btc/store.mjs';
import { synthetic, productOk } from './helpers.mjs';

const dir = () => mkdtempSync(join(tmpdir(), 'btc-atomic-'));
const err = code => Object.assign(new Error(code), { code });
// fs-dubbel: rename faalt 'n' keer met 'code' (zoals Windows bij een open lezer zonder FILE_SHARE_DELETE).
function lockedFs(n, code = 'EPERM') {
  let calls = 0;
  return { calls: () => calls, fs: { ...fs, renameSync: (a, b) => { calls++; if (calls <= n) throw err(code); return fs.renameSync(a, b); } } };
}
const noSleep = () => {};

test('kort slot: begrensde herpoging, daarna vervangen; geen tijdelijke bestanden over', () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const d = dir(), f = join(d, 'status.json');
    writeFileSync(f, JSON.stringify({ v: 1 }));
    const L = lockedFs(3, code);
    assert.equal(writeFileAtomic(f, JSON.stringify({ v: 2 }), { fs: L.fs, sleep: noSleep }), 3);
    assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { v: 2 });
    assert.deepEqual(readdirSync(d), ['status.json'], code);
  }
});

test('blijvend slot: expliciete fout na een vast aantal pogingen, vorige geldige versie blijft, tijdelijk bestand opgeruimd', () => {
  const d = dir(), f = join(d, 'status.json');
  writeFileSync(f, JSON.stringify({ v: 1, lastRun: 1 }));
  const L = lockedFs(Infinity), slept = [];
  assert.throws(() => writeFileAtomic(f, JSON.stringify({ v: 2 }), { fs: L.fs, sleep: ms => slept.push(ms) }),
    e => e instanceof FileReplaceError && e.code === 'EDIUM_REPLACE_FAILED' && /Vorige versie behouden/.test(e.message));
  assert.equal(L.calls(), DELAYS.length + 1, 'begrensd');
  assert.equal(slept.reduce((a, b) => a + b, 0), DELAYS.reduce((a, b) => a + b, 0), 'totale wachttijd begrensd (MARKTEN-03: ca. 5,4 s)');
  assert.ok(DELAYS.reduce((a, b) => a + b, 0) <= 6000);
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { v: 1, lastRun: 1 });
  assert.deepEqual(readdirSync(d), ['status.json']);
});

test('niet-tijdelijke fout (schijf vol): geen herpoging', () => {
  const d = dir(), f = join(d, 's.json');
  const L = lockedFs(Infinity, 'ENOSPC');
  assert.throws(() => writeFileAtomic(f, '{}', { fs: L.fs, sleep: noSleep }), FileReplaceError);
  assert.equal(L.calls(), 1);
});

test('unieke tijdelijke namen: snelle opeenvolgende schrijvers botsen niet', () => {
  const d = dir(), f = join(d, 's.json'), seen = new Set();
  const spy = { ...fs, openSync: (p, m) => { if (m === 'wx') { assert.ok(!seen.has(p), 'botsing ' + p); seen.add(p); } return fs.openSync(p, m); } };
  for (let i = 0; i < 500; i++) writeFileAtomic(f, JSON.stringify({ i }), { fs: spy });
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).i, 499);
});

test('lezen: slot of half bestand -> herpoging; ontbreekt -> null; blijvend -> expliciete fout', () => {
  const d = dir(), f = join(d, 's.json');
  writeFileSync(f, '{"a":1}');
  let n = 0;
  const flaky = { ...fs, readFileSync: (p, o) => (++n <= 2 ? (() => { throw err('EBUSY'); })() : fs.readFileSync(p, o)) };
  assert.deepEqual(readJsonRetry(f, { fs: flaky, sleep: noSleep }), { a: 1 });
  let m = 0;
  const half = { ...fs, readFileSync: (p, o) => (++m === 1 ? '{"a":' : fs.readFileSync(p, o)) };
  assert.deepEqual(readJsonRetry(f, { fs: half, sleep: noSleep }), { a: 1 });
  assert.equal(readJsonRetry(join(d, 'nee.json')), null);
  assert.throws(() => readJsonRetry(f, { fs: { ...fs, readFileSync: () => { throw err('EPERM'); } }, sleep: noSleep }), /niet leesbaar/);
});

test('herstel na onverwachte afsluiting: oude tijdelijke bestanden opgeruimd, verse en vreemde niet', () => {
  const d = dir(), f = join(d, 'status.json'), now = Date.now();
  const old = join(d, 'status.json.123.x.0.tmp'), fresh = join(d, 'status.json.456.y.0.tmp'), other = join(d, 'ander.tmp');
  for (const p of [old, fresh, other]) writeFileSync(p, '{');
  utimesSync(old, new Date(now - 3600e3), new Date(now - 3600e3));
  assert.equal(cleanupTemp(f, { now }), 1);
  assert.ok(!existsSync(old) && existsSync(fresh) && existsSync(other));
});

// MARKTEN-03: de MARKTEN-02-toetsen op overname na 15 minuten, bij een dood pid en bij een ander apparaat zijn vervangen:
// overname op ouderdom is nu verboden (Codex-bevinding B). Het nieuwe slot (OS-slot via SQLite) en de strengere toetsen
// staan in lock.test.mjs; hier blijft de basiscontrole.
test('slot: één houder tegelijk; na vrijgave opnieuw beschikbaar', () => {
  const d = dir();
  const rel = acquireLock(d);
  assert.ok(rel);
  assert.equal(acquireLock(d), null, 'tweede houder geweigerd');
  rel();
  const again = acquireLock(d); assert.ok(again); again();
});

// ---- cyclus onder bestandsslot ----
const M = 15 * 60e3, D = 86400e3, cfg = futuresConfig(config);
const DATA = synthetic({ days: 330, seed: 9 }), END = DATA.m15.at(-1).t + M, START = weekStart(END - 9 * D), T0 = START + 2 * D;
const client = { hasKey: false, async product() { return productOk(); }, async candles(s, a, b) { return DATA[s].filter(x => x.t >= a && x.t <= b); } };
function home() { const h = dir(), d = join(h, 'data', 'btc'); return { home: h, data: d, db: join(d, 'btc.sqlite'), reports: join(d, 'reports'), status: join(d, 'status.json'), stop: join(d, 'STOP'), approval: join(d, 'a.json') }; }
async function run(P, now) { process.env.EDIUM_BTC_START = new Date(START).toISOString(); try { return await cycle({ P, cfg, client, now, log: () => {} }); } finally { delete process.env.EDIUM_BTC_START; } }
const count = P => { const s = new BtcStore(P.db); try { return { lastT: s.load().lastT, ev: s.db.prepare('SELECT count(*) n FROM events').get().n }; } finally { s.close(); } };

test('status.json blijvend vergrendeld tijdens cyclus: expliciete fout, toestand bewaard, geen dubbele verwerking, geen onterecht actuele status', async () => {
  const P = home();
  await run(P, T0 + 60e3);
  const ok1 = JSON.parse(readFileSync(P.status, 'utf8'));
  const real = fs.renameSync;
  fs.renameSync = (a, b) => { if (String(b).endsWith('status.json')) throw err('EPERM'); return real(a, b); };
  syncBuiltinESMExports();
  try { await assert.rejects(run(P, T0 + 2 * D + 60e3), e => e.code === 'EDIUM_REPLACE_FAILED' && !!e.statusWriteError); }
  finally { fs.renameSync = real; syncBuiltinESMExports(); }
  const st = JSON.parse(readFileSync(P.status, 'utf8'));
  assert.equal(st.lastRun, ok1.lastRun, 'oude status blijft; leeftijd laat zien dat hij niet actueel is');
  const c1 = count(P);
  assert.ok(c1.lastT > ok1.snapshot.lastT, 'toestand opgeslagen vóór het statusbestand');
  const s2 = await run(P, T0 + 2 * D + 120e3);
  assert.equal(s2.ok, true); assert.equal(s2.newBars, 0, 'niets dubbel');
  assert.deepEqual(count(P), c1);
  assert.deepEqual(readdirSync(P.data).filter(n => n.endsWith('.tmp')), []);
});

test('twee gelijktijdige cycli op dezelfde datamap: één verwerkt, de ander slaat over', async () => {
  const P = home();
  await run(P, T0 + 60e3);
  const [a, b] = await Promise.all([run(P, T0 + D), run(P, T0 + D)]);
  assert.equal([a, b].filter(x => x.skipped).length, 1);
  const c = count(P), again = await run(P, T0 + D + 1000);
  assert.equal(again.newBars, 0); assert.deepEqual(count(P), c);
});

// ---- stresstest: gelijktijdige lezers en twee schrijvende processen. MARKTEN-04 (Codex Windows-bevinding 3): geen vaste
// leesduur meer. Lezers melden gereed na hun eerste geldige lezing en lezen door tot beide schrijvers hun eindsignaal hebben
// gegeven (plus enkele naleesrondes). Schrijvers melden start en einde. Aparte bovengrens tegen vastlopen (STRESS_LIMIT_MS,
// standaard 15 min per herhaling); dan worden alle kinderen gestopt en volgt een expliciete fout. Per herhaling worden
// leesfouten, verloren writes, tijdelijke resten en doorlooptijd gerapporteerd, ook bij falen.
const here = fileURLToPath(new URL('.', import.meta.url));
const LIMIT = Number(process.env.STRESS_LIMIT_MS ?? 900000);
function child(code, args) {
  const p = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', code, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = once(p, 'close');                // afsluiting registreren vóórdat ze kan plaatsvinden
  let out = ''; p.stdout.on('data', d => (out += d));
  const done = closed.then(([c, sig]) => { if (c !== 0) throw new Error(`kind ${c ?? sig}: ${out.slice(-300)}`); return JSON.parse(out.trim().split('\n').at(-1)); });
  return { p, done };
}
// Lezer: argumenten bestand, signaalmap, naam. Schrijft <sig>/<naam>.gereed na de eerste geldige lezing; stopt pas als
// <sig>/w0.einde en <sig>/w1.einde bestaan en daarna nog 20 lezingen zijn gedaan. Houdt per schrijver het hoogste gezien seq bij.
const READER = `import {readPublishedText} from ${JSON.stringify(new URL('../edium/btc/atomic.mjs', import.meta.url).href)}; import {readFileSync,existsSync,writeFileSync} from 'node:fs'; import {join} from 'node:path';
const [f,sig,name]=process.argv.slice(1); let reads=0,bad=0,missing=0,locked=0,first=0,last=0,after=0,lockCodes={},maxSeq={},ready=false; const c0=process.cpuUsage();
const ended=()=>existsSync(join(sig,'w0.einde'))&&existsSync(join(sig,'w1.einde'));
while(true){let ok=false;try{const j=JSON.parse(readPublishedText(f));reads++;ok=true;last=Date.now();first||=last;if(j.w!=null)maxSeq[j.w]=Math.max(maxSeq[j.w]??-1,j.seq);}catch(e){if(e.code==='ENOENT')missing++;else if(e instanceof SyntaxError)bad++;else{locked++;lockCodes[e.code]=(lockCodes[e.code]||0)+1}}
 if(ok&&!ready){writeFileSync(join(sig,name+'.gereed'),String(Date.now()));ready=true}
 if(reads%10===0&&ended()&&++after>=20)break;}
const c=process.cpuUsage(c0); console.log(JSON.stringify({reads,bad,missing,locked,lockCodes,first,last,maxSeq,cpuMs:(c.user+c.system)/1000}));`;
// Schrijver: argumenten bestand, aantal, nummer, signaalmap. Signaleert start (vóór de eerste) en einde (na de laatste schrijfactie).
const WRITER = `import {writeFileAtomic} from ${JSON.stringify(new URL('../edium/btc/atomic.mjs', import.meta.url).href)}; import {writeFileSync} from 'node:fs'; import {join} from 'node:path';
const [f,n,w,sig]=process.argv.slice(1); const pad='x'.repeat(20000); let fail=0,ok=0,retries=0,bytes=0; const failures=[]; const c0=process.cpuUsage();
const start=Date.now(); writeFileSync(join(sig,'w'+w+'.start'),String(start));
for(let i=0;i<+n;i++){const txt=JSON.stringify({w:+w,seq:i,pad}); const fl=[]; try{retries+=writeFileAtomic(f,txt,{failures:fl});ok++;bytes+=txt.length;}catch(e){fail++;failures.push({seq:i,code:e.code,failures:e.failures});} if(fl.length&&!failures.length)failures.push({seq:i,herpoogd:fl});}
const end=Date.now(); writeFileSync(join(sig,'w'+w+'.einde'),String(end));
const c=process.cpuUsage(c0); console.log(JSON.stringify({ok,fail,retries,failures:failures.slice(0,5),start,end,bytes,cpuMs:(c.user+c.system)/1000}));`;

async function stressRound(rep, N = 1500, limitMs = LIMIT) {
  const d = dir(), f = join(d, 'status.json'), sig = mkdtempSync(join(tmpdir(), 'btc-stress-sig-')), t0 = Date.now();
  writeFileAtomic(f, JSON.stringify({ w: -1, seq: -1 }));
  const kids = [], report = { rep, platform: process.platform, ok: false, errors: [] };
  const kill = () => { for (const k of kids) try { k.p.kill(); } catch {} };
  let timer; const limit = new Promise((_, rej) => { timer = setTimeout(() => { kill(); rej(new Error(`bovengrens ${limitMs} ms overschreden (vastgelopen)`)); }, limitMs); });
  try {
    const readers = ['r1', 'r2'].map(n => child(READER, [f, sig, n])); kids.push(...readers);
    // Gereedsignaal van beide lezers (begrensd) vóórdat de schrijvers starten.
    await Promise.race([limit, (async () => { while (!(existsSync(join(sig, 'r1.gereed')) && existsSync(join(sig, 'r2.gereed')))) await new Promise(r => setTimeout(r, 20)); })()]);
    const writers = ['0', '1'].map(w => child(WRITER, [f, String(N), w, sig])); kids.push(...writers);
    const [r1, r2, w1, w2] = await Promise.race([limit, Promise.all([...readers, ...writers].map(k => k.done))]);
    const wStart = Math.min(w1.start, w2.start), wEnd = Math.max(w1.end, w2.end);
    Object.assign(report, { readers: [r1, r2].map(r => ({ reads: r.reads, bad: r.bad, missing: r.missing, locked: r.locked, lockCodes: r.lockCodes, first: r.first, last: r.last })),
      writes: [w1, w2].map(w => ({ ok: w.ok, fail: w.fail, retries: w.retries })), lostWrites: 2 * N - w1.ok - w2.ok,
      leftovers: readdirSync(d).filter(n => n !== 'status.json'), finalSeq: JSON.parse(readFileSync(f, 'utf8')).seq,
      writeMs: wEnd - wStart, mb: +((w1.bytes + w2.bytes) / 1e6).toFixed(1), cpuWritersMs: Math.round(w1.cpuMs + w2.cpuMs) });
    for (const [i, r] of [r1, r2].entries()) {
      if (r.bad) report.errors.push(`lezer ${i + 1}: ${r.bad}× ongeldige JSON`);
      if (r.missing) report.errors.push(`lezer ${i + 1}: ${r.missing}× ontbrekend bestand`);
      if (!(r.first <= wStart && r.last >= wEnd)) report.errors.push(`lezer ${i + 1} niet actief over het hele schrijfvenster (${r.first}-${r.last} vs ${wStart}-${wEnd})`);
    }
    for (const w of [w1, w2]) if (w.fail) report.errors.push('mislukte schrijfacties: ' + JSON.stringify(w.failures));
    if (report.lostWrites) report.errors.push(`${report.lostWrites} verloren writes`);
    if (report.finalSeq !== N - 1) report.errors.push(`eindbestand seq ${report.finalSeq}, verwacht ${N - 1}`);
    if (report.leftovers.length) report.errors.push('tijdelijke resten: ' + report.leftovers.join(', '));
    report.ok = report.errors.length === 0;
  } catch (e) { report.errors.push(e.message); kill(); }
  finally { clearTimeout(timer); report.totalMs = Date.now() - t0; }
  const r = report.readers ?? [];
  process.stdout.write(`# stress ${rep} (${process.platform}): ${report.ok ? 'GESLAAGD' : 'MISLUKT'} · lezingen ${r.map(x => x.reads).join('+')} (slot ${r.map(x => x.locked).join('+')} ${JSON.stringify(Object.assign({}, ...r.map(x => x.lockCodes)))}) · ongeldig ${r.reduce((a, x) => a + x.bad, 0)} · ontbrekend ${r.reduce((a, x) => a + x.missing, 0)} · verloren writes ${report.lostWrites ?? '?'} · resten ${report.leftovers?.length ?? '?'} · herpogingen ${(report.writes ?? []).map(w => w.retries).join('+')} · ${report.mb ?? '?'} MB in ${((report.writeMs ?? 0) / 1000).toFixed(1)} s schrijven, ${(report.totalMs / 1000).toFixed(1)} s totaal${report.errors.length ? ' · ' + report.errors.join(' | ') : ''}\n`);
  return report;
}

test('stresstest (3×): 2 lezers met gereed-/eindsignaal, 2 schrijvers × 1.500; nooit half/ontbrekend bestand, geen verloren writes of resten', { timeout: 3 * LIMIT + 60000 }, async () => {
  const reports = [];
  for (let rep = 1; rep <= 3; rep++) reports.push(await stressRound(rep));
  const failed = reports.filter(r => !r.ok);
  assert.equal(failed.length, 0, failed.map(r => `herhaling ${r.rep}: ${r.errors.join(' | ')}`).join(' ;; '));
});

test('stresstest-opzet: bovengrens stopt vastgelopen kinderen met expliciete fout en rapport (geen eindeloze test)', async () => {
  const t0 = Date.now();
  const r = await stressRound('bovengrens', 200000, 1500);        // 2×200.000 schrijfacties passen nooit binnen 1,5 s
  assert.equal(r.ok, false); assert.match(r.errors.join(' '), /bovengrens 1500 ms overschreden/);
  assert.ok(Number.isFinite(r.totalMs) && Date.now() - t0 < 20000, 'kinderen gestopt, test eindigt');
});

// ---- alleen Windows: echte lezer zonder FILE_SHARE_DELETE (PowerShell/.NET), expliciet gereedsignaal ----
const holdWin = (f, ms) => {
  const ps = `$f=[IO.File]::Open('${f.replace(/'/g, "''")}','Open','Read','Read');[Console]::WriteLine('ready');[Console]::Out.Flush();Start-Sleep -Milliseconds ${ms};$f.Close();[Console]::WriteLine('closed')`;
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = once(p, 'close');                // vóór het gereedsignaal geregistreerd
  let out = '', readyResolve; const ready = new Promise(r => (readyResolve = r));
  p.stdout.on('data', d => { out += d; if (out.includes('ready')) readyResolve(Date.now()); });
  return { ready, closed, out: () => out };
};
const WIN = process.platform !== 'win32' && 'alleen uitvoerbaar onder Windows';
for (const ms of [50, 300, 600, 1000, 1500, 3000]) {
  test(`Windows: lezer houdt status.json ${ms} ms open zonder deel-verwijderrecht -> vervangen na herpoging`, { skip: WIN }, async () => {
    const d = dir(), f = join(d, 'status.json');
    writeFileAtomic(f, JSON.stringify({ v: 1 }));
    const h = holdWin(f, ms); const readyAt = await h.ready;
    const failures = [], t0 = Date.now();
    const retries = await writeFileAtomicAsync(f, JSON.stringify({ v: 2 }), { failures });
    await h.closed;
    assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { v: 2 });
    if (ms >= 300) { assert.ok(retries > 0, 'slot was actief bij de eerste poging'); assert.ok(['EPERM', 'EACCES', 'EBUSY'].includes(failures[0].code), JSON.stringify(failures[0])); }
    assert.deepEqual(readdirSync(d), ['status.json']);
    process.stdout.write(`# windows ${ms} ms: ${retries} herpogingen, ${Date.now() - t0} ms, gereed na ${readyAt - t0} ms, codes ${[...new Set(failures.map(x => x.code))]}\n`);
  });
}
test('Windows: langdurig slot (8 s) -> gecontroleerd falen, vorige JSON behouden, mislukkingen vastgelegd', { skip: WIN }, async () => {
  const d = dir(), f = join(d, 'status.json');
  writeFileAtomic(f, JSON.stringify({ v: 1 }));
  const h = holdWin(f, 8000); await h.ready;
  const err = await writeFileAtomicAsync(f, JSON.stringify({ v: 2 })).then(() => null, e => e);
  await h.closed;
  assert.equal(err?.code, 'EDIUM_REPLACE_FAILED');
  assert.equal(err.failures.length, DELAYS.length + 1);
  assert.ok(err.failures.every(x => x.op === 'rename' && x.code && Number.isFinite(x.ms) && x.at && x.attempt > 0));
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { v: 1 });
  assert.deepEqual(readdirSync(d), ['status.json']);
});

test('slotbestand uit een vorige GitHub-runner (ander apparaat) blokkeert niet', () => {
  const d = dir();
  writeFileSync(join(d, 'cycle.lock'), JSON.stringify({ pid: process.pid, host: 'vorige-github-runner', at: Date.now() }));
  const rel = acquireLock(d); assert.ok(rel); rel();
});
