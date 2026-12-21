// Only cloud cycles have a lease. The context follows asynchronous retries.
import { AsyncLocalStorage } from 'node:async_hooks';
const current = new AsyncLocalStorage();
export const withOwner = (valid, run, guard) => current.run({valid, guard}, run);
export function requireOwner() {
  const valid = current.getStore()?.valid;
  if (valid && !valid()) throw Object.assign(new Error('Worker heeft geen geldige lease meer'), { code: 'EDIUM_OWNER_LOST' });
}

// Only synchronous final operations belong inside the authority lock.
export function publish(fn) {
  requireOwner();
  const ctx = current.getStore();
  if (!ctx) return fn();
  if (!ctx.guard) throw Object.assign(new Error('Geen gedeelde schrijfbeveiliging'), {code:'EDIUM_OWNER_LOST'});
  return ctx.guard(() => { requireOwner(); return fn(); });
}
