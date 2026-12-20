import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {mkdirSync} from "node:fs";

export function parseTick(x,now=Date.now()){
 const t=Date.parse(x.time), price=Number(x.price),bid=Number(x.best_bid??x.bid),ask=Number(x.best_ask??x.ask);
 if((x.product_id&&x.product_id!=="BTC-EUR") || !Number.isFinite(t)||t>now+1000||now-t>30000||
 ![price,bid,ask].every(v=>Number.isFinite(v)&&v>0)||ask<bid)return null;
 return {t,price,bid,ask};
}
export function collect(dir){
 mkdirSync(dir,{recursive:true});
 const db=new DatabaseSync(join(dir,"market.sqlite"));
 db.exec("PRAGMA journal_mode=WAL;CREATE TABLE IF NOT EXISTS quotes(t INTEGER PRIMARY KEY,price REAL,bid REAL,ask REAL,source TEXT)");
 const add=db.prepare("INSERT OR IGNORE INTO quotes VALUES (?,?,?,?,?)");
 let last=null,socket,timer,backoff=1000,closed=false;
 function record(data,source){
  const q=parseTick(data);if(!q||q.t<=(last?.t??0))return;
  if(!last||Math.floor(last.t/10000)!==Math.floor(q.t/10000))add.run(q.t,q.price,q.bid,q.ask,source);
  last={...q,source};
 }
 function connect(){
  if(closed)return;
  socket=new WebSocket("wss://ws-feed.exchange.coinbase.com");
  socket.onopen=()=>socket.send(JSON.stringify({type:"subscribe",product_ids:["BTC-EUR"],channels:["ticker"]}));
  socket.onmessage=e=>{try{const d=JSON.parse(e.data);if(d.type==="ticker"&&d.product_id==="BTC-EUR"){record(d,"WebSocket");backoff=1000}}catch{}};
  socket.onerror=()=>socket.close();
  socket.onclose=()=>{if(!closed){timer=setTimeout(connect,backoff);backoff=Math.min(backoff*2,60000)}};
 }
 async function fallback(){
  if(last&&Date.now()-last.t<10000)return;
  try{const r=await fetch("https://api.exchange.coinbase.com/products/BTC-EUR/ticker",{signal:AbortSignal.timeout(6000),redirect:"error"});if(r.ok&&!closed)record(await r.json(),"REST")}catch{}
 }
 connect();void fallback();
 const loop=setInterval(fallback,10000);
 const prune=setInterval(()=>db.prepare("DELETE FROM quotes WHERE t<?").run(Date.now()-90*86400000),86400000);
 return {get:()=>last,close(){closed=true;clearTimeout(timer);clearInterval(loop);clearInterval(prune);socket?.close();db.close()}};
}
