import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const js=readFileSync(new URL('../edium/btc/public/btc.js',import.meta.url),'utf8');
function page(cloud,raw,head){
  const calls=[];
  const window=cloud?{EDIUM_STATUS_URL:'https://raw.githubusercontent.com/EdiumInsight/ediuminsight/data/data/btc/status.json'}:{};
  const fetch=async path=>{calls.push(path);return {ok:true,json:async()=>path.includes('api.github.com')?head:raw}};
  const load=runInNewContext('let S,fetchError,fetchedAt;'+js.slice(js.indexOf('let checking'),js.indexOf('load(); setInterval'))+';async()=>{await load();return S}',{window,fetch,render(){},AbortSignal});
  return {calls,load};
}
const tick=ms=>({lastRun:Date.now()-ms,product:'BTC-EUR',snapshot:{mode:'paper',books:{official:{}}}});
test('Pages haalt oude cache in, zonder terugval bij de volgende verversing',async()=>{
 const fresh=tick(0),p=page(true,tick(3600000),fresh);
 assert.equal(await p.load(),fresh); assert.equal(await p.load(),fresh);
 assert.equal(p.calls.filter(s=>s.includes('api.github.com')).length,1);
});
test('lokale pagina raadpleegt geen GitHub, ook bij vertraging',async()=>{
 const p=page(false,tick(3600000),tick(0));await p.load();assert.deepEqual(p.calls,['/api/btc/status']);
});
test('ongeldig product of oudere API-respons vervangt de meting niet',async()=>{
 const old=tick(3600000);
 for(const x of [{...tick(0),product:'ETH-EUR'},tick(7200000)])assert.equal(await page(true,old,x).load(),old);
});
