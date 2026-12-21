import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,readdirSync} from 'node:fs';
import {writeFileAtomicAsync} from '../edium/btc/atomic.mjs';
test('two uncooperative readers hammer the raw file then release it, two writers recover',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'raw-ed-')), f=join(dir,'status.json');
  writeFileSync(f,JSON.stringify({n:0}));
  const threads=[];
  try {
    const results=[1,2].map(()=>{
      const w=new Worker(`
        const {parentPort,workerData}=require('node:worker_threads'),fs=require('node:fs');
        const end=Date.now()+950; let reads=0;
        while(Date.now()<end){
          const j=JSON.parse(fs.readFileSync(workerData,'utf8'));
          if (![0,1,2].includes(j.n)) throw Error('bad data');
          if(++reads===1) parentPort.postMessage(true);
        }
        parentPort.postMessage(reads);
      `,{eval:true,workerData:f});
      threads.push(w);
      return once(w,'message').then(()=>({done:once(w,'message')}));
    });
    const ready=await Promise.all(results);
    const [a,b]=await Promise.all([...ready.map(x=>x.done),...[1,2].map(n=>writeFileAtomicAsync(f,JSON.stringify({n})))]);
    assert.ok(a[0]>1&&b[0]>1);
    assert.ok([1,2].includes(JSON.parse(readFileSync(f,'utf8')).n));
    assert.deepEqual(readdirSync(dir),['status.json']);
  } finally {await Promise.all(threads.map(w=>w.terminate()));rmSync(dir,{recursive:true,force:true});}
});
