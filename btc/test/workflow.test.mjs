// MARKTEN-02 · technische controle GitHub-workflow en runner-uitvoer. Geen netwerk: fetch wordt in het kindproces geblokkeerd.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
// MARKTEN-03: regeleinden normaliseren (Windows-checkout met core.autocrlf levert CRLF); inhoudelijke toetsen
// draaien op beide varianten (zie 'LF en CRLF' hieronder).
const norm = t => t.replace(/\r\n/g, '\n');
const raw = readFileSync(join(root, '.github/workflows/btc-bot.yml'), 'utf8');
const wf = norm(raw);

test('workflow: kopieën in btc/github-workflows zijn inhoudelijk gelijk aan .github/workflows', () => {
  for (const f of ['btc-bot.yml', 'btc-pages.yml'])
    assert.equal(norm(readFileSync(join(root, 'btc/github-workflows', f), 'utf8')), norm(readFileSync(join(root, '.github/workflows', f), 'utf8')), f);
});

function checkWorkflow(wf) {
  const testStep = wf.slice(wf.indexOf('- name: Test voor verwerking'), wf.indexOf('- name: Toestand laden'));
  for (const k of ["EDIUM_BTC_START: ''", "EDIUM_BTC_MARKET: ''", 'EDIUM_BTC_HOME: ${{ runner.temp }}']) assert.ok(testStep.includes(k), k);
  assert.match(wf, /concurrency:\s*\n\s*group: edium-btc\s*\n\s*cancel-in-progress: false/);
  assert.match(wf, /--force-with-lease=refs\/heads\/data:\$\{\{ steps\.restore\.outputs\.head \}\}/);
  for (const step of ['Dagelijkse back-up', 'Toestand opslaan', 'Keepalive'])
    assert.match(wf.slice(wf.indexOf(step)), /^.*\n\s*if: always\(\) && steps\.restore\.outcome == 'success'/, step);
  assert.match(wf, /find "\$d" \\\( -name 'cycle\.lock' -o -name 'cycle-lock\.sqlite\*' -o -name '\*\.tmp' \\\) -delete/);
  assert.match(wf, /name: Bot-cyclus\n\s*run: node btc\/edium\/btc\/run\.mjs once/, 'foutmeldingen via run.mjs (exitcode, ::error)');
}
test('workflow: tests zonder bot-omgeving, één cyclus tegelijk, opslaan alleen na geslaagd laden, geen slot/tmp in data-branch', () => checkWorkflow(wf));
test('workflow: zelfde inhoudelijke toetsen slagen met LF en met CRLF', () => {
  const lf = wf, crlf = wf.replace(/\n/g, '\r\n');
  assert.ok(crlf.includes('\r\n') && !lf.includes('\r'));
  checkWorkflow(norm(lf)); checkWorkflow(norm(crlf));
  assert.equal(norm(crlf), lf);
});

test('runner in GitHub Actions: mislukte cyclus geeft exitcode 1, foutannotatie en samenvatting; geen netwerkverbinding', () => {
  const home = mkdtempSync(join(tmpdir(), 'btc-gh-')), summary = join(home, 'summary.md');
  writeFileSync(summary, '');
  const block = 'data:text/javascript,' + encodeURIComponent("globalThis.__calls=[];globalThis.fetch=async u=>{globalThis.__calls.push(String(u));throw new Error('netwerk geblokkeerd in test')};");
  const r = spawnSync(process.execPath, ['--import', block, join(root, 'btc/edium/btc/run.mjs'), 'once'], {
    env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary, EDIUM_BTC_HOME: home, EDIUM_BTC_START: '', EDIUM_BTC_MARKET: 'futures', NTFY_TOPIC: '' },
    encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /::error title=Edium BTC::/);
  assert.match(readFileSync(summary, 'utf8'), /Bevestigd \| nee/);
  const st = JSON.parse(readFileSync(join(home, 'data/btc/status.json'), 'utf8'));
  assert.equal(st.ok, false); assert.ok(st.lastError);
});

test('geen verbinding met handelsdiensten: runner gebruikt geen sleutel en geen orderroutes', () => {
  const run = readFileSync(join(root, 'btc/edium/btc/run.mjs'), 'utf8');
  assert.doesNotMatch(run, /live-broker|createOrder|previewOrder|\/orders/);
  assert.match(run, /new CoinbaseClient\(\{ product: baseCfg\.product, keyName:null, privateKey:null \}\)/);
  const pub = readFileSync(join(root, 'btc/edium/btc/public/markets.js'), 'utf8');
  assert.match(pub, /if\(!cloud\)\{try\{const r=await fetch\("\/api\/fx"/, 'openbare pagina vraagt geen FX op (alleen lokaal)');
  assert.equal((pub.match(/\/api\/fx/g) ?? []).length, 1, 'één FX-aanroep, binnen !cloud');
});
