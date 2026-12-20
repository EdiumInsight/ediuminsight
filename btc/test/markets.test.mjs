import test from 'node:test';
import assert from 'node:assert/strict';
import {fxView} from '../edium/btc/fx.mjs';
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
