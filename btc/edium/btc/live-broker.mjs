// Live-uitvoering via Coinbase. GEBLOKKEERD tot alle drie de sloten open zijn:
//   1. config.mode === 'live'
//   2. omgevingsvariabele EDIUM_BTC_LIVE === 'JA-ECHT-GELD'
//   3. data/btc/live-approval.json met handmatige goedkeuring van de eigenaar, maximaal 7 dagen oud,
//      en een maximum per order in EUR
// Daarnaast: de API-sleutel mag GEEN transfer-recht hebben en moet trade-recht hebben.
// Deze module wordt in de paperfase niet aangeroepen voor orders.
import { existsSync, readFileSync } from 'node:fs';
import { bracketOrderBody, futuresBracketOrderBody } from './coinbase.mjs';

export function liveLocks({ cfg, env = process.env, approvalFile, now = Date.now() }) {
  const open = [], closed = [];
  (cfg.mode === 'live' ? open : closed).push('config.mode is niet "live"');
  (env.EDIUM_BTC_LIVE === 'JA-ECHT-GELD' ? open : closed).push('EDIUM_BTC_LIVE is niet gezet');
  let approval = null;
  try { approval = approvalFile && existsSync(approvalFile) ? JSON.parse(readFileSync(approvalFile, 'utf8')) : null; } catch { approval = null; }
  const fresh = approval && approval.approvedBy && Number.isFinite(Date.parse(approval.approvedAt))
    && now - Date.parse(approval.approvedAt) <= 7 * 86400e3 && approval.maxOrderEur > 0;
  (fresh ? open : closed).push('geen geldige handmatige goedkeuring (live-approval.json)');
  return { allowed: closed.length === 0, closed, approval: fresh ? approval : null };
}

export class CoinbaseBroker {
  constructor({ client, cfg, approvalFile, env = process.env, log = () => {} }) {
    this.client = client; this.cfg = cfg; this.approvalFile = approvalFile; this.env = env; this.log = log;
    this.checked = false;
  }

  async startupChecks() {
    const p = await this.client.keyPermissions();
    if (p.can_transfer) throw new Error('STOP: API-sleutel heeft transfer-rechten. Maak een sleutel zonder transfer.');
    if (!p.can_view) throw new Error('STOP: API-sleutel heeft geen view-rechten.');
    this.canTrade = !!p.can_trade;
    this.checked = true;
    return p;
  }

  assertLive(order) {
    const l = liveLocks({ cfg: this.cfg, env: this.env, approvalFile: this.approvalFile });
    if (!l.allowed) throw new Error('Live geblokkeerd: ' + l.closed.join('; '));
    if (!this.checked || !this.canTrade) throw new Error('Live geblokkeerd: sleutelrechten niet gecontroleerd of geen trade-recht');
    const eur = order.qty * order.price;
    if (eur > l.approval.maxOrderEur) throw new Error(`Live geblokkeerd: order €${eur.toFixed(2)} boven goedgekeurd maximum €${l.approval.maxOrderEur}`);
  }

  body(order, clientOrderId) {
    if (this.cfg.market === 'futures') return futuresBracketOrderBody({ clientOrderId, product: this.cfg.futuresProduct, side: order.side,
      contracts: Math.round(order.qty / 0.01), type: order.type, limitPrice: order.price, stop: order.stop, target: order.target });
    return bracketOrderBody({ clientOrderId, product: this.cfg.product, qty: order.qty, type: order.type,
      limitPrice: order.price, stop: order.stop, target: order.target,
      baseIncrement: this.cfg.baseIncrement, quoteIncrement: this.cfg.quoteIncrement });
  }

  // Alleen controle bij Coinbase, voert niets uit. Mag in paper met een view-sleutel.
  async preview(order, clientOrderId) {
    const res = await this.client.previewOrder(this.body(order, clientOrderId));
    const errs = res?.errs ?? [];
    return { ok: errs.length === 0, errs, fee: res?.commission_total, raw: res };
  }

  // Echte order. client_order_id is deterministisch (boek + signaaltijd): herhalen geeft geen tweede order.
  async place(order, clientOrderId) {
    this.assertLive(order);
    const pv = await this.preview(order, clientOrderId);
    if (!pv.ok) throw new Error('Preview geweigerd: ' + JSON.stringify(pv.errs));
    const res = await this.client.createOrder(this.body(order, clientOrderId));
    if (!res?.success) throw new Error('Order geweigerd: ' + JSON.stringify(res?.error_response ?? res));
    this.log({ type: 'live-order', clientOrderId, orderId: res.success_response?.order_id });
    return res;
  }
}
