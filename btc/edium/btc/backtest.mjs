// Backtest en walk-forward voor de BTC-module, met dezelfde engine als paper (dus dezelfde kosten,
// fills, SL/TP, weekreset en strategiekeuze).
//
//   node edium/btc/backtest.mjs --months 12            historie ophalen bij Coinbase (cache in data/btc/btc.sqlite)
//   node edium/btc/backtest.mjs --months 12 --offline  alleen de cache gebruiken
//   node edium/btc/backtest.mjs --synthetic            fictieve reeks (alleen techniektest, GEEN uitspraak over winst)
//
// Uitvoer: research/walk-forward/<datum>/btc-backtest.json en .md in de map van deze kandidaat.
// De parameters (versie 1.0.0) zijn vooraf vastgelegd en worden hier NIET geoptimaliseerd:
// elke periode is daarmee out-of-sample voor deze versie. Vensters van 4 weken tonen de stabiliteit.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config as cfg } from './config.mjs';
import { CoinbaseClient } from './coinbase.mjs';
import { BtcStore } from './store.mjs';
import { paths } from './run.mjs';
import { newEngine, processBars } from './engine.mjs';
import { combineWeeks } from './metrics.mjs';
import { NAMES, VERSIONS } from './strategies.mjs';
import { localDate } from './time.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] ?? true : d; };

export async function loadHistory({ months, offline, synthetic, now = Date.now() }) {
  if (synthetic) {
    const { synthetic: gen } = await import('../../test/helpers.mjs');
    return { ...gen({ days: 30 * months + 220 }), source: 'FICTIEF (synthetisch)' };
  }
  const P = paths(), store = new BtcStore(P.db), D = 86400e3;
  try {
    const from = now - (months * 30 + 220) * D;
    if (!offline) {
      const c = new CoinbaseClient({ product: cfg.product });
      store.addCandles('d1', await c.candles('d1', from - 10 * D, now));
      store.addCandles('h1', await c.candles('h1', from, now));
      store.addCandles('m15', await c.candles('m15', now - months * 30 * D - 2 * D, now));
    }
    return { d1: store.candles('d1', 0), h1: store.candles('h1', from), m15: store.candles('m15', now - months * 30 * D - 2 * D), source: 'Coinbase Advanced BTC-EUR' };
  } finally { store.close(); }
}

export function runBacktest(data, months) {
  const S = newEngine(cfg);
  const end = data.m15.at(-1).t + cfg.bar.m15, startAt = end - months * 30 * 86400e3;
  processBars(S, data, end, cfg, { startAt });
  const keys = ['official', 'benchmark', ...S.strategies];
  const full = k => S.weeks[k].filter(w => !w.partial);
  const summary = Object.fromEntries(keys.map(k => [k, combineWeeks(full(k))]));
  // Stabiliteit: blokken van 4 weken
  const blocks = k => { const w = full(k), out = []; for (let i = 0; i + 4 <= w.length; i += 4) out.push(w.slice(i, i + 4).reduce((a, x) => a + x.pnl, 0)); return out; };
  const weeksBeatBH = k => { const a = full(k), b = full('benchmark'); return a.filter((w, i) => b[i] && w.pnl >= b[i].pnl).length; };
  return { S, summary, blocks: Object.fromEntries(keys.map(k => [k, blocks(k)])), beat: Object.fromEntries(keys.map(k => [k, weeksBeatBH(k)])),
    weeks: full('official').length, from: startAt, to: end, championLog: S.championLog };
}

function md(res, source) {
  const f = v => (v == null || !Number.isFinite(v) ? 'n.b.' : v.toFixed(2));
  const L = [`# BTC-backtest versie ${cfg.version} (${source})`, '',
    `Periode ${localDate(res.from)} t/m ${localDate(res.to)}, ${res.weeks} volledige weken. Elke week start elk boek met € ${cfg.weekCapital}.`,
    `Kosten: maker ${cfg.fees.maker * 100}%, taker ${cfg.fees.taker * 100}%, plus ${cfg.halfSpreadBps + cfg.slippageBps} bp spread/slippage per taker-kant.`, '',
    '| Boek | Som weekresultaten | Gem. week | Trades | Winst% | Profit factor | Expectancy | Sortino | Max. DD (som) | Weken ≥ kopen-en-houden |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'];
  for (const [k, s] of Object.entries(res.summary)) {
    L.push(`| ${NAMES[k] ?? k}${VERSIONS[k] ? ' ' + VERSIONS[k] : ''} | € ${f(s.pnl)} | ${f(s.avgWeekPct * 100)}% | ${s.trades} | ${f(s.winRate * 100)} | ${f(s.profitFactor)} | € ${f(s.expectancy)} | ${f(s.sortino)} | € ${f(s.maxDdEur)} | ${k === 'benchmark' ? '–' : res.beat[k] + '/' + res.weeks} |`);
  }
  L.push('', 'Resultaat per blok van 4 weken (stabiliteit):', '');
  for (const [k, b] of Object.entries(res.blocks)) L.push(`- ${NAMES[k] ?? k}: ${b.map(v => '€ ' + v.toFixed(0)).join(' · ') || 'te weinig weken'}`);
  L.push('', 'Strategiewissels (officieel boek):', '');
  for (const c of res.championLog.slice().reverse()) if (c.from !== c.to) L.push(`- ${localDate(c.t)}: ${c.from} → ${c.to}`);
  L.push('', 'Lees dit als onderzoek, niet als belofte. Een backtest op candles kent geen orderboek, gedeeltelijke fills of uitval. Parameters zijn vooraf vastgelegd; latere aanpassingen na het zien van deze uitkomst maken een nieuwe versie en een nieuwe meetreeks.');
  return L.join('\n');
}

async function main() {
  const months = Number(arg('--months', 12)), synthetic = !!arg('--synthetic', false), offline = !!arg('--offline', false);
  const data = await loadHistory({ months, offline, synthetic });
  const res = runBacktest(data, months);
  const dir = join(paths().home, 'research', 'walk-forward', localDate(Date.now()));
  mkdirSync(dir, { recursive: true });
  const name = synthetic ? 'btc-backtest-FICTIEF' : 'btc-backtest';
  writeFileSync(join(dir, name + '.json'), JSON.stringify({ source: data.source, version: cfg.version, ...res, S: undefined }, null, 2));
  writeFileSync(join(dir, name + '.md'), md(res, data.source));
  console.log(md(res, data.source));
}

if (process.argv[1]?.endsWith('backtest.mjs')) main().catch(e => { console.error('FOUT: ' + e.message); process.exitCode = 1; });
