// MARKTEN-03 · herhaalde Windows-proef voor Codex (bestandsslot en gelijktijdigheid). Alleen tijdelijke bestanden.
//   node btc/test/windows-proef.mjs [herhalingen=5]
// Draait per herhaling de Windows-sloten (50 ms … 3 s en 8 s), de stresstest (3×) en de slottests met afzonderlijke
// processen, en schrijft een samenvatting met Node-versie, OS, aantallen, duur en alle '# windows'/'# stress'-regels.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import os from 'node:os';
const here = dirname(fileURLToPath(import.meta.url)), n = +(process.argv[2] ?? 5), runs = [];
for (let i = 1; i <= n; i++) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', join(here, 'atomic.test.mjs'), join(here, 'lock.test.mjs')], { encoding: 'utf8', env: { ...process.env } });
  const num = k => +(r.stdout.match(new RegExp(`^# ${k} (\\d+)`, 'm'))?.[1] ?? NaN);
  runs.push({ herhaling: i, exit: r.status, tests: num('tests'), pass: num('pass'), fail: num('fail'), skipped: num('skipped'), ms: Date.now() - t0,
    regels: r.stdout.split('\n').filter(l => /# (windows|stress|slot)/.test(l)), mislukt: r.stdout.split('\n').filter(l => /^not ok/.test(l)) });
  console.log(`herhaling ${i}: ${runs.at(-1).pass}/${runs.at(-1).tests} geslaagd, ${runs.at(-1).fail} mislukt, ${runs.at(-1).skipped} overgeslagen, ${runs.at(-1).ms} ms`);
}
const out = { node: process.version, os: `${os.type()} ${os.release()} ${os.arch()}`, cpu: os.cpus()[0]?.model, herhalingen: runs };
writeFileSync(join(process.cwd(), `windows-proef-${Date.now()}.json`), JSON.stringify(out, null, 2));
process.exitCode = runs.some(r => r.fail > 0 || r.exit !== 0) ? 1 : 0;
