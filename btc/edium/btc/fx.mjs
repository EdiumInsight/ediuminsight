export function fxView(d,now=Date.now()){
 const c=d?.confirmation;
 if(d?.live!==false||d?.fresh!==true||c?.fresh!==true||![d.at,c.confirmedAt].every(t=>Number.isFinite(t)&&t<=now&&now-t<45000))throw Error("Geen verse demo");
 const all=d.positions,positions=c.positions;
 const ok=Array.isArray(all)&&Array.isArray(positions)&&d.open===all.length&&c.open===d.open&&positions.length===all.filter(x=>x.bot===true).length&&new Set(positions.map(x=>x.id)).size===positions.length&&positions.every(p=>p.bot===true&&p.id&&all.some(q=>q.id===p.id&&q.bot===true&&q.sl===p.sl&&q.tp===p.tp&&q.symbol===p.symbol&&q.side===p.side));
 const trades=d.overview?.trades;
 const history=d.historyCoverage?.state==="observed"&&d.historyCoverage.missing===0&&c.historyAvailable===true&&d.overview?.incomplete===0&&Array.isArray(trades)&&(trades.length>0||d.historyCoverage.observed===0)&&trades.every(x=>Number.isFinite(x.net)&&Number.isFinite(x.closed)&&typeof x.bot==="boolean");
 const bot=history?trades.filter(x=>x.bot):null;
 const protectedNow=ok&&c.protected===true&&positions.every(x=>x.sl>0&&x.tp>0);
 return {at:Math.min(d.at,c.confirmedAt),stopped:d.stopped===true,currency:d.currency,equity:d.equity,balance:d.balance,
  history,net:bot?.reduce((a,t)=>a+t.net,0)??null,n:bot?.length??null,
  open:ok&&positions.every(x=>Number.isFinite(x.profit))?positions.reduce((a,x)=>a+x.profit,0):null,
  protection:!ok?"Onbekend":!protectedNow?"Controle nodig":positions.length?"SL en TP bevestigd":"Geen botposities",
  positions:ok?positions.map(({symbol,side,entry,current,sl,tp,profit})=>({symbol,side,entry,current,sl,tp,profit})):null,
  reasons:[!ok&&"Posities onbevestigd",!protectedNow&&"Bescherming controleren",!history&&"Historie onvolledig",d.stopped&&"Gepauzeerd",d.trading?.blockReason,d.openRiskReason].filter(Boolean),
  // Alleen verse, geldige koersen (ms, niet in de toekomst, max. 45 s oud, bid<=ask) als koers; anders leeg en gemarkeerd.
 quotes:(d.signals??[]).map(({symbol,bid,ask,time,reason})=>{
  const ok=Number.isFinite(time)&&time<=now+1000&&now-time<45000&&bid>0&&ask>=bid;
  return ok?{symbol,bid,ask,time,reason}:{symbol,bid:null,ask:null,time:Number.isFinite(time)?time:null,reason,stale:true};
 })};
}
// MARKTEN-04: gereedheid per stap. Neemt d.readiness van de FX-backend over (kandidaat fx-marktopening); ontbreekt een stap,
// dan is die 'onbekend' (ok null) en blokkeert. 'Instap toegestaan' vereist: elke stap aantoonbaar geldig (ok === true),
// trading.entriesAllowed === true én readiness.entriesAllowed.ok === true. Spreken die twee elkaar tegen, dan geen vrijgave.
export const FX_STEPS=["marketScheduledOpen","brokerConnected","positionsConsistent","historyComplete","pricesFresh","riskComputable","calendarValid","demoAllowed"];
export function fxReadiness(d,now=Date.now()){
 const quotesFresh=(d?.signals??[]).some(q=>Number.isFinite(q.time)&&q.time<=now+1000&&now-q.time<45000&&q.bid>0&&q.ask>=q.bid);
 const c=d?.confirmation,cal=d?.trading?.calendar;
 const src=d?.readiness??{
  brokerConnected:{ok:d?.fresh===true&&c?.fresh===true?null:false,detail:c?.fresh?"bevestigd, handelstoestemming niet gemeld":"geen verse bevestiging"},
  pricesFresh:{ok:quotesFresh,detail:quotesFresh?"verse koersen":"geen verse koersen"},
  riskComputable:{ok:Number.isFinite(d?.nextBudget)&&d.nextBudget>0&&!d.openRiskReason,detail:d?.openRiskReason??(Number.isFinite(d?.nextBudget)?"budget berekend":"geen risicobudget")},
  calendarValid:{ok:cal?.ready===true&&Number.isFinite(cal?.from)&&Number.isFinite(cal?.through)?true:cal?.ready===false?false:null,detail:cal?.ready?"dekt huidig tijdstip":"kalender ontbreekt, dekt nu niet of begin onbekend"},
  demoAllowed:{ok:d?.stopped===true?false:d?.mode==="Automatische demo"?true:null,detail:d?.stopped?"gepauzeerd":d?.mode??"onbekend"},
 };
 const steps=FX_STEPS.map(k=>{const x=src[k];const ok=x?.ok===true?true:x?.ok===false?false:null;return [k,{ok,detail:x?String(x.detail??"onbekend"):"onbekend (niet gemeld door FX-app)"}]});
 const backend=d?.readiness?.entriesAllowed?.ok,trading=d?.trading?.entriesAllowed;
 const contradict=d?.readiness&&typeof trading==="boolean"&&typeof backend==="boolean"&&trading!==backend;
 const first=steps.find(([,x])=>x.ok!==true);
 const all=!first&&!contradict&&trading===true&&backend===true;
 const detail=all?"alle voorwaarden aantoonbaar vervuld":contradict?"tegenstrijdige status van FX-app: geen vrijgave"
  :first?(first[1].ok===null?"onbekend: ":"")+first[1].detail:(d?.trading?.blockReason??"niet bevestigd door FX-app");
 return Object.fromEntries([...steps,["entriesAllowed",{ok:all,detail}]]);
}
// App onbereikbaar en 'geen verse demo' zijn verschillende toestanden.
export async function fxStatus(){
 let r;
 try{r=await fetch("http://127.0.0.1:4318/api/oanda",{signal:AbortSignal.timeout(2500),redirect:"error"})}
 catch{throw Object.assign(Error("FX-app niet bereikbaar"),{state:"app"})}
 if(!r.ok)throw Object.assign(Error("FX-app antwoordt niet correct (HTTP "+r.status+")"),{state:"app"});
 const d=await r.json();
 try{return {...fxView(d),readiness:fxReadiness(d)}}
 catch(e){throw Object.assign(Error(e.message),{state:"demo"})}
}
