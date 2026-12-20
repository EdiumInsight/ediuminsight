// Lokale, alleen-lezen server voor het BTC-overzicht. Alleen GET, alleen 127.0.0.1, eigen poort (4319),
// zodat de bestaande Edium-server (4318) en de FX-demo niet geraakt worden.
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {collect} from './feed.mjs';
import {fxStatus} from './fx.mjs';
import { paths, cycle } from './run.mjs';
import { BtcStore } from './store.mjs';
import { buildReport } from './reports.mjs';

const PORT = Number(process.env.EDIUM_BTC_PORT || 4319);
const pub = fileURLToPath(new URL('./public/', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const P = paths();
let feed;

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'" });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

function withStore(fn) {
  if (!existsSync(P.db)) return null;
  const s = new BtcStore(P.db);
  try { return fn(s); } finally { s.close(); }
}

export const server = createServer((req, res) => {
  try {
    const host = req.headers.host;
    if (!['127.0.0.1', 'localhost'].some(n => host === `${n}:${PORT}`) || req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'Alleen lokale toegang.' });
    if (req.method !== 'GET') return send(res, 405, { error: 'Alleen lezen.' });
    const url = new URL(req.url, 'http://localhost'), path = url.pathname;
    if(path==='/api/fx')return fxStatus().then(x=>send(res,200,x)).catch(()=>send(res,503,{error:'Geen actuele OANDA-demo'}));
    if(path==='/api/quote')return send(res,200,feed?.get()??null);
    if(path==='/markets.js')return send(res,200,readFileSync(join(pub,'markets.js')),'text/javascript');
    if (path === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (path === '/' || path === '/btc.html') return send(res, 200, readFileSync(join(pub, 'btc.html')), types['.html']);
    if (path === '/config.js') return send(res, 200, 'window.EDIUM_STATUS_URL = null;', 'text/javascript');
    if (path === '/btc.js' || path === '/btc.css') return send(res, 200, readFileSync(join(pub, path.slice(1))), types[path.slice(path.lastIndexOf('.'))]);
    if (path === '/api/btc/status') return existsSync(P.status) ? send(res, 200, JSON.parse(readFileSync(P.status, 'utf8'))) : send(res, 503, { error: 'Nog geen BTC-status: start de runner.' });
    if (path === '/api/btc/report') {
      const type = ['day', 'week', 'month'].includes(url.searchParams.get('period')) ? url.searchParams.get('period') : 'week';
      const S = withStore(s => s.load());
      return S ? send(res, 200, buildReport(S, type, Date.now()).json) : send(res, 503, { error: 'Geen toestand' });
    }
    if (path === '/api/btc/weeks') {
      const S = withStore(s => s.load());
      if (!S) return send(res, 503, { error: 'Geen toestand' });
      const strip = w => ({ week: w.label, strategy: w.strategy, partial: w.partial, startEq: w.startEq, endEq: w.endEq, pnl: w.pnl, pct: w.pct,
        maxDdPct: w.maxDdPct, trades: w.stats?.trades, profitFactor: w.stats?.profitFactor, exposure: w.exposure, weekLocked: w.weekLocked });
      return send(res, 200, Object.fromEntries(Object.entries(S.weeks).map(([k, v]) => [k, v.map(strip)])));
    }
    if (path === '/api/btc/events') return send(res, 200, withStore(s => s.events(200)) ?? []);
    return send(res, 404, { error: 'Niet gevonden.' });
  } catch (e) { return send(res, 500, { error: e.message }); }
});

export function start(){
  server.listen(PORT,'127.0.0.1',()=>{
    feed=collect(P.data);
    console.log('Edium lokaal',PORT);
    async function run(){
      try { await cycle({P}); } catch {console.warn('Cyclus niet bevestigd');}
      setTimeout(run,60000);
    }
    void run();
  });
}

if(process.argv[1]===fileURLToPath(import.meta.url))start();
