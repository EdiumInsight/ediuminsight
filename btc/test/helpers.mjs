// Synthetische, reproduceerbare koersreeksen (FICTIEF, alleen voor tests).
import { aggregate } from '../edium/btc/candles.mjs';

export function rng(seed = 42) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Willekeurige wandeling met afwisselende regimes (trend op, zijwaarts, trend neer).
export function synthetic({ days = 260, start = Date.UTC(2026, 0, 5), price = 40000, seed = 7 } = {}) {
  const r = rng(seed), M = 15 * 60e3, n = days * 96, m15 = [];
  let p = price;
  for (let i = 0; i < n; i++) {
    const phase = Math.floor(i / (96 * 20)) % 3, drift = phase === 0 ? 0.00012 : phase === 1 ? 0 : -0.0001;
    const vol = 0.0025 * (1 + 0.5 * Math.sin(i / 700));
    const u = r() + r() + r() - 1.5;
    const o = p, c = Math.max(100, o * (1 + drift + vol * u * 1.4));
    const h = Math.max(o, c) * (1 + r() * vol), l = Math.min(o, c) * (1 - r() * vol);
    m15.push({ t: start + i * M, o, h, l, c, v: 5 + r() * 10 });
    p = c;
  }
  return { m15, h1: aggregate(m15, M, 3600e3), d1: aggregate(m15, M, 86400e3) };
}

// Productrespons zoals CoinbaseClient.product() die teruggeeft bij een echte, geldige Coinbase-respons
// (velden vastgelegd op 20-12-2026, zie MARKTEN-02 bewijs/coinbase-product-btc-eur-2026-12-20.json).
export function productOk(over = {}) {
  return { productId: 'BTC-EUR', price: 43961.47, baseIncrement: 1e-8, quoteIncrement: 0.01, baseMinSize: 1e-8, status: 'online',
    tradingDisabled: false, isDisabled: false, cancelOnly: false, viewOnly: false, limitOnly: false, postOnly: false, auctionMode: false, ...over };
}
