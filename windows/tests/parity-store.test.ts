import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ParityStore,appearanceDefaults,validateAppearance,validateDraft,validateHistory} from '../electron/parity-store';
import {ExtensionsService} from '../electron/extensions';

async function temporary(run:(directory:string)=>Promise<void>){const directory=await fs.mkdtemp(path.join(os.tmpdir(),'seekdesk-parity-'));try{await run(directory);}finally{await fs.rm(directory,{recursive:true,force:true});}}
test('submitted reply receipts suppress stale drafts after deletion failure and preserve later edits across restart',async()=>temporary(async directory=>{
  let fail=false;const io={...fs,rename:async(...args:Parameters<typeof fs.rename>)=>{if(fail&&String(args[1]).endsWith('workspace-features.json')){fail=false;throw Error('delete failed');}return fs.rename(...args);}};
  const store=new ParityStore(directory,io);await store.saveDraft(42,'reply:1',{content:'submitted',imageWidths:{}});const submitted=store.loadDraft(42,'reply:1')!;await store.markReplySubmitted(42,'reply:1',submitted,Date.now());fail=true;await assert.rejects(store.saveDraft(42,'reply:1',null),/delete failed/);
  const restored=new ParityStore(directory);await Promise.all([restored.load(),restored.loadReceipts()]);assert.equal(restored.loadDraft(42,'reply:1'),null);assert.equal(restored.loadDraft(84,'reply:1'),null);
  await new Promise(resolve=>setTimeout(resolve,3));await restored.saveDraft(42,'reply:1',{content:'new editable draft',imageWidths:{}});await restored.retryReplyCleanup(42,'reply:1');assert.equal(restored.loadDraft(42,'reply:1')?.content,'new editable draft');
  const raw=await fs.readFile(path.join(directory,'reply-receipts.json'),'utf8');assert.doesNotMatch(raw,/"content"|"imageWidths"|new editable draft/);
}));
test('a failed receipt write remains pending and the ordinary final save flushes it before allowing exit',async()=>temporary(async directory=>{
  let fail=true;const io={...fs,rename:async(...args:Parameters<typeof fs.rename>)=>{if(fail&&String(args[1]).endsWith('reply-receipts.json'))throw Error('receipt locked');return fs.rename(...args);}};
  const store=new ParityStore(directory,io);await store.saveDraft(42,'reply:1',{content:'old before send'});await assert.rejects(store.markReplySubmitted(42,'reply:1',{content:'latest sent',imageWidths:{}},Date.now()),/receipt locked/);await assert.rejects(store.save(),/receipt locked/);fail=false;await store.save();
  const restored=new ParityStore(directory);await Promise.all([restored.load(),restored.loadReceipts()]);assert.equal(restored.loadDraft(42,'reply:1'),null);
}));
test('failed draft deletion and contacts never leak into a later unrelated committed snapshot',async()=>temporary(async directory=>{
  let fail=false;const io={...fs,rename:async(...args:Parameters<typeof fs.rename>)=>{if(fail){fail=false;throw Error('synthetic failed transaction');}return fs.rename(...args);}};
  const store=new ParityStore(directory,io);await store.saveDraft(42,'reply:1',{content:'original'});fail=true;await assert.rejects(store.saveDraft(42,'reply:1',null),/transaction/);assert.equal(store.loadDraft(42,'reply:1')?.content,'original');
  fail=true;await assert.rejects(store.rememberConversationContact(42,{id:77,name:'uncommitted'}),/transaction/);assert.deepEqual(store.readConversationContacts(42),[]);await store.commitAppearance({...appearanceDefaults,brand:'green'});
  const restarted=new ParityStore(directory);await restarted.load();assert.equal(restarted.loadDraft(42,'reply:1')?.content,'original');assert.deepEqual(restarted.readConversationContacts(42),[]);
}));
test('corrupt, truncated and invalid root files remain byte-identical after every attempted save',async()=>temporary(async directory=>{
  const target=path.join(directory,'workspace-features.json');
  for(const contents of ['{"drafts":','not json','null','[]']){
    await fs.writeFile(target,contents);const store=new ParityStore(directory);await store.load();
    assert.match(store.storageWarning||'',/原文件已保留/);
    assert.throws(()=>store.loadDraft(42,'reply:123'),/无法读取/);
    assert.throws(()=>store.readConversationContacts(42),/无法读取/);
    for(const save of [()=>store.save(),()=>store.saveDraft(42,'reply:123',{content:'new text'}),()=>store.commitAppearance(appearanceDefaults),()=>store.commitExtensions(store.extensions),()=>store.rememberConversationContact(42,{id:77,name:'friend'})])await assert.rejects(save,/无法读取/);
    assert.equal(await fs.readFile(target,'utf8'),contents);
  }
}));
test('an access failure is not treated as a first launch and cannot overwrite readable disk data',async()=>temporary(async directory=>{
  const target=path.join(directory,'workspace-features.json'),contents='{"drafts":{"42":{"reply:1":{"content":"original"}}}}';
  await fs.writeFile(target,contents);
  const store=new ParityStore(directory,{...fs,readFile:async()=>{throw Object.assign(Error('synthetic denied'),{code:'EACCES'});}} as typeof fs);
  await store.load();await assert.rejects(store.save(),/原文件已保留/);assert.equal(await fs.readFile(target,'utf8'),contents);
  const recovered=new ParityStore(directory);await recovered.load();assert.equal(recovered.storageWarning,undefined);assert.equal(recovered.loadDraft(42,'reply:1')?.content,'original');
}));
test('drafts survive restart and remain isolated by confirmed account owner',async()=>temporary(async directory=>{
  const store=new ParityStore(directory);await store.load();
  await store.saveDraft(101,'reply:42',{content:'账号 A 的回复',imageWidths:{'https://example.com/a.png':640}});
  await store.saveDraft(202,'reply:42',{content:'账号 B 的回复'});
  const editKey='edit:https://www.nodeseek.com/post-42-1:0';
  await store.saveDraft(101,editKey,{content:'编辑主题的 Markdown',title:'原始标题'});
  assert.equal(store.loadDraft(undefined,'reply:42'),null);
  assert.equal(store.loadDraft(303,'reply:42'),null);
  await assert.rejects(store.saveDraft(undefined,'reply:42',{content:'未确认账号'}),/登录/);
  const reloaded=new ParityStore(directory);await reloaded.load();
  assert.equal(reloaded.loadDraft(101,'reply:42')?.content,'账号 A 的回复');
  assert.deepEqual(reloaded.loadDraft(101,'reply:42')?.imageWidths,{'https://example.com/a.png':640});
  assert.equal(reloaded.loadDraft(202,'reply:42')?.content,'账号 B 的回复');
  assert.equal(reloaded.loadDraft(101,editKey)?.content,'编辑主题的 Markdown');
  await reloaded.saveDraft(202,'reply:42',null);assert.equal(reloaded.loadDraft(202,'reply:42'),null);
  assert.equal(reloaded.loadDraft(101,'reply:42')?.content,'账号 A 的回复');
}));
test('draft dictionaries do not expose inherited properties or permit prototype mutation',async()=>temporary(async directory=>{
  const store=new ParityStore(directory);await store.saveDraft(1,'reply:1',{content:'safe'});
  assert.equal(store.loadDraft(1,'constructor'),null);
  assert.equal(store.loadDraft(1,'toString'),null);
  await store.saveDraft(1,'__proto__',{content:'must remain an ordinary draft'});
  assert.equal(store.loadDraft(1,'content'),null);
  assert.equal(store.loadDraft(1,'__proto__')?.content,'must remain an ordinary draft');
  const reloaded=new ParityStore(directory);await reloaded.load();
  assert.equal(reloaded.loadDraft(1,'content'),null);
  assert.equal(reloaded.loadDraft(1,'__proto__')?.content,'must remain an ordinary draft');
}));
test('queued writes persist the latest account drafts without losing simultaneous changes',async()=>temporary(async directory=>{
  const store=new ParityStore(directory);
  await Promise.all(Array.from({length:12},(_,index)=>store.saveDraft(index%2+1,`reply:${index}`,{content:String(index)})));
  const reloaded=new ParityStore(directory);await reloaded.load();
  for(let index=0;index<12;index++)assert.equal(reloaded.loadDraft(index%2+1,`reply:${index}`)?.content,String(index));
  const files=await fs.readdir(directory);assert.deepEqual(files,['workspace-features.json']);
}));
test('invalid stored fields and drafts are discarded without removing valid account drafts',async()=>temporary(async directory=>{
  await fs.writeFile(path.join(directory,'workspace-features.json'),JSON.stringify({
    appearance:{...appearanceDefaults,nqScale:-1},extensions:{installed:['hot','unknown'],enabled:['hot','unknown']},history:'invalid',
    drafts:{'7':{'reply:1':{content:'survives'},'reply:2':{content:'x'.repeat(200001)},'bad\u0000key':{content:'bad'}},'-1':{'reply:1':{content:'invalid owner'}}},
  }));
  const store=new ParityStore(directory);await store.load();
  assert.deepEqual(store.appearance,appearanceDefaults);assert.deepEqual(store.extensions.installed,['hot']);assert.deepEqual(store.history,[]);
  assert.equal(store.loadDraft(7,'reply:1')?.content,'survives');assert.equal(store.loadDraft(7,'reply:2'),null);
  assert.equal(store.loadDraft(-1,'reply:1'),null);assert.throws(()=>store.loadDraft(7,'bad\u0000key'),/位置/);
}));
test('draft validation limits text, permissions, widths and locations before persistence',async()=>temporary(async directory=>{
  assert.equal(validateDraft({content:'x'.repeat(200000)})?.content.length,200000);
  assert.throws(()=>validateDraft({content:'x'.repeat(200001)}),/过长/);
  assert.throws(()=>validateDraft({content:'ok',rank:256}),/等级/);
  assert.throws(()=>validateDraft({content:'ok',imageWidths:{a:31}}),/尺寸/);
  assert.throws(()=>validateDraft({content:'ok',imageWidths:{a:Infinity}}),/尺寸/);
  const store=new ParityStore(directory);await assert.rejects(store.saveDraft(1,'bad\u0000key',{content:'bad key'}),/位置/);
  await assert.rejects(store.saveDraft(1,'reply:1',{content:42}),/正文/);assert.equal(store.loadDraft(1,'reply:1'),null);
}));
test('appearance and search history reject nonfinite data while retaining valid settings',()=>{
  assert.equal(validateAppearance({...appearanceDefaults,nqScale:125,autoRefresh:true}).nqScale,125);
  for(const input of [{...appearanceDefaults,listFontSize:NaN},{...appearanceDefaults,sidebarWidth:Infinity},{...appearanceDefaults,brand:'unknown'},{...appearanceDefaults,notificationPolling:1}])assert.throws(()=>validateAppearance(input));
  const entry={term:'香港 VPS',mode:'posts',categories:['tech','tech','trade'],date:'2026-11-11'};
  assert.deepEqual(validateHistory([entry])[0].categories,['tech','trade']);
  assert.throws(()=>validateHistory([{...entry,categories:['../']}]),/历史/);
  assert.throws(()=>validateHistory(Array.from({length:31},()=>entry)),/历史/);
});
test('all UI appearance slider bounds persist with percent scales unchanged',async()=>temporary(async directory=>{
  const bounds={sidebarWidth:[184,360],listWidth:[280,640],listFontSize:[14,28],authorFontSize:[80,160],boardFontSize:[13,24],rankingFontSize:[13,24],nqScale:[25,200],tqScale:[50,200]};
  for(const edge of [0,1]){
    const input={...appearanceDefaults,...Object.fromEntries(Object.entries(bounds).map(([key,range])=>[key,range[edge]]))};
    const store=new ParityStore(directory);store.appearance=validateAppearance(input);await store.save();
    const reloaded=new ParityStore(directory);await reloaded.load();assert.deepEqual(reloaded.appearance,input);
  }
  for(const [key,[lower,upper]] of Object.entries(bounds)){if(key==='sidebarWidth'){assert.equal(validateAppearance({...appearanceDefaults,[key]:lower-1}).sidebarWidth,lower);assert.equal(validateAppearance({...appearanceDefaults,[key]:upper+1}).sidebarWidth,upper);}else{assert.throws(()=>validateAppearance({...appearanceDefaults,[key]:lower-1}));assert.throws(()=>validateAppearance({...appearanceDefaults,[key]:upper+1}));}}
}));

test('older conversation contacts survive restart, deduplicate, keep names and remain account isolated',async()=>temporary(async directory=>{
  const store=new ParityStore(directory);
  await store.rememberConversationContact(101,{id:201,name:'Older peer',content:'must not persist'});
  await store.rememberConversationContact(101,{id:202,name:'Recent peer'});
  await store.rememberConversationContact(101,{id:201,name:''});
  await store.rememberConversationContact(102,{id:201,name:'Another account contact'});
  await store.rememberConversationContact(101,{id:101,name:'self'});
  assert.deepEqual(store.readConversationContacts(101),[{id:201,name:'Older peer'},{id:202,name:'Recent peer'}]);
  assert.deepEqual(store.readConversationContacts(undefined),[]);
  assert.deepEqual(store.readConversationContacts(999),[]);
  const reloaded=new ParityStore(directory);await reloaded.load();
  assert.deepEqual(reloaded.readConversationContacts(101),store.readConversationContacts(101));
  assert.deepEqual(reloaded.readConversationContacts(102),[{id:201,name:'Another account contact'}]);
  assert.doesNotMatch(await fs.readFile(path.join(directory,'workspace-features.json'),'utf8'),/must not persist/);
  await assert.rejects(store.rememberConversationContact(undefined,{id:201,name:'invalid owner'}),/账号/);
  await assert.rejects(store.rememberConversationContact(101,{id:-2,name:'invalid peer'}),/联系人/);
  await assert.rejects(store.rememberConversationContact(101,{id:3,name:'bad\u0000name'}),/联系人/);
}));
test('batch conversation contacts merge in a single write and skip disk IO when unchanged',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'seekdesk-batch-contacts-'));
  let renames=0;
  const io={...fs,rename:async(...args:Parameters<typeof fs.rename>)=>{renames++;return fs.rename(...args);}};
  try{
    const store=new ParityStore(directory,io);
    const first=await store.rememberConversationContacts(101,[{id:201,name:'Peer A'},{id:202,name:'Peer B'},{id:101,name:'Self'},{id:201,name:''}]);
    assert.deepEqual(first,[{id:201,name:'Peer A'},{id:202,name:'Peer B'}]);
    assert.equal(renames,1);
    const second=await store.rememberConversationContacts(101,[{id:202,name:'Peer B'},{id:201,name:'Peer A'}]);
    assert.deepEqual(second,[{id:201,name:'Peer A'},{id:202,name:'Peer B'}]);
    assert.equal(renames,1);
  }finally{await fs.rm(directory,{recursive:true,force:true});}
});
test('private-message drafts retain an explicit plain-text flag',()=>{
  assert.equal(validateDraft({content:'**literal**',markdown:false})?.markdown,false);
  assert.equal(validateDraft({content:'**bold**',markdown:true})?.markdown,true);
  assert.throws(()=>validateDraft({content:'text',markdown:'false'}),/格式/);
});

test('appearance commits stay inactive on failure and queued draft saves use confirmed appearance',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'seekdesk-appearance-commit-'));
  let fail=false;
  const io={...fs,rename:async(...args:Parameters<typeof fs.rename>)=>{if(fail){fail=false;throw Error('synthetic appearance failure');}return fs.rename(...args);}};
  try{
    const store=new ParityStore(directory,io);await store.save();fail=true;
    const rejected=assert.rejects(store.commitAppearance({...appearanceDefaults,brand:'red'}),/synthetic/);
    const draft=store.saveDraft(1,'reply:1',{content:'safe draft'});await rejected;await draft;
    assert.equal(store.appearance.brand,'blue');
    const saved=JSON.parse(await fs.readFile(path.join(directory,'workspace-features.json'),'utf8'));
    assert.equal(saved.appearance.brand,'blue');assert.equal(saved.drafts['1']['reply:1'].content,'safe draft');
    const commit=store.commitAppearance({...appearanceDefaults,brand:'green'}),queued=store.save();await commit;await queued;
    assert.equal(store.appearance.brand,'green');assert.equal(JSON.parse(await fs.readFile(path.join(directory,'workspace-features.json'),'utf8')).appearance.brand,'green');
  }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test('extension persistence failure leaves confirmed config available to later generic saves',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'seekdesk-extension-commit-'));
  let fail=false;
  const io={...fs,rename:async(...args:Parameters<typeof fs.rename>)=>{if(fail){fail=false;throw Error('synthetic extension failure');}return fs.rename(...args);}};
  try{
    const store=new ParityStore(directory,io);await store.save();fail=true;
    const next={...store.extensions,installed:[...store.extensions.installed,'office' as const],enabled:[...store.extensions.enabled,'office' as const]};
    const rejected=assert.rejects(store.commitExtensions(next),/synthetic/),queued=store.save();await rejected;await queued;
    assert.equal(store.extensions.enabled.includes('office'),false);
    assert.equal(JSON.parse(await fs.readFile(path.join(directory,'workspace-features.json'),'utf8')).extensions.enabled.includes('office'),false);
  }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test('poller writes queued during a configuration commit preserve both new configuration and fresh hits',async()=>temporary(async directory=>{
  let block=false,entered!:()=>void,release!:()=>void;
  const writing=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
  const io={...fs,rename:async(...args:Parameters<typeof fs.rename>)=>{if(block){block=false;entered();await gate;}return fs.rename(...args);}};
  const store=new ParityStore(directory,io);store.extensions.installed.push('keywords');store.extensions.enabled.push('keywords');store.extensions.watchWords='VPS';await store.save();
  const service=new ExtensionsService(store.extensions,{fetchPublic:async()=>new Response('<rss><channel><title>NodeSeek</title><item><title>VPS fixture</title><link>https://www.nodeseek.com/post-501-1</link><author>Fixture</author></item></channel></rss>'),onChange:(state,persisted)=>{store.extensions=state;if(!persisted)void store.save();}});
  try{
    block=true;const next=service.getState();next.installed.push('office');next.enabled.push('office');
    const committed=service.commitUpdate(next,value=>store.commitExtensions(value));await writing;
    await service.pollKeywords();assert.equal(service.getState().hits[0].post.id,'501');
    release();await committed;await store.save();
    const saved=JSON.parse(await fs.readFile(path.join(directory,'workspace-features.json'),'utf8'));
    assert.equal(saved.extensions.enabled.includes('office'),true);assert.equal(saved.extensions.hits[0].post.id,'501');assert.equal(saved.extensions.unread,1);
  }finally{release();service.dispose();}
}));
