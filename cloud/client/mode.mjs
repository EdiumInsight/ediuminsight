// MARKTEN-04 · modus van de desktopapp. Standaard bij een geconfigureerde cloud: REMOTE CLIENT / ALLEEN LEZEN.
// Is de cloud onbereikbaar, dan OFFLINE / ALLEEN LEZEN: de desktop start nooit zelf een (tweede) engine voor de centrale
// simulatie of de OANDA-rekening. Overname kan alleen via een expliciete overdracht (beheer-CLI op de cloudhost + lease).
export const MODES = { REMOTE: 'REMOTE CLIENT / ALLEEN LEZEN', OFFLINE: 'OFFLINE / ALLEEN LEZEN', LOCAL: 'LOKAAL (eigen reeks, geen cloud geconfigureerd)' };
export async function decideMode({ cloud, fetchImpl = fetch, timeoutMs = 4000 } = {}) {
  if (!cloud?.url) return { mode: MODES.LOCAL, startLocalEngine: true, detail: 'geen cloud geconfigureerd: bestaande lokale training (aparte meetreeks)' };
  try {
    const r = await fetchImpl(new URL('/api/engine', cloud.url), { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: cloud.token ? { authorization: 'Bearer ' + cloud.token } : {} });
    if (!r.ok) return { mode: MODES.OFFLINE, startLocalEngine: false, detail: `cloud antwoordt met HTTP ${r.status}; geen lokale engine` };
    const j = await r.json();
    return { mode: MODES.REMOTE, startLocalEngine: false, holder: j.holder, detail: j.holder ? `centrale engine: ${j.holder.site}` : 'cloud bereikbaar, geen actieve engine; geen lokale overname zonder overdracht' };
  } catch (e) { return { mode: MODES.OFFLINE, startLocalEngine: false, detail: 'cloud niet bereikbaar (' + (e.name === 'TimeoutError' ? 'time-out' : 'netwerk') + '); geen lokale engine gestart' }; }
}
