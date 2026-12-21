import { publish } from './ownership.mjs';
// Opslag van de BTC-module: één SQLite-bestand, los van de FX-data.
// Engine-toestand, candles en gebeurtenissen; schrijven in één transactie.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class BtcStore {
  constructor(file) {
    mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), at INTEGER NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS candles (span TEXT NOT NULL, t INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL,
        PRIMARY KEY(span, t)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL);`);
    this.putState = this.db.prepare('INSERT OR REPLACE INTO state VALUES (1, ?, ?)');
    this.putCandle = this.db.prepare('INSERT OR REPLACE INTO candles VALUES (?, ?, ?, ?, ?, ?, ?)');
    this.putEvent = this.db.prepare('INSERT INTO events(at, type, payload) VALUES (?, ?, ?)');
  }

  load() {
    const row = this.db.prepare('SELECT payload FROM state WHERE id=1').get();
    return row ? JSON.parse(row.payload) : null;
  }

  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); publish(() => this.db.exec('COMMIT')); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  save(state, events = [], at = Date.now()) {
    this.tx(() => {
      this.putState.run(at, JSON.stringify(state));
      for (const e of events) this.putEvent.run(at, e.type ?? 'event', JSON.stringify(e));
    });
  }

  addCandles(span, list) {
    this.tx(() => { for (const x of list) this.putCandle.run(span, x.t, x.o, x.h, x.l, x.c, x.v); });
  }

  candles(span, fromMs = 0) {
    return this.db.prepare('SELECT t, o, h, l, c, v FROM candles WHERE span=? AND t>=? ORDER BY t').all(span, fromMs)
      .map(r => ({ t: Number(r.t), o: r.o, h: r.h, l: r.l, c: r.c, v: r.v }));
  }

  firstCandle(span) {
    const r = this.db.prepare('SELECT min(t) AS t FROM candles WHERE span=?').get(span);
    return r?.t != null ? Number(r.t) : null;
  }
  lastCandle(span) {
    const r = this.db.prepare('SELECT max(t) AS t FROM candles WHERE span=?').get(span);
    return r?.t != null ? Number(r.t) : null;
  }

  events(limit = 200) {
    return this.db.prepare('SELECT at, type, payload FROM events ORDER BY id DESC LIMIT ?').all(limit)
      .map(r => ({ at: Number(r.at), type: r.type, ...JSON.parse(r.payload) }));
  }

  backup(file) { this.db.prepare('VACUUM INTO ?').run(file); }
  close() { this.db.close(); }
}
