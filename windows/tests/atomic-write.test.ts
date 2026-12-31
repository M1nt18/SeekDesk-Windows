import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {atomicWriteFile,renameWithRetry} from '../electron/atomic-write';

test('atomicWriteFile retries transient Windows NTFS lock errors and replaces target cleanly',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'seekdesk-atomic-retry-'));
  const target=path.join(dir,'state.json');
  try{
    await fs.writeFile(target,'old','utf8');
    let attempts=0;
    const io={
      mkdir:fs.mkdir,
      writeFile:fs.writeFile,
      unlink:fs.unlink,
      rename:async(from:Parameters<typeof fs.rename>[0],to:Parameters<typeof fs.rename>[1])=>{
        if(++attempts<=2)throw Object.assign(new Error('file locked by AV'),{code:attempts===1?'EPERM':'EBUSY'});
        return fs.rename(from,to);
      }
    };
    await atomicWriteFile(io,target,'new-value','utf8');
    assert.equal(attempts,3);
    assert.equal(await fs.readFile(target,'utf8'),'new-value');
    assert.deepEqual(await fs.readdir(dir),['state.json']);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('atomicWriteFile fails immediately on non-retryable errors and cleans up temporary file',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'seekdesk-atomic-fail-'));
  const target=path.join(dir,'state.json');
  try{
    await fs.writeFile(target,'keep','utf8');
    let attempts=0;
    const io={
      mkdir:fs.mkdir,
      writeFile:fs.writeFile,
      unlink:fs.unlink,
      rename:async()=>{attempts++;throw Error('synthetic failure');}
    };
    await assert.rejects(()=>atomicWriteFile(io,target,'broken','utf8'),/synthetic failure/);
    assert.equal(attempts,1);
    assert.equal(await fs.readFile(target,'utf8'),'keep');
    assert.deepEqual(await fs.readdir(dir),['state.json']);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('renameWithRetry stops immediately when AbortSignal is aborted',async()=>{
  const controller=new AbortController();
  controller.abort(new Error('cancelled'));
  let calls=0;
  await assert.rejects(()=>renameWithRetry({rename:async()=>{calls++;}},'a','b',controller.signal),/cancelled/);
  assert.equal(calls,0);
});
