export function fxView(d,now=Date.now()){
 const c=d?.confirmation;
 if(d?.live!==false||d?.fresh!==true||c?.fresh!==true||![d.at,c.confirmedAt].every(t=>Number.isFinite(t)&&t<=now&&now-t<45000))throw Error("Geen verse demo");
 const all=d.positions,positions=c.positions;
 const ok=Array.isArray(all)&&Array.isArray(positions)&&d.open===all.length&&c.open===d.open&&positions.length===all.filter(x=>x.bot===true).length&&new Set(positions.map(x=>x.id)).size===positions.length&&positions.every(p=>p.bot===true&&p.id&&all.some(q=>q.id===p.id&&q.bot===true&&q.sl===p.sl&&q.tp===p.tp&&q.symbol===p.symbol&&q.side===p.side));
 const trades=d.overview?.trades;
 const history=d.historyCoverage?.state==="observed"&&d.historyCoverage.missing===0&&c.historyAvailable===true&&d.overview?.incomplete===0&&Array.isArray(trades)&&(trades.length>0||d.historyCoverage.observed===0)&&trades.every(x=>Number.isFinite(x.net)&&Number.isFinite(x.closed)&&typeof x.bot==="boolean");
 const bot=history?trades.filter(x=>x.bot):null;
 const protectedNow=ok&&c.protected===true&&positions.every(x=>x.sl>0&&x.tp>0);
 return {at:Math.min(d.at,c.confirmedAt),currency:d.currency,equity:d.equity,balance:d.balance,
  history,net:bot?.reduce((a,t)=>a+t.net,0)??null,n:bot?.length??null,
  open:ok&&positions.every(x=>Number.isFinite(x.profit))?positions.reduce((a,x)=>a+x.profit,0):null,
  protection:!ok?"Onbekend":!protectedNow?"Controle nodig":positions.length?"SL en TP bevestigd":"Geen botposities",
  positions:ok?positions.map(({symbol,side,entry,current,sl,tp,profit})=>({symbol,side,entry,current,sl,tp,profit})):null,
  reasons:[!ok&&"Posities onbevestigd",!protectedNow&&"Bescherming controleren",!history&&"Historie onvolledig",d.stopped&&"Gepauzeerd",d.trading?.blockReason,d.openRiskReason].filter(Boolean),
  quotes:(d.signals??[]).map(({symbol,bid,ask,time,reason})=>({symbol,bid,ask,time,reason}))};
}
export async function fxStatus(){
 const r=await fetch("http://127.0.0.1:4318/api/oanda",{signal:AbortSignal.timeout(2500),redirect:"error"});
 if(!r.ok)throw Error("OANDA niet beschikbaar");
 return fxView(await r.json());
}
