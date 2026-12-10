import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nextUnreadPollDelayMs,nextConversationPollDelayMs,unreadDelta} from '../shared/inbox-polling';
import {validateQueryRequest,createQueryScript} from '../electron/parity-forum';

test('adaptive unread polling adjusts by inbox/foreground/background and backs off on failures',()=>{
  assert.equal(nextUnreadPollDelayMs({inInbox:true,focused:true,visible:true,failures:0}),8_000);
  assert.equal(nextUnreadPollDelayMs({inInbox:false,focused:true,visible:true,failures:0}),15_000);
  assert.equal(nextUnreadPollDelayMs({inInbox:true,focused:false,visible:true,failures:0}),30_000);
  assert.equal(nextUnreadPollDelayMs({inInbox:true,focused:true,visible:false,failures:0}),30_000);
  assert.equal(nextUnreadPollDelayMs({inInbox:true,focused:true,visible:true,failures:1}),30_000);
  assert.equal(nextUnreadPollDelayMs({inInbox:true,focused:true,visible:true,failures:2}),60_000);
  assert.equal(nextUnreadPollDelayMs({inInbox:true,focused:true,visible:true,failures:5}),120_000);
});

test('active conversation polling runs every 5s in foreground, pauses in background, and backs off on errors',()=>{
  assert.equal(nextConversationPollDelayMs({focused:true,visible:true,failures:0}),5_000);
  assert.equal(nextConversationPollDelayMs({focused:false,visible:true,failures:0}),null);
  assert.equal(nextConversationPollDelayMs({focused:true,visible:false,failures:0}),null);
  assert.equal(nextConversationPollDelayMs({focused:true,visible:true,failures:1}),15_000);
  assert.equal(nextConversationPollDelayMs({focused:true,visible:true,failures:2}),30_000);
  assert.equal(nextConversationPollDelayMs({focused:true,visible:true,failures:4}),60_000);
});

test('unreadDelta reports only positive increments after an established baseline',()=>{
  assert.deepEqual(unreadDelta(null,{mentions:2,replies:3,messages:1}),{mentions:0,replies:0,messages:0});
  assert.deepEqual(unreadDelta({mentions:1,replies:2,messages:1},{mentions:1,replies:1,messages:3}),{mentions:0,replies:0,messages:2});
  assert.deepEqual(unreadDelta({mentions:0,replies:0,messages:0},{mentions:1,replies:2,messages:1}),{mentions:1,replies:2,messages:1});
});

test('lightweight unread query validates and reads only the unread-count endpoint',()=>{
  assert.deepEqual(validateQueryRequest({kind:'unread'}),{kind:'unread'});
  const script=createQueryScript({kind:'unread'},42);
  assert.match(script,/if\(request\.kind==='unread'\)/);
  assert.match(script,/\/api\/notification\/unread-count/);
});
