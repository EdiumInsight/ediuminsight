import { publish } from './ownership.mjs';
// MARKTEN-02 · betrouwbare bestandsvervanging en -uitlezing, ook onder Windows.
// Windows weigert het vervangen van een bestand (rename) zolang een ander proces het open heeft zonder
// FILE_SHARE_DELETE (bijv. PowerShell Get-Content, een virusscanner of een indexer): EPERM/EACCES/EBUSY.
// Aanpak: schrijven naar een unieke tijdelijke naam, fsync, vervangen met een begrensd aantal herpogingen.
// Lukt het niet, dan blijft het vorige (geldige) bestand staan, wordt de tijdelijke kopie opgeruimd en
// volgt een expliciete fout. Nooit oneindig herhalen, nooit een half geschreven doelbestand.
import * as nodeFs from 'node:fs';
import { dirname, basename, join } from 'node:path';

export const TRANSIENT = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EMFILE', 'ENFILE', 'UNKNOWN']);
// MARKTEN-03: budget ca. 5,4 s (Windows-proef Codex: slot van 600 ms vergde 7 pogingen/1,04 s; 3 s faalde bij 1,65 s).
// Een slot tot ruim 3 s wordt overbrugd; daarboven gecontroleerd falen met behoud van de vorige versie.
export const DELAYS = Object.freeze([10, 20, 40, 80, 160, 250, 400, 600, 800, 1000, 1000, 1000]);
let seq = 0;

const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const sleepAsync = ms => new Promise(r => setTimeout(r, ms));

export class FileReplaceError extends Error {
  constructor(file, failures, cause) {
    const last = failures.at(-1);
    super(`Bestand niet vervangen na ${failures.length} pogingen (${cause.code ?? cause.message}, ${last?.op ?? '?'} na ${last?.ms ?? '?'} ms): ${basename(file)}. Vorige versie behouden.`);
    this.code = 'EDIUM_REPLACE_FAILED'; this.file = file; this.attempts = failures.length; this.failures = failures; this.cause = cause;
  }
}
const record = (failures, op, attempt, e, t0) =>
  failures.push({ op, attempt, code: e.code ?? null, errno: e.errno ?? null, syscall: e.syscall ?? null, ms: Date.now() - t0, at: new Date().toISOString() });

function prepare(fs, file, text, failures, t0) {
  fs.mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.${(seq++).toString(36)}.tmp`;
  let fd;
  try { fd = fs.openSync(tmp, 'wx'); fs.writeFileSync(fd, text); fs.fsyncSync(fd); }
  catch (e) { record(failures, fd == null ? 'open' : 'write', 0, e, t0); try { if (fd != null) fs.closeSync(fd); } catch {} try { fs.rmSync(tmp, { force: true }); } catch {} throw new FileReplaceError(file, failures, e); }
  fs.closeSync(fd);
  return tmp;
}
function giveUp(fs, file, tmp, failures, last) {
  try { fs.rmSync(tmp, { force: true }); } catch (e) { failures.push({ op: 'cleanup', code: e.code ?? null, at: new Date().toISOString() }); }
  throw new FileReplaceError(file, failures, last);
}

// Synchroon (tests en eenvoudige aanroepers). Geeft het aantal herpogingen terug; opts.failures ontvangt de mislukkingen.
export function writeFileAtomic(file, text, { fs = nodeFs, delays = DELAYS, sleep = pause, failures = [] } = {}) {
  const t0 = Date.now(), tmp = prepare(fs, file, text, failures, t0);
  let last;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try { publish(() => fs.renameSync(tmp, file)); return attempt; }
    catch (e) { last = e; record(failures, 'rename', attempt + 1, e, t0); if (!TRANSIENT.has(e.code) || attempt === delays.length) break; sleep(delays[attempt]); }
  }
  giveUp(fs, file, tmp, failures, last);
}
// Asynchroon (cyclus/worker): wacht zonder de event loop te blokkeren, zodat de lokale server blijft antwoorden.
export async function writeFileAtomicAsync(file, text, { fs = nodeFs, delays = DELAYS, sleep = sleepAsync, failures = [] } = {}) {
  const t0 = Date.now(), tmp = prepare(fs, file, text, failures, t0);
  let last;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try { publish(() => fs.renameSync(tmp, file)); return attempt; }
    catch (e) { last = e; record(failures, 'rename', attempt + 1, e, t0); if (!TRANSIENT.has(e.code) || attempt === delays.length) break; await sleep(delays[attempt]); }
  }
  giveUp(fs, file, tmp, failures, last);
}

// JSON lezen met begrensde herpogingen bij een tijdelijk slot. Ontbrekend bestand -> null.
// Windows: avoid continuously reopening a destination while a publisher is
// flushing its temporary file. Advisory only: never remove files or suppress
// a missing/invalid read. A crashed writer cannot block a reader indefinitely.
export function readPublishedText(file) {
  if (process.platform === 'win32') {
    const dir = dirname(file), prefix = basename(file) + '.';
    for (let i = 0; i < 10; i++) {
      if (!nodeFs.readdirSync(dir).some(n => n.startsWith(prefix) && n.endsWith('.tmp'))) break;
      pause(8);
    }
  }
  return nodeFs.readFileSync(file, 'utf8');
}

// Ongeldige JSON (bijv. door een externe schrijver) -> herpoging, daarna expliciete fout.
export function readJsonRetry(file, { fs = nodeFs, delays = DELAYS.slice(0, 5), sleep = pause } = {}) {
  let last;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try { return JSON.parse(fs === nodeFs ? readPublishedText(file) : fs.readFileSync(file, 'utf8')); }
    catch (e) {
      if (e.code === 'ENOENT') return null;
      last = e;
      if (!(TRANSIENT.has(e.code) || e instanceof SyntaxError) || attempt === delays.length) break;
      sleep(delays[attempt]);
    }
  }
  const err = new Error(`Bestand niet leesbaar na herpogingen (${last.code ?? last.name}): ${basename(file)}`);
  err.code = 'EDIUM_READ_FAILED'; err.cause = last;
  throw err;
}

// Na een onverwachte afsluiting kunnen tijdelijke bestanden achterblijven. Alleen eigen patroon, alleen ouder dan maxAgeMs.
export function cleanupTemp(file, { fs = nodeFs, now = Date.now(), maxAgeMs = 10 * 60e3 } = {}) {
  const dir = dirname(file), stem = basename(file) + '.';
  let removed = 0;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const n of names) {
    if (!n.startsWith(stem) || !n.endsWith('.tmp')) continue;
    try { const p = join(dir, n); if (now - fs.statSync(p).mtimeMs > maxAgeMs) { fs.rmSync(p, { force: true }); removed++; } } catch { /* in gebruik */ }
  }
  return removed;
}

// MARKTEN-03 · één schrijvende cyclus tegelijk per datamap, via een exclusieve SQLite-transactie op een apart
// slotbestand (cycle-lock.sqlite). Het besturingssysteem houdt het slot vast (POSIX fcntl / Windows LockFileEx):
//  - er bestaat geen half geschreven slot: het slot is er volledig of niet;
//  - geen tijdslimiet: een actieve eigenaar verliest zijn slot nooit door ouderdom of klokwijziging;
//  - alleen de eigenaar (de open verbinding) kan het vrijgeven;
//  - eindigt het proces (ook hard), dan geeft het OS het slot vrij: geen permanente blokkade;
//  - een slotbestand uit een vorige GitHub-runner bevat geen slot (alleen bytes) en blokkeert dus niet.
// Kan het slotbestand niet geopend worden, dan faalt de cyclus gecontroleerd (geen schrijftoegang zonder slot).
// Niet geschikt voor netwerkschijven (SMB/NFS); de datamap staat lokaal.
import { DatabaseSync } from 'node:sqlite';
export const LOCK_FILE = 'cycle-lock.sqlite';
export class LockError extends Error {
  constructor(msg, cause) { super(msg); this.code = 'EDIUM_LOCK_FAILED'; this.cause = cause; }
}
const busy = e => e?.errcode === 5 || e?.errcode === 6 || /database is locked|busy/i.test(e?.message ?? '');

const defect = e => e?.errcode === 26 || e?.errcode === 11 || /not a database|malformed/i.test(e?.message ?? '');

export function acquireLock(dir, opts = {}, retried = false) {
  const { fs = nodeFs, open = file => new DatabaseSync(file) } = opts;
  fs.mkdirSync(dir, { recursive: true });
  let db;
  try { db = open(join(dir, LOCK_FILE)); db.exec('PRAGMA busy_timeout=0'); }
  catch (e) { try { db?.close(); } catch { /* niets */ } throw new LockError('Cyclusslot niet te openen: ' + (e.message ?? e), e); }
  // Gelijktijdige aanvragers kunnen elkaar in SQLite allebei laten wijken (beide BUSY). Daarom een korte, begrensde
  // herpoging met willekeurige wachttijd (max. ca. 0,4 s): zo krijgt precies één aanvrager het slot. Een aanvrager die
  // daarna nog BUSY krijgt, wijkt: er is een andere houder.
  let err = null;
  for (let i = 0; i < 6; i++) {
    try { db.exec('BEGIN EXCLUSIVE'); err = null; break; }
    catch (e) { err = e; if (!busy(e)) break; pause(20 + Math.floor(Math.random() * 50)); }
  }
  if (err) {
    const e = err;
    try { db.close(); } catch { /* niets */ }
    if (busy(e)) return null;
    // Beschadigd slotbestand (geen SQLite): opzij zetten en eenmaal opnieuw. Houdt een ander proces het open,
    // dan mislukt het hernoemen onder Windows en volgt een gecontroleerde fout; data wordt nooit verwijderd.
    if (defect(e) && !retried) {
      try { fs.renameSync(join(dir, LOCK_FILE), join(dir, `${LOCK_FILE}.defect-${Date.now()}`)); } catch { throw new LockError('Cyclusslot beschadigd en in gebruik', e); }
      return acquireLock(dir, opts, true);
    }
    throw new LockError('Cyclusslot niet te verkrijgen: ' + (e.message ?? e), e);
  }
  // Achtergebleven slotbestand van MARKTEN-02 (JSON): alleen nu, als exclusieve eigenaar, veilig op te ruimen.
  try { fs.rmSync(join(dir, 'cycle.lock'), { force: true }); } catch { /* niet kritiek */ }
  let released = false;
  return () => {
    if (released) return; released = true;
    try { db.exec('ROLLBACK'); } catch { /* sluiten geeft het slot ook vrij */ }
    try { db.close(); } catch (e) { throw new LockError('Cyclusslot niet netjes gesloten: ' + e.message, e); }
  };
}
