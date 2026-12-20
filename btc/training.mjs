import {join} from 'node:path';
import {homedir} from 'node:os';
for(const k of ['EDIUM_BTC_LIVE','EDIUM_BTC_PREVIEW','EDIUM_BTC_START','NTFY_TOPIC'])delete process.env[k];
process.env.EDIUM_BTC_HOME=join(process.env.LOCALAPPDATA||homedir(),'Edium Insight','Training');
process.env.EDIUM_BTC_MARKET='futures';
process.env.EDIUM_BTC_PORT='4319';
const {start}=await import('./edium/btc/server.mjs');
start();
