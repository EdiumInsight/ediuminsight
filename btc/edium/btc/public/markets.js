;(()=>{
const cloud=!!window.EDIUM_STATUS_URL;
let quote,fx,ws;
const put=(id,v)=>$(id).textContent=v;
const fresh=(t,age)=>Number.isFinite(t)&&Date.now()-t<age&&t<=Date.now()+1000;
const read=async url=>{
 const r=await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(4000)});
 return r.ok?r.json():null;
};
function tick(x){
 const t=x.t??Date.parse(x.time),bid=+(x.best_bid??x.bid),ask=+(x.best_ask??x.ask),price=+x.price;
 if(fresh(t,30000)&&t>=(quote?.t||0)&&[bid,ask,price].every(v=>Number.isFinite(v)&&v>0)&&ask>=bid)quote={t,bid,ask,price};
}
function connect(){
 ws=new WebSocket("wss://ws-feed.exchange.coinbase.com");
 ws.onopen=()=>ws.send(JSON.stringify({type:"subscribe",product_ids:["BTC-EUR"],channels:["ticker"]}));
 ws.onmessage=e=>{const x=JSON.parse(e.data);if(x.type==="ticker"&&x.product_id==="BTC-EUR")tick(x)};
 ws.onclose=()=>setTimeout(connect,10000);
}
async function price(){
 if(cloud&&fresh(quote?.t,15000))return;
 try{tick(await read(cloud?"https://api.exchange.coinbase.com/products/BTC-EUR/ticker":"/api/quote"))}catch{}
}
function clock(){
 const q=fresh(quote?.t,30000)?quote:null;
 put("clock",tf.format(Date.now())+" NL");
 put("tick",q?eur(q.price):"—");
 put("spread",q?"Spread "+eur(q.ask-q.bid):"Spotmarkt");
 put("tickMeta",q?"Coinbase · "+ago(Date.now()-q.t)+" geleden":"Coinbase · geen verse koers");
 if(fx&&!fresh(fx.at,45000))draw(null);
}
function draw(d){
 fx=d;
 document.body.classList.toggle("noFx",!d);
 const money=v=>Number.isFinite(v)?v.toLocaleString("nl-NL",{minimumFractionDigits:2,maximumFractionDigits:2})+" "+(d.currency||""):"—";
 put("fxMeta",d?"MT5 demo · "+tf.format(d.at):cloud?"MT5 · privéomgeving":"MT5 · geen verse bevestiging");
 put("fxTop",d?money(d.open):"—");put("fxSub",d?"Open botresultaat":"Demo");
 put("fxInfo",d?d.reasons.join(" · ")||"Demo bevestigd":cloud?"Rekening en valutakoersen zijn privé. Open Edium Markten op de pc of privéserver voor de OANDA-demo.":"Geen bevestigde OANDA-demo. Controleer de FX-app en de verbinding met MT5. Posities en bescherming zijn onbekend.");
 $("fxCards").replaceChildren(...[["Demovermogen",money(d?.equity)],["Bot · gerealiseerd",money(d?.net)],["Bot · open",money(d?.open)],["Bescherming",d?.protection||"Onbekend"]].map(([label,v])=>{
 const a=document.createElement("article");a.className="card";const h=document.createElement("h2");h.textContent=label;a.append(h,v);return a;
 }));
 $("fxQuotes").replaceChildren(...(d?.quotes||[]).map(x=>{
 const row=document.createElement("tr"),ok=fresh(x.time,45000)&&x.bid>0&&x.ask>=x.bid;
 for(const v of [x.symbol,ok?x.bid:"—",ok?x.ask:"—",ok?x.reason:"Geen verse koers"])row.insertCell().textContent=v;
 return row;
 }));
 if(!d?.quotes?.length)$("fxQuotes").insertRow().insertCell().textContent="Geen bevestigde koersen";
 put("fxPositions",d?.positions?d.positions.map(p=>[p.symbol,p.side,money(p.profit),"SL "+p.sl,"TP "+p.tp].join(" · ")).join("\n")||"Geen botposities":"Onbekend");
}
async function forex(){
 const d=cloud?null:await read("/api/fx").catch(()=>null);
 draw(fresh(d?.at,45000)?d:null);
}
function page(){
 const key=location.hash.slice(1),title=({bitcoin:"Bitcoin",forex:"Forex",analyse:"Resultaten"})[key]||"Overzicht";
 document.body.classList.toggle("overview",title==="Overzicht");put("title",title);
 $("btcPanel").hidden=key==="forex";$("fxPanel").hidden=["bitcoin","analyse"].includes(key);
 for(const a of document.querySelectorAll("nav a"))a.classList.toggle("active",a.textContent===title);
 if(key==="analyse")$("analysis").scrollIntoView();else scrollTo(0,0);
}
put("environment",(cloud?"GitHub Pages · openbare simulatie":"Privé · lokale training")+" · Geen echte orders");
if(cloud){$("openFx").href="http://127.0.0.1:4319/#forex";put("openFx","Open lokale versie ↗");connect()}
$("refresh").onclick=()=>{load();price();forex()};
addEventListener("hashchange",page);page();clock();price();forex();
setInterval(price,cloud?15000:3000);setInterval(clock,1000);if(!cloud)setInterval(forex,10000);
})();
