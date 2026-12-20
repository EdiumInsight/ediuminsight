import {spawn} from "node:child_process";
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
