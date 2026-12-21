import test from 'node:test';
import assert from 'node:assert/strict';
import {fxView,fxReadiness} from '../edium/btc/fx.mjs';
import {parseTick} from '../edium/btc/feed.mjs';
import {processBars,newEngine} from '../edium/btc/engine.mjs';
import {config} from '../edium/btc/config.mjs';
import {synthetic} from './helpers.mjs';
const now=Date.now();
test("Coinbase rejects late, crossed, wrong and future ticks",()=>{
 const x={time:new Date(now).toISOString(),product_id:"BTC-EUR",price:99,best_bid:98,best_ask:100};
 assert.equal(parseTick(x,now).bid,98);
 for(const bad of [{best_ask:97},{price:NaN},{product_id:"BTC-USD"}])assert.equal(parseTick({...x,...bad},now),null);
 for(const t of [now-2000,now+31000])assert.equal(parseTick(x,t),null);
});
test("FX demo fail closed without current independent confirmation",()=>{
 const d={fresh:true,live:false,at:now,open:0,positions:[],confirmation:{confirmedAt:now,fresh:true,open:0,positions:[],protected:true}};
 assert.equal(fxView(d,now).net,null);
 assert.equal(fxView(d,now).open,0);
 assert.equal(fxView({...d,open:1},now).open,null);
 assert.throws(()=>fxView({...d,live:true},now));
 assert.throws(()=>fxView(d,now+45000));
});
test("No pending entry during blocked cycle",()=>{
 const data=synthetic({days:3}),S=newEngine(config),t=data.m15.at(-5).t;
 processBars(S,data,t,config,{startAt:t-3600000});
 for(const type of ["market","limit"]){
  S.books.official.pending={type};
  const r=processBars(S,data,t+3600000,config,{blocked:true});
  assert.equal(S.books.official.pending,null);
  assert.equal(S.books.official.position,null);
  assert.ok(!r.events.some(e=>e.type==="order"));
 }
});

test("MARKTEN-04: gereedheid per stap; onbekend of tegenstrijdig is nooit groen",()=>{
 const base={fresh:true,stopped:false,mode:"Automatische demo",nextBudget:5,openRiskReason:null,signals:[{bid:1,ask:1.0001,time:now-1000}],
  confirmation:{fresh:true},trading:{entriesAllowed:true,calendar:{ready:true}}};
 // MARKTEN-04: zonder volledige gereedheid van de backend is niets groen; onbekend blokkeert (eerder: blokkeerde niet).
 const r=fxReadiness(base,now);
 assert.equal(Object.keys(r).length,9); assert.equal(r.marketScheduledOpen.ok,null); assert.equal(r.entriesAllowed.ok,false);
 assert.match(r.entriesAllowed.detail,/^onbekend: /);
 for(const over of [{fresh:false},{signals:[]},{nextBudget:null},{trading:{entriesAllowed:true,calendar:{ready:false}}},{stopped:true},{mode:"Alleen lezen"},{trading:{entriesAllowed:false,calendar:{ready:true},blockReason:"Wacht op marktopening"}}])
  assert.equal(fxReadiness({...base,...over},now).entriesAllowed.ok,false,JSON.stringify(over));
 const green={ok:true,detail:"x"},steps=Object.fromEntries(["marketScheduledOpen","brokerConnected","positionsConsistent","historyComplete","pricesFresh","riskComputable","calendarValid","demoAllowed"].map(k=>[k,green]));
 const full={...base,readiness:{...steps,entriesAllowed:green}};
 assert.equal(fxReadiness(full,now).entriesAllowed.ok,true,"alles aantoonbaar geldig en eensluidend");
 // Codex unknown.mjs: ontbrekende, null of onbekende stap telt nooit als geldig.
 for(const x of [undefined,{ok:null},{ok:"ja"},{ok:1},{detail:"zonder ok"}])
  assert.equal(fxReadiness({...full,readiness:{...full.readiness,marketScheduledOpen:x}},now).entriesAllowed.ok,false,JSON.stringify(x));
 // Tegenstrijdig: trading zegt ja, readiness nee (of omgekeerd) -> geen vrijgave, met expliciete reden.
 const c1=fxReadiness({...full,readiness:{...full.readiness,entriesAllowed:{ok:false,detail:"x"}}},now);
 assert.equal(c1.entriesAllowed.ok,false); assert.match(c1.entriesAllowed.detail,/tegenstrijdig/);
 const c2=fxReadiness({...full,trading:{...full.trading,entriesAllowed:false}},now);
 assert.equal(c2.entriesAllowed.ok,false); assert.match(c2.entriesAllowed.detail,/tegenstrijdig/);
 const backend={...full,readiness:{...full.readiness,marketScheduledOpen:{ok:false,detail:"dagelijkse onderbreking"},entriesAllowed:{ok:false,detail:"x"}},trading:{...full.trading,entriesAllowed:false}};
 const b=fxReadiness(backend,now); assert.equal(b.marketScheduledOpen.ok,false); assert.equal(b.entriesAllowed.ok,false);
});
