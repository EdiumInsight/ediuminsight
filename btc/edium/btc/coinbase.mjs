// Coinbase Advanced Trade API-client.
//  - Publieke marktdata (candles, product, orderboek) zonder sleutel: /api/v3/brokerage/market/...
//  - Geauthenticeerde aanroepen met een CDP API-sleutel (JWT per verzoek, ES256 of Ed25519).
// Sleutels komen ALLEEN uit omgevingsvariabelen en worden nooit gelogd.
//   COINBASE_API_KEY_NAME     bijv. organizations/{org}/apiKeys/{id}  (of de key-id bij Ed25519)
//   COINBASE_API_PRIVATE_KEY  PEM (EC) of base64 (Ed25519)
// Documentatie: https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/rest-api
import { createPrivateKey, randomBytes, sign } from 'node:crypto';

export const HOST = 'api.coinbase.com';
const BASE = `https://${HOST}/api/v3/brokerage`;
export const GRANULARITY = Object.freeze({ m15: ['FIFTEEN_MINUTE', 900], h1: ['ONE_HOUR', 3600], d1: ['ONE_DAY', 86400] });
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class CoinbaseError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; }
}

// ---------- JWT (CDP API-sleutel) ----------
const b64url = b => Buffer.from(b).toString('base64url');

export function loadKey(privateKey) {
  if (!privateKey) throw new Error('Geen privésleutel');
  const text = privateKey.replace(/\\n/g, '\n').trim();
  if (text.includes('BEGIN')) return { key: createPrivateKey(text), alg: 'ES256' };
  const raw = Buffer.from(text, 'base64');
  if (raw.length !== 64 && raw.length !== 32) throw new Error('Onbekend sleutelformaat');
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw.subarray(0, 32)]);
  return { key: createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }), alg: 'EdDSA' };
}

// uri = "METHOD api.coinbase.com/api/v3/brokerage/..." (zonder querystring)
export function buildJwt(keyName, keyObj, method, path, now = Date.now()) {
  const header = { alg: keyObj.alg, kid: keyName, nonce: randomBytes(16).toString('hex'), typ: 'JWT' };
  const t = Math.floor(now / 1000);
  const payload = { iss: 'cdp', sub: keyName, nbf: t, exp: t + 120, uri: `${method} ${HOST}${path.split('?')[0]}` };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = keyObj.alg === 'ES256'
    ? sign('sha256', Buffer.from(input), { key: keyObj.key, dsaEncoding: 'ieee-p1363' })
    : sign(null, Buffer.from(input), keyObj.key);
  return `${input}.${b64url(sig)}`;
}

// ---------- Client ----------
export class CoinbaseClient {
  constructor({ fetchImpl = globalThis.fetch, keyName = process.env.COINBASE_API_KEY_NAME,
    privateKey = process.env.COINBASE_API_PRIVATE_KEY, product = 'BTC-EUR', retries = 3 } = {}) {
    this.fetch = fetchImpl; this.productId = product; this.retries = retries;
    this.keyName = keyName || null;
    this.keyObj = keyName && privateKey ? loadKey(privateKey) : null;
  }

  get hasKey() { return !!this.keyObj; }

  async request(method, path, { body, auth = false } = {}) {
    const url = `${BASE}${path}`;
    for (let attempt = 1; ; attempt++) {
      const headers = { 'Content-Type': 'application/json', 'User-Agent': 'edium-insight-btc/1.0' };
      if (auth) {
        if (!this.keyObj) throw new CoinbaseError('Geen API-sleutel ingesteld', 0);
        headers.Authorization = `Bearer ${buildJwt(this.keyName, this.keyObj, method, `/api/v3/brokerage${path}`)}`;
      }
      let res;
      try {
        res = await this.fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
      } catch (e) {
        if (attempt >= this.retries) throw new CoinbaseError('Netwerkfout: ' + e.message, 0);
        await sleep(500 * 2 ** attempt); continue;
      }
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* geen JSON */ }
      if (res.ok) return json;
      if ((res.status === 429 || res.status >= 500) && attempt < this.retries) { await sleep(500 * 2 ** attempt); continue; }
      throw new CoinbaseError(`Coinbase ${method} ${path} -> HTTP ${res.status}`, res.status, json ?? text.slice(0, 300));
    }
  }

  // ----- publiek -----
  // Ruwe velden zonder aannames: ontbreekt een veld, dan null (niet 'false' of 0). Beoordeling in productCheck().
  async product() {
    const p = await this.request('GET', `/market/products/${this.productId}`);
    const num = v => (v === '' || v == null || !Number.isFinite(+v) || +v <= 0 ? null : +v);
    const bool = v => (typeof v === 'boolean' ? v : null);
    if (!p || typeof p !== 'object') return null;
    return { productId: typeof p.product_id === 'string' ? p.product_id : null, price: num(p.price),
      baseIncrement: num(p.base_increment), quoteIncrement: num(p.quote_increment), baseMinSize: num(p.base_min_size),
      status: typeof p.status === 'string' ? p.status : null, tradingDisabled: bool(p.trading_disabled),
      isDisabled: bool(p.is_disabled), cancelOnly: bool(p.cancel_only), viewOnly: bool(p.view_only),
      limitOnly: bool(p.limit_only), postOnly: bool(p.post_only), auctionMode: bool(p.auction_mode) };
  }

  async bestBidAsk() {
    const j = await this.request('GET', `/market/product_book?product_id=${this.productId}&limit=1`);
    const b = j?.pricebook;
    return { bid: +b?.bids?.[0]?.price, ask: +b?.asks?.[0]?.price, time: Date.parse(b?.time) || Date.now() };
  }

  // Max. 350 candles per verzoek. start/end in seconden.
  async candles(span, startMs, endMs) {
    const [g, sec] = GRANULARITY[span], out = new Map();
    let end = Math.floor(endMs / 1000);
    const start = Math.floor(startMs / 1000);
    while (end > start) {
      const a = Math.max(start, end - sec * 300);
      const j = await this.request('GET', `/market/products/${this.productId}/candles?start=${a}&end=${end}&granularity=${g}&limit=350`);
      for (const c of j?.candles ?? []) {
        const x = { t: +c.start * 1000, o: +c.open, h: +c.high, l: +c.low, c: +c.close, v: +c.volume };
        out.set(x.t, x);
      }
      end = a;
      if (end > start) await sleep(150);
    }
    return [...out.values()].sort((x, y) => x.t - y.t);
  }

  // ----- geauthenticeerd -----
  keyPermissions() { return this.request('GET', '/key_permissions', { auth: true }); }
  transactionSummary() { return this.request('GET', '/transaction_summary?product_type=SPOT', { auth: true }); }
  previewOrder(body) { const { client_order_id, ...rest } = body; return this.request('POST', '/orders/preview', { body: rest, auth: true }); }
  createOrder(body) { return this.request('POST', '/orders', { body, auth: true }); }
  cancelOrders(ids) { return this.request('POST', '/orders/batch_cancel', { body: { order_ids: ids }, auth: true }); }
  getOrder(id) { return this.request('GET', `/orders/historical/${encodeURIComponent(id)}`, { auth: true }); }
  listOpenOrders() { return this.request('GET', `/orders/historical/batch?product_ids=${this.productId}&order_status=OPEN`, { auth: true }); }
  accounts() { return this.request('GET', '/accounts?limit=250', { auth: true }); }
}

// Orderbody met verplichte bracket (TP/SL hangt aan de instaporder, zelfde grootte).
// https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/guides/orders
export function bracketOrderBody({ clientOrderId, product = 'BTC-EUR', qty, type, limitPrice, stop, target, baseIncrement = 1e-8, quoteIncrement = 0.01 }) {
  if (!(stop > 0) || !(target > 0)) throw new Error('Weigering: order zonder stop-loss of take-profit');
  if (!(qty > 0)) throw new Error('Weigering: hoeveelheid ongeldig');
  const dp = inc => Math.max(0, Math.round(-Math.log10(inc)));
  const size = qty.toFixed(dp(baseIncrement)), px = v => v.toFixed(dp(quoteIncrement));
  if (type === 'limit' && !(stop < limitPrice && limitPrice < target)) throw new Error('Weigering: SL/TP aan verkeerde kant');
  const order_configuration = type === 'limit'
    ? { limit_limit_gtc: { base_size: size, limit_price: px(limitPrice), post_only: true } }
    : { market_market_ioc: { base_size: size } };
  return { client_order_id: clientOrderId, product_id: product, side: 'BUY', order_configuration,
    attached_order_configuration: { trigger_bracket_gtc: { limit_price: px(target), stop_trigger_price: px(stop) } } };
}

// Futures-order (perpetual-style, CDE) met bracket. ⚠️ Te verifiëren vóór live: base_size = aantal contracten,
// en of attached TP/SL op CDE-futures wordt geaccepteerd (anders: aparte trigger_bracket_gtc als reduce-only na de fill).
export function futuresBracketOrderBody({ clientOrderId, product = 'BIP-20DEC30-CDE', side, contracts, type, limitPrice, stop, target, quoteIncrement = 5 }) {
  if (!(stop > 0) || !(target > 0)) throw new Error('Weigering: order zonder stop-loss of take-profit');
  if (!['long', 'short'].includes(side)) throw new Error('Weigering: richting onbekend');
  if (!(Number.isInteger(contracts) && contracts >= 1)) throw new Error('Weigering: aantal contracten moet een geheel getal ≥ 1 zijn');
  const d = side === 'short' ? -1 : 1, ref = type === 'limit' ? limitPrice : null;
  if (ref != null && !(d * (ref - stop) > 0 && d * (target - ref) > 0)) throw new Error('Weigering: SL/TP aan verkeerde kant');
  const px = v => (Math.round(v / quoteIncrement) * quoteIncrement).toFixed(2);
  const order_configuration = type === 'limit'
    ? { limit_limit_gtc: { base_size: String(contracts), limit_price: px(limitPrice), post_only: true } }
    : { market_market_ioc: { base_size: String(contracts) } };
  return { client_order_id: clientOrderId, product_id: product, side: d > 0 ? 'BUY' : 'SELL', order_configuration,
    attached_order_configuration: { trigger_bracket_gtc: { limit_price: px(target), stop_trigger_price: px(stop) } } };
}

// MARKTEN-02: product alleen bruikbaar als het expliciet online en verhandelbaar bevestigd is.
// Geeft null bij een geldige bevestiging, anders een leesbare reden. Ontbrekend, leeg of null telt als niet bevestigd.
export function productCheck(pr, product = 'BTC-EUR') {
  if (!pr || typeof pr !== 'object') return 'Productrespons ontbreekt';
  if (pr.productId !== product) return `Productrespons onvolledig of ander product (${pr.productId ?? 'geen product_id'})`;
  if (pr.status !== 'online') return `Productstatus niet bevestigd (${pr.status == null ? 'ontbreekt' : pr.status === '' ? 'leeg' : pr.status})`;
  if (pr.tradingDisabled !== false) return pr.tradingDisabled === true ? 'Handel uitgeschakeld' : 'Handelsstatus ontbreekt of ongeldig';
  for (const [k, label] of [['isDisabled', 'product uitgeschakeld'], ['cancelOnly', 'alleen annuleren'], ['viewOnly', 'alleen bekijken'],
    ['limitOnly', 'alleen limietorders'], ['postOnly', 'alleen post-only'], ['auctionMode', 'veilingmodus']]) {
    if (pr[k] === true) return 'Product beperkt: ' + label;
    if (pr[k] !== false) return `Handelsstatus onvolledig (${k} ontbreekt)`;
  }
  for (const k of ['baseIncrement', 'quoteIncrement', 'baseMinSize'])
    if (!(Number.isFinite(pr[k]) && pr[k] > 0)) return `Productrespons onvolledig (${k})`;
  return null;
}
