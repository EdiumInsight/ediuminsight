import {spawn} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {homedir} from "node:os";
// MARKTEN-04: is een centrale (cloud)omgeving geconfigureerd, dan opent de desktop die als REMOTE CLIENT / ALLEEN LEZEN en
// start hij nooit een lokale engine (ook niet als de cloud onbereikbaar is). Zonder configuratie: bestaand lokaal gedrag.
let cloud=null;try{cloud=JSON.parse(readFileSync(join(process.env.LOCALAPPDATA||homedir(),"Edium Insight","cloud.json"),"utf8"));if(cloud.tokenFile)cloud.token=readFileSync(cloud.tokenFile,"utf8").trim()}catch{}
if(cloud?.url){
 const {decideMode}=await import("../cloud/client/mode.mjs");const m=await decideMode({cloud});
 console.log(m.mode+" · "+m.detail);spawn("explorer.exe",[cloud.url],{stdio:"ignore"}).unref();process.exit(0);
}
const url="http://127.0.0.1:4319/";
async function active(){
 try{
  const r=await fetch(url,{signal:AbortSignal.timeout(2000),redirect:"error"});
  return r.ok&&(await r.text()).includes("Edium Insight · Markten");
 }catch{return false}
}
if(!await active()){
 await import("./training.mjs");
 if(!await active())throw Error("Geen bevestigde Edium Markten-server");
}
spawn("explorer.exe",[url],{stdio:"ignore"}).unref();
