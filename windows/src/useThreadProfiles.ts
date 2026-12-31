import {useEffect,useRef,useState} from 'react';
import type {ThreadResult} from '../shared/types';
import type {UserProfileOutcome} from '../shared/profiles';

/** Author metadata stays separate from the document so arrivals never reset its scroll. */
export function useThreadProfiles(result:ThreadResult|undefined,enabled:boolean,scope:number) {
  const [snapshots,setSnapshots]=useState<{scope:number;values:Record<number,UserProfileOutcome>}>({scope,values:{}});
  const [loading,setLoading]=useState<Set<number>>(new Set());
  const [retryRevision,setRetryRevision]=useState(0);
  const retryMembers=useRef<Set<number>>(new Set());
  const relationships=useRef(new Map<number,boolean>());
  const lastScope=useRef(scope);
  const latestSnapshots=useRef(snapshots);latestSnapshots.current=snapshots;
  const previousResult=useRef<ThreadResult|undefined>(undefined);
  useEffect(()=>{relationships.current.clear();retryMembers.current.clear();previousResult.current=undefined;setSnapshots({scope,values:{}});},[scope]);
  useEffect(()=>{
    if(lastScope.current!==scope){lastScope.current=scope;relationships.current.clear();}
    if(!enabled||result?.source!=='web'||!window.seekdesk.readUserProfiles){setLoading(new Set());return;}
    const ids=[...new Set(result.comments.map(comment=>comment.authorId).filter((id):id is number=>Number.isSafeInteger(id)&&Number(id)>0))];
    const forced=new Set(retryMembers.current);retryMembers.current.clear();
    const previous=previousResult.current,known=latestSnapshots.current.scope===scope?latestSnapshots.current.values:{};
    const floors=new Set(result.comments.map(comment=>comment.id));
    const continuing=previous===result||Boolean(previous&&previous.id===result.id&&result.page>previous.page&&previous.comments.every(comment=>floors.has(comment.id)));
    previousResult.current=result;
    const queue=ids.filter(id=>forced.has(id)||!continuing||!known[id]);
    let current=true,cursor=0,flushScheduled=false;
    const pendingOutcomes=new Map<number,UserProfileOutcome>();
    const flush=()=>{
      flushScheduled=false;
      if(!current||!pendingOutcomes.size)return;
      const batch=new Map(pendingOutcomes);
      pendingOutcomes.clear();
      setSnapshots(previous=>({scope,values:{...(previous.scope===scope?previous.values:{}),...Object.fromEntries(batch)}}));
      setLoading(previous=>{let changed=false;for(const id of batch.keys())if(previous.has(id)){changed=true;break;}if(!changed)return previous;const next=new Set(previous);for(const id of batch.keys())next.delete(id);return next;});
    };
    setLoading(new Set(queue));
    const worker=async()=>{
      while(current&&cursor<queue.length){
        const memberId=queue[cursor++];
        let outcome:UserProfileOutcome;
        try {outcome=(await window.seekdesk.readUserProfiles({memberIds:[memberId],force:forced.has(memberId)})).outcomes[0]||{memberId,status:'failed',reason:'invalid-response'};}
        catch {outcome={memberId,status:'failed',reason:'network'};}
        if(!current)return;
        if(outcome.memberId!==memberId)outcome={memberId,status:'failed',reason:'invalid-response'};
        const following=relationships.current.get(memberId);
        if(outcome.profile&&following!==undefined)outcome={...outcome,profile:{...outcome.profile,following}};
        pendingOutcomes.set(memberId,outcome);
        if(!flushScheduled){flushScheduled=true;queueMicrotask(flush);}
      }
    };
    void Promise.all(Array.from({length:Math.min(3,queue.length)},()=>worker())).then(()=>{if(current)flush();});
    return()=>{current=false;pendingOutcomes.clear();};
  },[result,enabled,scope,retryRevision]);
  const retry=(ids:number[])=>{retryMembers.current=new Set(ids);setRetryRevision(value=>value+1);};
  const updateFollowing=(memberId:number,value:boolean)=>{
    relationships.current.set(memberId,value);
    setSnapshots(previous=>{
      const outcome=previous.scope===scope?previous.values[memberId]:undefined;
      return outcome?.profile?{scope,values:{...previous.values,[memberId]:{...outcome,profile:{...outcome.profile,following:value}}}}:previous;
    });
  };
  const followingOverride=(memberId:number)=>lastScope.current===scope?relationships.current.get(memberId):undefined;
  return {profiles:snapshots.scope===scope?snapshots.values:{},loading,retry,updateFollowing,followingOverride};
}
