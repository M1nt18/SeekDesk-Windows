import {RankingRow} from './components/RankingRow';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Bell, BookOpen, Check, ChevronLeft, ChevronRight, Clock, Code2, Download, ExternalLink, Flame, Heart, ImagePlus, LoaderCircle, Mail, MessageSquare, Plus, RefreshCw, Save, Search, Send, Settings2, ShieldCheck, Trash2, UserRound, Users, X } from 'lucide-react';
import type { AccountState, Post } from '../shared/types';
import type { ComposerOptions, EditableSource, ExtensionsState, ForumQueryResult, Introduction, MemberProfile, ParitySettings, RankingItem, RankingPeriod, RankingResult, SearchHistory, StickerItem } from '../shared/parity';
import { Avatar, Empty, ErrorState, IconButton, Loading, Modal, dateLabel, errorMessage } from './components/shared-ui';
import { MarkdownComposer } from './MarkdownComposer';
import { formatPublicationDate } from '../shared/publication-date';
import './components/profile-space.css';
import type {ConversationContact,ForumNotice,UnreadCounts} from '../shared/parity';
import {inboxLinkedPost,preferredInboxCategory,type InboxCategory} from '../shared/notifications';
import {nextConversationPollDelayMs} from '../shared/inbox-polling';
import {mergeExtensionEdits} from '../shared/extension-edits';
import {CheckCircle2,PauseCircle,ArrowDownCircle,CalendarCheck,Table2,Calculator,UserRoundMinus,Contact,Radio,ShieldHalf} from 'lucide-react';
import './components/extension-center.css';
import {NotificationPreview} from './components/NotificationPreview';
import './components/inbox-layout.css';
import {DirectMessageBody} from './components/DirectMessageBody';
import {ProfileOverview} from './components/ProfileOverview';
import {ProfileMarkdown} from './components/ProfileMarkdown';
import {useUpdateDraftSaver,saveUpdateDraft} from './update-drafts';
import './components/inline-topic-editor.css';
import {useComposerUploads,getComposerUploadCount} from './composer-uploads';
import {beginComposerSubmission,acceptComposerSubmission,rejectComposerSubmission,composerReceiptState,useComposerReceipt,editComposerDraft,restoreComposerDraft,sameComposerSnapshot} from './composer-receipts';

export type Notify=(message:string,tone?:'info'|'success'|'error')=>void;
export type OpenPost=(post:Post,background?:boolean,explicit?:boolean)=>void;
const toPost=(item:{id:string;url:string;title:string;author?:string;category?:string}):Post=>({...item,author:item.author||'',category:item.category||'',published:'',summary:''});
const introEmpty:Introduction={bio:'',signature:'',readme:''};
function memberFromInput(value:string):number|null {
  const input=value.trim();if(/^[1-9]\d{0,14}$/.test(input)&&Number.isSafeInteger(Number(input)))return Number(input);
  try{const url=new URL(input),id=url.pathname.match(/^\/space\/([1-9]\d{0,14})\/?$/)?.[1];if(url.protocol==='https:'&&['www.nodeseek.com','nodeseek.com'].includes(url.hostname)&&!url.username&&!url.password&&!url.port&&id&&Number.isSafeInteger(Number(id)))return Number(id);}catch{}
  return null;
}
export function useForumQuery(request:Parameters<Window['seekdesk']['queryForum']>[0],revision=0,enabled=true,keepPreviousKey?:string) {
  const [data,setData]=useState<ForumQueryResult|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[retry,setRetry]=useState(0);const key=JSON.stringify(request),scope=key+':'+revision+':'+retry+':'+enabled,loadedScope=useRef(''),loadedKeep=useRef('');
  useEffect(()=>{
    let live=true;
    const preserve=Boolean(enabled&&keepPreviousKey&&loadedKeep.current===key+':'+keepPreviousKey);
    loadedScope.current=scope;loadedKeep.current=enabled&&keepPreviousKey?key+':'+keepPreviousKey:'';
    if(!preserve)setData(null);
    setLoading(enabled);setError('');
    if(!enabled)return;
    void window.seekdesk.queryForum(request).then(value=>{if(live)setData(value);}).catch(reason=>{if(live)setError(errorMessage(reason));}).finally(()=>{if(live)setLoading(false);});
    return()=>{live=false;};
  },[key,revision,retry,enabled,keepPreviousKey]);
  const sameKeep=Boolean(enabled&&keepPreviousKey&&loadedKeep.current===key+':'+keepPreviousKey);
  const current=(loadedScope.current===scope||sameKeep)&&enabled;
  return {data:current?data:null,loading:enabled&&(!current||loading&&!(sameKeep&&data)),fetching:enabled&&loading,error:current?error:'',reload:()=>setRetry(value=>value+1)};
}
function LoginPrompt({onLogin}:{onLogin:()=>void}) {return <div className="panel-state"><UserRound size={32}/><h2>登录 NodeSeek</h2><p>使用官方登录窗口连接账号后，即可使用个人空间、通知、私信和发帖。</p><button className="primary-button" onClick={onLogin}>官方网页登录</button></div>;}
function PageHeading({title,onBack,backDisabled=false,children}:{title:string;onBack?:()=>void;backDisabled?:boolean;children?:React.ReactNode}) {return <header className="page-heading">{onBack&&<IconButton label="返回论坛" disabled={backDisabled} onClick={onBack}><ArrowLeft size={20}/></IconButton>}<h1>{title}</h1><div className="page-heading-actions">{children}</div></header>;}

export function AccountPanel({account,memberId,onBack,onOpenPost,onMember,onMessage,onLogin,onNotify,revision=0,appearance,stickers,onUpload,onStickers,onMedia,onAccountSettings,onIntroductionSaved,onFollowingSaved,onRegisterRefresh}:{account:AccountState;onAccountSettings?:()=>void;onIntroductionSaved?:(signature:string)=>void;onFollowingSaved?:(memberId:number,following:boolean)=>void;onRegisterRefresh?:(fn:(()=>void)|null)=>void;memberId?:number;onBack:()=>void;onOpenPost:OpenPost;onMember:(id:number)=>void;onMessage:(id:number,name:string)=>void;onLogin:()=>void;onNotify:Notify;revision?:number;appearance:ParitySettings;stickers:StickerItem[];onUpload:(file:File,width?:number)=>Promise<string>;onStickers:()=>void;onMedia:()=>void}) {
  const id=memberId||account.id||0,isMine=id===account.id;
  const [section,setSection]=useState<'overview'|'topics'|'comments'|'followers'|'following'|'introduction'>('overview'),[page,setPage]=useState(1),[editing,setEditing]=useState(false),[draft,setDraft]=useState(introEmpty),[saving,setSaving]=useState(false),[followed,setFollowed]=useState(false),[followBusy,setFollowBusy]=useState(false);
  const [publicationDates,setPublicationDates]=useState<Record<number,string>>({}),[datesLoading,setDatesLoading]=useState(false),[dateRetry,setDateRetry]=useState(0);
  const dateCache=useRef(new Map<number,string>()),scope=useRef('');scope.current=[id,account.id,revision].join(':');
  const originalIntroduction=useRef<Introduction>(introEmpty),introductionScope=useRef(''),latestIntroduction=useRef(draft),profileMounted=useRef(true);
  latestIntroduction.current=draft;
  const uploading=useComposerUploads();
  useEffect(()=>{profileMounted.current=true;return()=>{profileMounted.current=false;};},[]);
  const accountKeep=String(account.id||0)+':'+id;
  const profile=useForumQuery(memberId?{kind:'introduction',memberId}:{kind:'account'},revision,Boolean(id),accountKeep);
  const sharesProfile=Boolean(memberId&&(section==='introduction'||section==='overview'));
  const activityQuery=useForumQuery(section==='introduction'||section==='overview'?{kind:'introduction',memberId:id}:section==='followers'||section==='following'?{kind:'directory',memberId:id,section,page}:{kind:'space',memberId:id,section,page},revision,Boolean(id)&&!sharesProfile,accountKeep);
  const activity=sharesProfile?profile:activityQuery;
  useEffect(()=>{setSection('overview');setPage(1);setEditing(false);setFollowBusy(false);setSaving(false);},[id,account.id]);
  useEffect(()=>{dateCache.current.clear();setPublicationDates({});},[account.id,revision]);
  useEffect(()=>{if(activity.data?.introduction&&(!editing||introductionScope.current!==scope.current)){originalIntroduction.current=activity.data.introduction;introductionScope.current=scope.current;setDraft(activity.data.introduction);}},[activity.data?.introduction,editing]);
  useEffect(()=>{setFollowed(profile.data?.profile?.followed===true);},[id,profile.data?.profile?.followed]);
  useEffect(()=>{
    let live=true;setDatesLoading(false);
    if(section!=='topics'||activity.loading||!activity.data)return;
    const ids=[...new Set((activity.data.activity||[]).flatMap(item=>{const value=Number(item.url.match(/\/post-([1-9]\d*)-/)?.[1]);return Number.isSafeInteger(value)&&value>0?[value]:[];}))];
    for(const item of activity.data.posts||[]){const value=Number(item.id);if(Number.isSafeInteger(value)&&value>0&&!ids.includes(value))ids.push(value);}
    const missing=ids.filter(value=>!dateCache.current.has(value));
    setPublicationDates(Object.fromEntries(ids.flatMap(value=>dateCache.current.has(value)?[[value,dateCache.current.get(value)!]]:[])));
    if(!missing.length)return;
    setDatesLoading(true);
    void(async()=>{
      for(let offset=0;live&&offset<missing.length;offset+=4){
        try{
          const result=await window.seekdesk.queryForum({kind:'publication-dates',postIds:missing.slice(offset,offset+4)});
          if(!live)return;
          const valid=Object.entries(result.publicationDates||{}).filter(([key,value])=>missing.slice(offset,offset+4).includes(Number(key))&&formatPublicationDate(value));
          for(const [key,value] of valid)dateCache.current.set(Number(key),value);
          setPublicationDates(current=>({...current,...Object.fromEntries(valid)}));
        }catch{if(!live)return;}
      }
      if(live)setDatesLoading(false);
    })();
    return()=>{live=false;};
  },[activity.data,activity.loading,section,id,account.id,revision,dateRetry]);
  if(!id)return <LoginPrompt onLogin={onLogin}/>;
  const member=profile.data?.profile?.id===id?profile.data.profile:activity.data?.profile?.id===id?activity.data.profile:undefined;
  const activityCaption=(date:string,floor?:number)=>[dateLabel(date,true),section==='comments'&&floor!==undefined&&floor>0?'#'+floor:''].filter(Boolean).join(' · ');
  const dirty=JSON.stringify(draft)!==JSON.stringify(originalIntroduction.current);
  const save=async()=>{if(saving||getComposerUploadCount()>0||!dirty)return;const currentScope=scope.current,submitted={...draft};setSaving(true);try{const result=await window.seekdesk.writeForum({kind:'profile',original:originalIntroduction.current,draft:submitted},account.id!);if(currentScope!==scope.current)return;onIntroductionSaved?.(submitted.signature);if(!profileMounted.current)return;originalIntroduction.current=submitted;onNotify(result.message,'success');if(JSON.stringify(latestIntroduction.current)===JSON.stringify(submitted)){setEditing(false);setSection('overview');setPage(1);}activity.reload();profile.reload();}catch(error){if(profileMounted.current&&currentScope===scope.current)onNotify(errorMessage(error),'error');}finally{if(profileMounted.current&&currentScope===scope.current)setSaving(false);}};
  const follow=async()=>{if(followBusy||account.status!=='signed-in'||!account.id)return;const currentScope=scope.current,value=!followed;setFollowBusy(true);try{const result=await window.seekdesk.forumAction({kind:'follow',memberId:id,follow:value},account.id);if(currentScope!==scope.current)return;onFollowingSaved?.(id,value);if(profileMounted.current){setFollowed(value);onNotify(result.message,'success');}}catch(error){if(profileMounted.current&&currentScope===scope.current)onNotify(errorMessage(error),'error');}finally{if(profileMounted.current&&currentScope===scope.current)setFollowBusy(false);}};
  const select=(value:typeof section)=>{setSection(value);setPage(1);setEditing(false);introductionScope.current='';setDraft(originalIntroduction.current);};
  const statistics=[{label:'主题',value:member?.topics,section:'topics'},{label:'回复',value:member?.replies,section:'comments'},{label:'关注',value:member?.following,section:isMine?'following':undefined},{label:'粉丝',value:member?.followers,section:isMine?'followers':undefined},{label:'鸡腿',value:member?.coin}] as const;
  const topics=activity.data?.posts||[],items=activity.data?.activity||[];
  const missingDates=section==='topics'&&(topics.some(post=>!formatPublicationDate(publicationDates[Number(post.id)]||post.published))||items.some(item=>!formatPublicationDate(publicationDates[Number(item.url.match(/\/post-(\d+)-/)?.[1])]||item.date)));
  const reloadAccount=useCallback(()=>{if(saving)return;profile.reload();if(!editing)activity.reload();dateCache.current.clear();},[saving,editing,profile.reload,activity.reload]);
  useEffect(()=>{onRegisterRefresh?.(reloadAccount);return()=>onRegisterRefresh?.(null);},[onRegisterRefresh,reloadAccount]);
  return <section className="full-page account-page">
    <PageHeading title={isMine?'我的':member?.name||'用户 '+id} onBack={onBack} backDisabled={saving||uploading}>
      <button className="secondary-button" onClick={()=>void window.seekdesk.openOfficial('https://www.nodeseek.com/space/'+id).catch(error=>onNotify(errorMessage(error),'error'))}><ExternalLink size={16}/>查看原页</button>
      <IconButton label="刷新个人空间" disabled={saving} onClick={reloadAccount}><RefreshCw size={18}/></IconButton>
    </PageHeading>
    <div className="page-scroll"><div className="profile-banner">
      <Avatar name={member?.name||(!memberId?account.name:undefined)||'UID '+id} src={member?.avatar||(!memberId?account.avatar:undefined)} id={id} large/>
      <div><h2>{member?.name||(!memberId?account.name:undefined)||'UID '+id} <span className="level-badge" data-level={member?.rank??(!memberId?account.level:undefined)}>Lv {member?.rank??(!memberId?account.level:undefined)??'—'}</span>{member?.roles?.map(role=><span className="role-badge" key={role}>{role}</span>)}</h2><p>UID {id}{member?.joined&&' · 加入于 '+member.joined}</p>{member?.bio&&<ProfileMarkdown source={member.bio} label="个人介绍" className="profile-banner-bio"/>}</div>
      <div className="profile-actions">{isMine&&onAccountSettings&&<button className="secondary-button" onClick={onAccountSettings}>账号设置</button>}{!isMine?<><button className="secondary-button" disabled={followBusy||account.status!=='signed-in'} onClick={()=>void follow()}>{followBusy?'处理中…':followed?'取消关注':'关注'}</button><button className="primary-button" onClick={()=>onMessage(id,member?.name||String(id))}><Mail size={16}/>私信</button></>:<button className="secondary-button" onClick={()=>{setSection('introduction');setEditing(true);}}>编辑个人资料</button>}</div>
    </div>
    <div className="profile-statistics">{statistics.map(item=>'section' in item&&item.section?<button key={item.label} onClick={()=>select(item.section!)} aria-label={'查看'+item.label}><strong>{item.value??'—'}</strong>{item.label}</button>:<span key={item.label}><strong>{item.value??'—'}</strong>{item.label}</span>)}</div>
    {profile.error&&<ErrorState error={profile.error} onRetry={profile.reload}/>}
    <div className="section-tabs">{([['overview','概况'],['topics','主题'],['comments','评论'],...(isMine?[['following','关注'],['followers','粉丝']]:[]),['introduction','个人简介']] as [typeof section,string][]).map(([key,label])=><button key={key} disabled={saving||uploading} className={section===key?'selected':''} onClick={()=>select(key)}>{label}</button>)}</div>
    {section==='overview'?<ProfileOverview readme={activity.data?.introduction?.readme} loading={activity.loading} error={activity.error} onRetry={activity.reload}/>:activity.loading?<Loading/>:activity.error?<ErrorState error={activity.error} onRetry={activity.reload}/>:section==='introduction'?<div className="profile-introduction">{editing&&isMine?<>
      <label className="field-label">个人介绍<input value={draft.bio} disabled={saving||uploading} onChange={event=>setDraft({...draft,bio:event.target.value})} maxLength={500}/></label><label className="field-label">个人签名<textarea value={draft.signature} disabled={saving||uploading} onChange={event=>setDraft({...draft,signature:event.target.value})} maxLength={5000}/></label><h3>个人 README</h3><MarkdownComposer key={scope.current} value={draft.readme} onChange={readme=>setDraft({...draft,readme})} busy={saving} initialMode={appearance.composerMode} onUpload={onUpload} stickers={stickers} onImportStickers={onStickers} onMediaSettings={onMedia}/><div className="panel-actions"><button className="secondary-button" disabled={saving||uploading} onClick={()=>{setEditing(false);introductionScope.current='';setDraft(originalIntroduction.current);}}>取消</button><button className="primary-button" disabled={saving||uploading||!dirty} onClick={()=>void save()}><Save size={17}/>保存资料</button></div>
    </>:<><h3>个人介绍</h3>{activity.data?.introduction?.bio?<ProfileMarkdown source={activity.data.introduction.bio} label="个人介绍"/>:<p className="muted">暂未填写个人介绍</p>}<h3>个人签名</h3>{activity.data?.introduction?.signature?<ProfileMarkdown source={activity.data.introduction.signature} label="个人签名" signature/>:<p className="muted">暂未填写签名</p>}<ProfileOverview readme={activity.data?.introduction?.readme} loading={activity.loading} error={activity.error} onRetry={activity.reload}/>{isMine&&<button className="secondary-button" onClick={()=>setEditing(true)}>编辑简介和 README</button>}</>}</div>:section==='followers'||section==='following'?<div className="member-grid">{activity.data?.users?.length?activity.data.users.map(user=><MemberCard key={user.id} user={user} onClick={()=>onMember(user.id)}/>):<Empty>暂无{section==='followers'?'粉丝':'关注'}</Empty>}</div>:<>
      <div className="activity-list">{topics.map(post=><button className="activity-row" key={post.id} onClick={()=>onOpenPost(post)}><TopicPublicationDate value={publicationDates[Number(post.id)]||post.published} loading={datesLoading}/><span><strong>{post.title}</strong>{post.author&&<small>{post.author}</small>}</span><ArrowRight size={17}/></button>)}{items.map(item=>{const openItem=()=>onOpenPost(toPost({id:item.url.match(/post-(\d+)/)?.[1]||item.id,url:item.url,title:item.title}),false,true);return item.html?<div role="button" tabIndex={0} className="activity-row" key={item.id} onClick={event=>{const link=(event.target as HTMLElement).closest<HTMLAnchorElement>('a[href]');if(link){event.preventDefault();event.stopPropagation();const href=link.getAttribute('href')||'';try{const resolved=new URL(href,'https://www.nodeseek.com/').href;const linked=inboxLinkedPost(resolved);if(linked)onOpenPost(linked,false,true);else void window.seekdesk.openExternal(resolved);}catch{}return;}openItem();}} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openItem();}}}>{section==='topics'?<TopicPublicationDate value={publicationDates[Number(item.url.match(/post-(\d+)/)?.[1])]||item.date} loading={datesLoading}/>:<MessageSquare size={18}/>}<span><strong>{item.title}</strong>{section==='comments'&&activityCaption(item.date,item.floor)&&<small>{activityCaption(item.date,item.floor)}</small>}<div className="activity-snippet" dangerouslySetInnerHTML={{__html:item.html}}/></span><ArrowRight size={17}/></div>:<button className="activity-row" key={item.id} onClick={openItem}>{section==='topics'?<TopicPublicationDate value={publicationDates[Number(item.url.match(/post-(\d+)/)?.[1])]||item.date} loading={datesLoading}/>:<MessageSquare size={18}/>}<span><strong>{item.title}</strong>{section==='comments'&&activityCaption(item.date,item.floor)&&<small>{activityCaption(item.date,item.floor)}</small>}</span><ArrowRight size={17}/></button>;})}{!topics.length&&!items.length&&<Empty>暂无{section==='topics'?'主题':'评论'}</Empty>}</div>
      {missingDates&&<div className="publication-time-status" role="status">{datesLoading?'正在读取发帖时间…':<>部分发帖时间暂未读到。<button className="text-button" onClick={()=>setDateRetry(value=>value+1)}>重试时间读取</button></>}</div>}
    </>}
    {section!=='introduction'&&section!=='overview'&&<div className="panel-pagination"><button className="secondary-button" disabled={page===1||activity.loading} onClick={()=>setPage(page-1)}><ChevronLeft size={17}/>上一页</button><span>第 {page} 页</span><button className="secondary-button" disabled={!activity.data?.nextPage||activity.loading} onClick={()=>setPage(activity.data!.nextPage!)}>下一页<ChevronRight size={17}/></button></div>}
    </div>
  </section>;
}
function TopicPublicationDate({value,loading}:{value?:string;loading:boolean}) {
  const date=formatPublicationDate(value);
  return date?<time className="topic-publication-date" dateTime={date.iso} aria-label={'发帖时间 '+date.day+' '+date.time} title={'发帖时间 '+date.day+' '+date.time+'（本机时区）'}><span>{date.day}</span><small>{date.time}</small></time>:<span className="topic-publication-date">{loading?'读取时间…':'时间未知'}</span>;
}
function MemberCard({user,onClick}:{user:MemberProfile;onClick:()=>void}) {return <button className="member-card" onClick={onClick}><Avatar name={user.name} src={user.avatar} id={user.id} large/><span><strong>{user.name}</strong><small>UID {user.id}{user.rank!==undefined&&` · Lv ${user.rank}`}</small>{user.bio&&<small>{user.bio}</small>}</span><ChevronRight size={17}/></button>;}

const messageComposerSessions=new Map<string,symbol>();
export function NotificationsPanel({account,onBack,onOpenPost,onMember,onLogin,onNotify,appearance,stickers,onUpload,onStickers,onMedia,onRead,initialPeer,initialCategory,initialRequest,unread,onRegisterBack,onRegisterRefresh}:{account:AccountState;onBack:()=>void;onOpenPost:OpenPost;onMember:(id:number)=>void;onLogin:()=>void;onNotify:Notify;appearance:ParitySettings;stickers:StickerItem[];onUpload:(file:File,width?:number)=>Promise<string>;onStickers:()=>void;onMedia:()=>void;onRead:()=>void;initialPeer?:{id:number;name:string};initialCategory?:InboxCategory;initialRequest?:{category?:InboxCategory;seq:number};unread?:UnreadCounts;onRegisterBack?:(fn:(()=>void)|null)=>void;onRegisterRefresh?:(fn:(()=>void)|null)=>void}) {
  const requestedCategory=initialRequest?.category??initialCategory;
  const [category,setCategory]=useState<InboxCategory>(initialPeer?'messages':requestedCategory||preferredInboxCategory(unread)),[peer,setPeer]=useState(initialPeer),[content,setContent]=useState(''),[busy,setBusy]=useState(false),[switchBusy,setSwitchBusy]=useState(false),[revision,setRevision]=useState(0),[messageWidths,setMessageWidths]=useState<Record<string,number>>({}),[markdown,setMarkdown]=useState(true);
  const [openPeer,setOpenPeer]=useState(false),[peerInput,setPeerInput]=useState(''),[peerError,setPeerError]=useState(''),[contacts,setContacts]=useState<ConversationContact[]>([]),[selectedNotice,setSelectedNotice]=useState<ForumNotice|null>(null),[readIds,setReadIds]=useState<string[]>([]),[readFlash,setReadFlash]=useState<string[]>([]),[markBusy,setMarkBusy]=useState<string[]>([]),[markErrors,setMarkErrors]=useState<Record<string,string>>({});
  const [messageDraftLoading,setMessageDraftLoading]=useState(false),[messageDraftError,setMessageDraftError]=useState(''),[messageDraftRetry,setMessageDraftRetry]=useState(0),[unseenBottom,setUnseenBottom]=useState(false);
  const draftLoaded=useRef(''),messageEdited=useRef(0),messageSubmission=useRef(0),conversationScroll=useRef<HTMLDivElement>(null),sending=useRef(false),switching=useRef(false),marking=useRef(new Set<string>()),selectionMade=useRef(Boolean(initialPeer||requestedCategory)),initialAutoPicked=useRef(Boolean(initialPeer||requestedCategory||(unread&&(unread.mentions||unread.replies||unread.messages)))),ownerRef=useRef(account.id),scope=useRef(''),route=useRef(''),routeRevision=useRef(0),mounted=useRef(true);
  const routeKey=String(account.id||'')+':'+String(peer?.id||'');if(route.current!==routeKey){route.current=routeKey;routeRevision.current++;}ownerRef.current=account.id;scope.current=routeKey+':'+routeRevision.current;
  const [messageIntent,setMessageIntent]=useState(0),messageIntentRef=useRef(0),messageRequest=useRef(0),messageSession=useRef({scope:'',token:Symbol('private-composer')});
  if(messageSession.current.scope!==scope.current)messageSession.current={scope:scope.current,token:Symbol('private-composer')};
  const messageKey='message:'+(peer?.id||''),messageSessionKey=String(account.id||'')+':'+messageKey,messageLease=messageSession.current.token;
  const messageValue={content,markdown,imageWidths:messageWidths},latestMessage=useRef(messageValue);latestMessage.current=messageValue;
  const messageReceipt=useComposerReceipt(account.id,messageKey,messageValue,messageIntent);
  const ownsMessageDraft=()=>messageComposerSessions.get(messageSessionKey)===messageLease;
  useLayoutEffect(()=>{if(account.id&&peer)messageComposerSessions.set(messageSessionKey,messageLease);messageRequest.current++;sending.current=false;setBusy(false);},[messageSessionKey,messageLease]);
  const applyMessageDraft=(value:ReturnType<typeof restoreComposerDraft>)=>{const next={content:value.snapshot.content,markdown:value.snapshot.markdown!==false,imageWidths:value.snapshot.imageWidths||{}};latestMessage.current=next;messageIntentRef.current=value.intent;setMessageIntent(value.intent);setContent(next.content);setMarkdown(next.markdown);setMessageWidths(next.imageWidths);};
  const uploads=useComposerUploads();
  const query=useForumQuery({kind:'notifications',category},revision+(account.id||0)*100000,account.status==='signed-in',String(account.id||0)+':'+category);
  const conversation=useForumQuery({kind:'conversation',memberId:peer?.id||0},revision+(account.id||0)*100000,account.status==='signed-in'&&Boolean(peer),String(account.id||0)+':'+(peer?.id||0));
  const recentSnapshot=useRef<{owner?:number;rows:NonNullable<ForumQueryResult['conversations']>}>({rows:[]});
  const flashTimers=useRef(new Map<string,ReturnType<typeof setTimeout>>());
  const initialRoute=useRef(initialPeer?.id),previousUnread=useRef<{owner?:number;counts?:UnreadCounts}>({}),lastFocusSync=useRef(0),lastScrolledPeer=useRef<string>(''),lastMessageSignature=useRef<string>(''),pollFailures=useRef(0);
  const queryReloadRef=useRef(query.reload);queryReloadRef.current=query.reload;
  const conversationReloadRef=useRef(conversation.reload);conversationReloadRef.current=conversation.reload;
  if(query.data?.conversations)recentSnapshot.current={owner:account.id,rows:query.data.conversations};
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;for(const timer of flashTimers.current.values())clearTimeout(timer);flashTimers.current.clear();};},[]);
  useEffect(()=>{if(requestedCategory&&!initialPeer){selectionMade.current=true;initialAutoPicked.current=true;setCategory(requestedCategory);if(requestedCategory!=='messages')setPeer(undefined);setSelectedNotice(null);}},[requestedCategory,initialRequest?.seq,initialPeer]);
  useEffect(()=>{if(initialRoute.current===initialPeer?.id)return;void leaveConversation(()=>{initialRoute.current=initialPeer?.id;setPeer(initialPeer);setSelectedNotice(null);if(initialPeer){selectionMade.current=true;initialAutoPicked.current=true;setCategory('messages');}});},[initialPeer?.id,busy,uploads,switchBusy]);
  useEffect(()=>{
    if(account.status!=='signed-in'||!unread){previousUnread.current={};return;}
    const previous=previousUnread.current.owner===account.id?previousUnread.current.counts:undefined;
    previousUnread.current={owner:account.id,counts:unread};
    if(!previous)return;
    if(unread[category]>previous[category]){
      queryReloadRef.current();
      if(category==='messages'&&peer&&!sending.current&&!switching.current)conversationReloadRef.current();
    }
  },[account.id,account.status,category,peer?.id,unread?.mentions,unread?.replies,unread?.messages]);
  useEffect(()=>{pollFailures.current=0;},[account.id,category,peer?.id]);
  useEffect(()=>{
    if(!appearance.notificationPolling||account.status!=='signed-in')return;
    if(category==='messages'&&peer&&!conversation.fetching)pollFailures.current=conversation.error?Math.min(pollFailures.current+1,4):0;
    let active=true,timer:ReturnType<typeof setTimeout>|undefined;
    const schedule=()=>{
      clearTimeout(timer);
      if(!active||category!=='messages'||!peer||conversation.fetching)return;
      const delay=nextConversationPollDelayMs({focused:document.hasFocus(),visible:document.visibilityState==='visible',failures:pollFailures.current});
      if(delay===null)return;
      timer=setTimeout(()=>{
        if(!active||sending.current||switching.current)return;
        conversationReloadRef.current();
      },delay);
    };
    const onResume=()=>{
      if(!active)return;
      if(document.visibilityState==='visible'&&document.hasFocus()&&Date.now()-lastFocusSync.current>=3000){
        lastFocusSync.current=Date.now();
        queryReloadRef.current();
        if(category==='messages'&&peer&&!sending.current&&!switching.current&&!conversation.fetching)conversationReloadRef.current();
      }
      schedule();
    };
    schedule();
    window.addEventListener('focus',onResume);
    window.addEventListener('blur',schedule);
    document.addEventListener('visibilitychange',onResume);
    return()=>{active=false;clearTimeout(timer);window.removeEventListener('focus',onResume);window.removeEventListener('blur',schedule);document.removeEventListener('visibilitychange',onResume);};
  },[appearance.notificationPolling,account.status,account.id,category,peer?.id,conversation.fetching,conversation.error]);
  useEffect(()=>{if(query.data?.conversations)setReadIds(values=>values.some(value=>value.startsWith('messages:'))?values.filter(value=>!value.startsWith('messages:')):values);},[query.data?.conversations]);
  useEffect(()=>{if(!selectionMade.current&&!initialAutoPicked.current&&unread&&(unread.mentions||unread.replies||unread.messages)){initialAutoPicked.current=true;setCategory(preferredInboxCategory(unread));}},[unread?.mentions,unread?.replies,unread?.messages]);
  useEffect(()=>{let live=true;setContacts([]);setReadIds([]);setReadFlash([]);setMarkBusy([]);setMarkErrors({});marking.current.clear();for(const timer of flashTimers.current.values())clearTimeout(timer);flashTimers.current.clear();if(account.id)void window.seekdesk.readConversationContacts(account.id).then(rows=>{if(live)setContacts(rows);}).catch(()=>{});return()=>{live=false;};},[account.id]);
  useEffect(()=>{if(!account.id||!query.data?.conversations?.length)return;let live=true;const owner=account.id,ordered=[...query.data.conversations].reverse().map(item=>({id:item.id,name:item.name}));void (async()=>{if(window.seekdesk.rememberConversationContacts){const rows=await window.seekdesk.rememberConversationContacts(ordered,owner);if(live)setContacts(rows);return;}let rows:ConversationContact[]=[];for(const item of ordered){if(!live)return;rows=await window.seekdesk.rememberConversationContact(item,owner);}if(live)setContacts(rows);})().catch(()=>{});return()=>{live=false;};},[account.id,query.data?.conversations]);
  useEffect(()=>{if(!account.id||!peer)return;let live=true;const owner=account.id,name=conversation.data?.messages?.find(row=>row.peerName)?.peerName||peer.name;void window.seekdesk.rememberConversationContact({id:peer.id,name:name.startsWith('UID ')?'':name},owner).then(rows=>{if(live)setContacts(rows);}).catch(()=>{});return()=>{live=false;};},[account.id,peer?.id,peer?.name,conversation.data?.messages]);
  useEffect(()=>{draftLoaded.current='';messageEdited.current=0;messageIntentRef.current=0;setMessageIntent(0);sending.current=false;setBusy(false);setContent('');setMessageWidths({});setMarkdown(true);setMessageDraftError('');},[peer?.id,account.id]);
  useEffect(()=>{let live=true;setMessageDraftError('');setMessageDraftLoading(Boolean(peer&&account.id));if(peer&&account.id)void window.seekdesk.loadDraft('message:'+peer.id,account.id).then(value=>{if(live){draftLoaded.current=account.id+':message:'+peer.id;if(messageEdited.current===0)applyMessageDraft(restoreComposerDraft(account.id!,'message:'+peer.id,{content:value?.content||'',markdown:value?.markdown!==false,imageWidths:value?.imageWidths||{}}));}}).catch(error=>{if(live)setMessageDraftError(errorMessage(error));}).finally(()=>{if(live)setMessageDraftLoading(false);});return()=>{live=false;};},[peer?.id,account.id,messageDraftRetry]);
  useEffect(()=>{if(!peer||!account.id||busy||messageDraftLoading)return;const key='message:'+peer.id;if(draftLoaded.current!==account.id+':'+key||!ownsMessageDraft()||composerReceiptState(account.id,key,messageValue,messageIntentRef.current)==='accepted')return;const timer=setTimeout(()=>{if(ownsMessageDraft()&&composerReceiptState(account.id,key,messageValue,messageIntentRef.current)!=='accepted')void window.seekdesk.saveDraft(key,messageValue,account.id).catch(()=>{});},500);return()=>clearTimeout(timer);},[peer?.id,content,messageWidths,markdown,account.id,busy,messageReceipt,messageDraftLoading]);
  const messageDraftScope=scope.current,messageDraftRevision=messageSubmission.current;
  useUpdateDraftSaver(async()=>{
    if(account.status!=='signed-in'||!peer)return;
    const key='message:'+peer.id,currentScope=messageDraftScope;
    await saveUpdateDraft({owner:account.id,key,scope:currentScope,ready:draftLoaded.current===account.id+':'+key,value:{content,imageWidths:messageWidths,markdown}},
      {scope:()=>scope.current,busy:()=>sending.current},(draftKey,value,owner)=>window.seekdesk.saveDraft(draftKey,value,owner));
  },{owner:account.id,saveOnUnmount:true,isCurrent:()=>scope.current===messageDraftScope&&ownsMessageDraft()&&messageSubmission.current===messageDraftRevision&&composerReceiptState(account.id,messageKey,messageValue,messageIntent)!=='accepted'});
  useEffect(()=>{
    if(messageReceipt!=='accepted'||!peer||!account.id||sending.current||draftLoaded.current!==account.id+':'+messageKey||!ownsMessageDraft())return;
    const owner=account.id,key=messageKey,before=latestMessage.current;
    if(composerReceiptState(owner,key,before,messageIntentRef.current)!=='accepted')return;
    messageSubmission.current++;
    applyMessageDraft(restoreComposerDraft(owner,key,{...before,content:'',imageWidths:{}}));
    void window.seekdesk.saveDraft(key,null,owner).catch(()=>{if(mounted.current&&ownsMessageDraft())onNotify('私信已发送，但本机草稿未能同步，请勿重复发送。','info');});
  },[messageReceipt,peer?.id,account.id,content,markdown,messageWidths]);
  const bulkOwner=useRef<number|undefined>(undefined);
  const [bulkBusy,setBulkBusy]=useState(false);
  const markAll=async()=>{
    const owner=account.id;
    if(!owner||bulkOwner.current||marking.current.size)return;
    bulkOwner.current=owner;
    selectionMade.current=true;
    setBulkBusy(true);
    const failures:string[]=[];
    try{
      await Promise.all(([['mentions','@我'],['replies','回复'],['messages','私信']] as const).map(async([category,label])=>{
        if(!mounted.current||ownerRef.current!==owner)return;
        try{await window.seekdesk.writeForum({kind:'mark-category-read',category},owner);}
        catch(error){failures.push(label+'：'+errorMessage(error));}
      }));
      if(!mounted.current||ownerRef.current!==owner)return;
      setMarkErrors({});
      setReadIds([]);
      query.reload();
      onRead();
      if(failures.length)onNotify(failures.join('；'),'error');
      else onNotify('已将消息标为已读','success');
    }finally{
      bulkOwner.current=undefined;
      if(mounted.current)setBulkBusy(false);
    }
  };
  const mark=async(kind:InboxCategory,id:number)=>{const key=kind+':'+id,owner=account.id,operation=owner+':'+key;if(!owner||bulkOwner.current||marking.current.has(operation))return;selectionMade.current=true;marking.current.add(operation);setMarkBusy(values=>[...values,operation]);setMarkErrors(values=>({...values,[key]:''}));try{await window.seekdesk.writeForum({kind:'mark-read',category:kind,id},owner);if(mounted.current&&ownerRef.current===owner){setReadIds(values=>values.includes(key)?values:[...values,key]);setReadFlash(values=>[...values,key]);const previousTimer=flashTimers.current.get(operation);if(previousTimer)clearTimeout(previousTimer);flashTimers.current.set(operation,setTimeout(()=>{flashTimers.current.delete(operation);if(mounted.current&&ownerRef.current===owner)setReadFlash(values=>values.filter(value=>value!==key));},1300));onRead();}}catch(error){if(mounted.current&&ownerRef.current===owner)setMarkErrors(values=>({...values,[key]:errorMessage(error)}));}finally{marking.current.delete(operation);if(mounted.current)setMarkBusy(values=>values.filter(value=>value!==operation));}};
  useEffect(()=>{
    if(!peer||!conversation.data?.messages||!query.data?.conversations?.some(item=>item.id===peer.id&&item.unread))return;
    if(!readIds.includes('messages:'+peer.id))void mark('messages',peer.id);
  },[account.id,peer?.id,conversation.data,query.data]);
  useEffect(()=>{
    if(!peer||!conversation.data?.messages)return;
    const messages=conversation.data.messages,last=messages[messages.length-1];
    const peerKey=String(account.id||0)+':'+peer.id,signature=peerKey+':'+messages.length+':'+(last?.id||'');
    const switched=lastScrolledPeer.current!==peerKey;
    const changed=lastMessageSignature.current!==signature;
    if(!switched&&!changed)return;
    const shouldRefreshList=!switched&&changed&&messages.length>0;
    lastScrolledPeer.current=peerKey;
    lastMessageSignature.current=signature;
    if(shouldRefreshList)queryReloadRef.current();
    const node=conversationScroll.current;
    const nearBottom=!node||node.scrollHeight-node.scrollTop-node.clientHeight<=140;
    if(switched)setUnseenBottom(false);
    if(!switched&&!nearBottom&&!last?.mine){setUnseenBottom(true);return;}
    setUnseenBottom(false);
    const frame=requestAnimationFrame(()=>{const el=conversationScroll.current;if(el)el.scrollTop=el.scrollHeight;});
    return()=>cancelAnimationFrame(frame);
  },[account.id,peer?.id,conversation.data?.messages]);
  const leaveConversation=async(next:()=>void)=>{
    if(sending.current||switching.current||getComposerUploadCount()>0)return;
    if(!peer||!account.id){next();return;}
    const owner=account.id,operationScope=scope.current,key='message:'+peer.id,acceptedSnapshot=composerReceiptState(account.id,key,latestMessage.current,messageIntentRef.current)==='accepted';switching.current=true;setSwitchBusy(true);
    try{if(acceptedSnapshot)await window.seekdesk.saveDraft(key,null,owner);else await saveUpdateDraft({owner,key,scope:operationScope,ready:draftLoaded.current===owner+':'+key,value:latestMessage.current},
      {scope:()=>scope.current,busy:()=>sending.current||getComposerUploadCount()>0},(draftKey,value,savedOwner)=>window.seekdesk.saveDraft(draftKey,value,savedOwner));if(mounted.current&&ownerRef.current===owner&&scope.current===operationScope)next();}
    catch(error){if(mounted.current&&ownerRef.current===owner){onNotify(acceptedSnapshot?'私信已发送，但本机草稿未能同步，请勿重复发送。':errorMessage(error),acceptedSnapshot?'info':'error');if(acceptedSnapshot&&scope.current===operationScope)next();}}
    finally{switching.current=false;if(mounted.current)setSwitchBusy(false);}
  };
  const selectPeer=(value:{id:number;name:string})=>leaveConversation(()=>{selectionMade.current=true;setCategory('messages');setPeer(value);setSelectedNotice(null);});
  const rememberMessageEdit=(next:typeof latestMessage.current)=>{if(!account.id||!peer)return;latestMessage.current=next;messageEdited.current++;const intent=editComposerDraft(account.id,messageKey,next);messageIntentRef.current=intent;setMessageIntent(intent);};
  const editMessage=(value:string)=>{rememberMessageEdit({...latestMessage.current,content:value});setContent(value);};
  const editWidths=(value:Record<string,number>)=>{rememberMessageEdit({...latestMessage.current,imageWidths:value});setMessageWidths(value);};
  const editMarkdown=(value:boolean)=>{rememberMessageEdit({...latestMessage.current,markdown:value});setMarkdown(value);};
  const send=async()=>{
    if(!peer||!content.trim()||!account.id||draftLoaded.current!==account.id+':'+messageKey||sending.current||switching.current||getComposerUploadCount()>0||content.length>20000||!ownsMessageDraft())return;
    const operationScope=scope.current,target=peer.id,owner=account.id,key=messageKey,snapshot={...latestMessage.current,imageWidths:{...latestMessage.current.imageWidths}},intent=messageIntentRef.current,lease=messageLease,sessionKey=messageSessionKey;
    const ticket=beginComposerSubmission(owner,key,snapshot,intent);if(!ticket)return;
    const request=++messageRequest.current;
    const owns=()=>messageComposerSessions.get(sessionKey)===lease;
    const current=()=>messageRequest.current===request&&operationScope===scope.current&&ownerRef.current===owner&&owns();
    const visible=()=>mounted.current&&current();
    sending.current=true;setBusy(true);let accepted=false;
    try{
      const prepared=snapshot.markdown?await window.seekdesk.prepareImages(snapshot.content,snapshot.imageWidths):snapshot.content;
      if(!visible()||getComposerUploadCount()>0)return;
      const result=await window.seekdesk.forumAction({kind:'message',memberId:target,content:prepared,markdown:snapshot.markdown},owner);
      accepted=true;acceptComposerSubmission(ticket);
      let localSaved=true;
      if(owns()){
        const unchanged=!current()||sameComposerSnapshot(snapshot,latestMessage.current)&&composerReceiptState(owner,key,latestMessage.current,messageIntentRef.current)==='accepted';
        try{
          if(unchanged){
            if(current())messageSubmission.current++;
            if(visible())applyMessageDraft(restoreComposerDraft(owner,key,{...snapshot,content:'',imageWidths:{}}));
            await window.seekdesk.saveDraft(key,null,owner);
          }else await window.seekdesk.saveDraft(key,latestMessage.current,owner);
        }catch{localSaved=false;}
      }
      if(!visible())return;
      onNotify(localSaved?result.message:'私信已发送，但本机草稿未能同步，请勿重复发送。',localSaved?'success':'info');
      setRevision(value=>value+1);
    }catch(error){if(visible())onNotify(accepted?'私信已发送，但本机草稿未能同步，请勿重复发送。':errorMessage(error),accepted?'info':'error');}
    finally{
      rejectComposerSubmission(ticket);
      if(messageRequest.current===request){sending.current=false;if(mounted.current)setBusy(false);}
      if(!mounted.current&&!accepted&&owns())void window.seekdesk.saveDraft(key,snapshot,owner).catch(()=>{});
    }
  };
  const leaveRef=useRef<()=>void>(()=>{});
  leaveRef.current=()=>void leaveConversation(onBack);
  const refreshInboxRef=useRef<()=>void>(()=>{});
  refreshInboxRef.current=()=>{if(busy||uploads||switchBusy)return;setReadIds([]);setRevision(v=>v+1);query.reload();onRead();if(peer)conversation.reload();};
  useEffect(()=>{onRegisterBack?.(()=>leaveRef.current());onRegisterRefresh?.(()=>refreshInboxRef.current());return()=>{onRegisterBack?.(null);onRegisterRefresh?.(null);};},[onRegisterBack,onRegisterRefresh]);
  if(account.status!=='signed-in')return <LoginPrompt onLogin={onLogin}/>;
  const recent=query.data?.conversations||(recentSnapshot.current.owner===account.id?recentSnapshot.current.rows:[]),remembered=contacts.filter(contact=>!recent.some(item=>item.id===contact.id)),older=peer&&!recent.some(item=>item.id===peer.id)&&!remembered.some(item=>item.id===peer.id)?[peer,...remembered]:remembered;
  const lookupPeer=()=>{const id=memberFromInput(peerInput);if(!id||id===account.id){setPeerError('请输入其他成员的有效 UID 或 NodeSeek 个人主页链接。');return;}void leaveConversation(()=>{selectionMade.current=true;setCategory('messages');setPeer({id,name:contacts.find(item=>item.id===id)?.name||'UID '+id});setSelectedNotice(null);setOpenPeer(false);setPeerInput('');setPeerError('');});};
  const lookup=<form className="inbox-peer-lookup" aria-label="查找旧私信" onSubmit={event=>{event.preventDefault();lookupPeer();}}><input aria-label="查找旧私信" value={peerInput} disabled={busy||uploads||switchBusy} onChange={event=>{setPeerInput(event.target.value);setPeerError('');}} placeholder="UID 或个人主页链接"/><button className="secondary-button" disabled={busy||uploads||switchBusy||!peerInput.trim()} type="submit">打开</button>{peerError&&<small role="alert">{peerError}</small>}</form>;
  const unreadNotice=(notice:ForumNotice)=>notice.unread&&!readIds.includes(category+':'+notice.id);
  const readButton=(kind:InboxCategory,id:number,name:string)=>{const key=kind+':'+id,pending=markBusy.includes(account.id+':'+key);return <button className="inbox-read-button" disabled={pending||bulkBusy} aria-label={name+'：'+(markErrors[key]?'重试标为已读':'标为已读')} title={pending?'正在标为已读…':markErrors[key]?'标记失败，点击重试':'标为已读'} onClick={()=>void mark(kind,id)}>{pending?<LoaderCircle size={15} className="spin"/>:<i className="unread-dot"/>}</button>;};
  const readSlot=(kind:InboxCategory,id:number,name:string,unread:boolean)=> <span className="inbox-read-slot">{unread?readButton(kind,id,name):readFlash.includes(kind+':'+id)?<span className="inbox-read-confirmed" role="status" aria-label="已标为已读"><Check size={12}/></span>:null}</span>;
  const conversationRow=(item:{id:number;name:string;preview?:string;date?:string;unread?:boolean})=><div key={item.id} className={'notification-row conversation-row'+(item.unread&&!readIds.includes('messages:'+item.id)?' unread':'')+(peer?.id===item.id?' selected':'')}><button className="conversation-select" disabled={busy||uploads||switchBusy} aria-label={'打开与 '+(item.name||'UID '+item.id)+' 的私信'} onClick={()=>selectPeer({id:item.id,name:item.name||'UID '+item.id})}><Avatar name={item.name} id={item.id} large/><span><span className="inbox-row-head"><strong>{item.name||'UID '+item.id}</strong>{item.date&&<small>{dateLabel(item.date)}</small>}</span>{item.preview&&<p>{item.preview}</p>}</span></button>{readSlot('messages',item.id,item.name||'UID '+item.id,Boolean(item.unread&&!readIds.includes('messages:'+item.id)))}{markErrors['messages:'+item.id]&&<small className="inbox-read-error" role="alert">{markErrors['messages:'+item.id]}</small>}</div>;
  const compose=peer&&<div className="message-compose">
    {messageDraftError&&<div className="notice warning" role="alert"><span>本机草稿读取失败：{messageDraftError}。重试时会保留当前输入。</span><button className="text-button" disabled={busy||uploads||messageDraftLoading} onClick={()=>setMessageDraftRetry(value=>value+1)}>重试草稿读取</button></div>}
    {markdown?<MarkdownComposer key={account.id+':message:'+peer.id} value={content} onChange={editMessage} onSubmit={()=>void send()} busy={busy} imageWidths={messageWidths} onImageWidthsChange={editWidths} label="私信内容" placeholder="写私信…" initialMode={appearance.composerMode} sendShortcut={appearance.sendShortcut} onUpload={onUpload} stickers={stickers} onImportStickers={onStickers} onMediaSettings={onMedia}/>:<label className="plain-message-editor"><span>私信内容<small>纯文本</small></span><textarea aria-label="私信内容" placeholder="写私信…" value={content} maxLength={20000} disabled={busy||uploads} onChange={event=>editMessage(event.target.value)} onKeyDown={event=>{if(event.nativeEvent.isComposing||event.keyCode===229||busy||getComposerUploadCount()>0)return;if(event.key==='Enter'&&!event.shiftKey&&!event.altKey&&(appearance.sendShortcut==='enter'&&!event.ctrlKey&&!event.metaKey||appearance.sendShortcut==='ctrl-enter'&&(event.ctrlKey||event.metaKey))){event.preventDefault();void send();}}}/><small>{appearance.sendShortcut==='ctrl-enter'?'Ctrl + Enter 发送':appearance.sendShortcut==='enter'?'Enter 发送 · Shift + Enter 换行':'点击发送按钮'}</small></label>}<div className="panel-actions"><label className="message-markdown-toggle"><input type="checkbox" checked={markdown} disabled={busy||uploads} onChange={event=>editMarkdown(event.target.checked)}/>Markdown</label><span className="muted">{uploads?'图片上传中…':messageDraftLoading?'正在读取本机草稿…':messageReceipt==='pending'?'这条私信正在发送，请勿重复发送':messageReceipt==='accepted'?'这条私信已发送，正在同步草稿':content.length+' / 20,000'}</span><button className="primary-button" disabled={busy||uploads||draftLoaded.current!==account.id+':'+messageKey||messageReceipt!=='none'||!content.trim()||content.length>20000} onClick={()=>void send()}><Send size={17}/>发送私信</button></div></div>;
  const onListKeyDown=(event:React.KeyboardEvent<HTMLDivElement>)=>{
    if(!['ArrowDown','ArrowUp'].includes(event.key)||event.altKey||event.ctrlKey||event.metaKey)return;
    const target=event.target as HTMLElement;if(target.matches('input,textarea,select'))return;
    const items=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('.conversation-select:not(:disabled),.notice-content:not(:disabled)')];
    if(!items.length)return;
    const index=items.indexOf(target.closest('button') as HTMLButtonElement);
    const next=index<0?(event.key==='ArrowDown'?0:items.length-1):Math.max(0,Math.min(items.length-1,index+(event.key==='ArrowDown'?1:-1)));
    event.preventDefault();items[next]?.focus();items[next]?.scrollIntoView({block:'nearest'});items[next]?.click();
  };
  return <section className="full-page notifications-page" inert={switchBusy||undefined}><PageHeading title="通知与私信" onBack={()=>void leaveConversation(onBack)}><button className="secondary-button" disabled={bulkBusy||markBusy.length>0} onClick={()=>void markAll()}><Check size={17}/>{bulkBusy?'正在标记…':'全部已读'}</button><button className="secondary-button" onClick={()=>{setPeerInput('');setPeerError('');setOpenPeer(true);}}><Plus size={17}/>新建私信</button><IconButton label="刷新通知" disabled={busy||uploads||switchBusy} onClick={()=>refreshInboxRef.current()}><RefreshCw size={18}/></IconButton></PageHeading>
    <div className="section-tabs">{([['mentions','@我'],['replies','回复'],['messages','私信']] as const).map(([id,label])=><button key={id} className={category===id?'selected':''} disabled={busy||uploads||switchBusy} onClick={()=>void leaveConversation(()=>{selectionMade.current=true;setCategory(id);setPeer(undefined);setSelectedNotice(null);})}>{label}{Boolean(unread?.[id])&&<span className="inbox-tab-count">{unread![id]}</span>}</button>)}</div>
    <div className={'inbox-master-detail'+(category==='messages'?' inbox-conversations':'')}>
      <div className="page-scroll notification-list" aria-label={category==='messages'?'私信联系人':'通知列表'} onKeyDown={onListKeyDown}>{category==='messages'&&lookup}{query.error&&query.data&&<div className="inbox-inline-error" role="status"><span>刷新失败：{query.error}</span><button className="text-button" onClick={query.reload}>重试</button></div>}{query.loading&&!query.data&&(category!=='messages'||!recent.length)?<Loading/>:query.error&&!query.data&&(category!=='messages'||!recent.length)?<ErrorState error={query.error} onRetry={query.reload}/>:category==='messages'?<>{recent.length>0&&<><h3 className="conversation-group-label">最近对话</h3>{recent.map(conversationRow)}</>}{older.length>0&&<><h3 className="conversation-group-label">较早的对话</h3>{older.map(conversationRow)}</>}{!recent.length&&!older.length&&<Empty>暂无私信</Empty>}</>:<>{query.data?.notices?.map(notice=><div className={'notification-row'+(unreadNotice(notice)?' unread':'')+(selectedNotice?.id===notice.id?' selected':'')} key={notice.id}><button disabled={!notice.authorId} aria-label={'查看 '+(notice.author||'用户')+' 资料'} onClick={()=>notice.authorId&&onMember(notice.authorId)}><Avatar name={notice.author} id={notice.authorId}/></button><button className="notice-content" onClick={()=>{selectionMade.current=true;setSelectedNotice(notice);if(unreadNotice(notice))void mark(category,Number(notice.id));}}><span className="inbox-row-head"><strong>{notice.author}</strong><small>{dateLabel(notice.date)} · #{notice.floor}</small></span><p>{notice.title}</p></button>{readSlot(category,Number(notice.id),notice.title,Boolean(unreadNotice(notice)))}{markErrors[category+':'+notice.id]&&<small className="inbox-read-error" role="alert">{markErrors[category+':'+notice.id]}</small>}</div>)}{!query.data?.notices?.length&&<Empty>暂无{category==='mentions'?'提及':'回复'}通知</Empty>}</>}</div>
      {category==='messages'?<div className="inbox-conversation-detail" aria-label="私信详情">{peer?<><header className="conversation-heading"><Avatar name={peer.name} id={peer.id}/><strong>{peer.name}</strong><button className="text-button" onClick={()=>onMember(peer.id)}>查看资料</button></header>{conversation.error&&conversation.data&&<div className="inbox-inline-error" role="status"><span>对话刷新失败：{conversation.error}</span><button className="text-button" onClick={conversation.reload}>重试</button></div>}{conversation.loading&&!conversation.data?<Loading label="正在读取对话…"/>:conversation.error&&!conversation.data?<ErrorState error={conversation.error} onRetry={conversation.reload}/>:<><div ref={conversationScroll} className="conversation-scroll" onScroll={event=>{if(unseenBottom&&event.currentTarget.scrollHeight-event.currentTarget.scrollTop-event.currentTarget.clientHeight<=80)setUnseenBottom(false);}}>{conversation.data?.messages?.length?conversation.data.messages.map(message=><article className={'private-message'+(message.mine?' mine':'')} key={message.id}><div className="private-message-meta">{message.mine?'我':message.peerName||peer.name} · {dateLabel(message.date,true)}</div><DirectMessageBody message={message} onNavigate={url=>{const post=inboxLinkedPost(url);if(post)onOpenPost(post,false,true);else void window.seekdesk.openExternal(url);}}/></article>):<Empty>暂无私信，发送第一条消息吧。</Empty>}{unseenBottom&&<button type="button" className="inbox-unseen-jump" onClick={()=>{setUnseenBottom(false);const el=conversationScroll.current;if(el)el.scrollTo({top:el.scrollHeight,behavior:'smooth'});}}>有新消息 ↓</button>}</div>{compose}</>}</>:<Empty>选择一段私信</Empty>}</div>:<div className="notification-detail-scroll">{selectedNotice?<NotificationPreview key={account.id+':'+category+':'+selectedNotice.id} notice={selectedNotice} category={category} revision={revision} onOpenPost={onOpenPost} onMember={onMember}/>:<Empty>选择一条通知查看回复正文</Empty>}</div>}
    </div>
    {openPeer&&<Modal title="打开私信会话" onClose={()=>setOpenPeer(false)}><form onSubmit={event=>{event.preventDefault();lookupPeer();}}><label className="field-label">UID 或个人主页链接<input autoFocus value={peerInput} onChange={event=>setPeerInput(event.target.value)} placeholder="12345 或 https://www.nodeseek.com/space/12345"/></label>{peerError&&<p className="danger-text" role="alert">{peerError}</p>}<div className="panel-actions"><button type="button" className="secondary-button" onClick={()=>setOpenPeer(false)}>取消</button><button className="primary-button" disabled={!peerInput.trim()} type="submit">打开会话</button></div></form></Modal>}
  </section>;
}

const topicComposerSessions=new Map<string,symbol>();
export function TopicComposerPanel({account,source,inline=false,onBack,onPublished,onNotify,onLogin,appearance,stickers,onUpload,onStickers,onMedia,onRegisterBack}:{account:AccountState;source?:{url:string;floor:string};inline?:boolean;onBack:()=>void;onPublished:(post:Post)=>void;onNotify:Notify;onLogin:()=>void;appearance:ParitySettings;stickers:StickerItem[];onUpload:(file:File,width?:number)=>Promise<string>;onStickers:()=>void;onMedia:()=>void;onRegisterBack?:(fn:(()=>void)|null)=>void}) {
  const [title,setTitle]=useState(''),[category,setCategory]=useState('daily'),[rank,setRank]=useState(0),[content,setContent]=useState(''),[widths,setWidths]=useState<Record<string,number>>({}),[busy,setBusy]=useState(false),[confirmation,setConfirmation]=useState(''),[loaded,setLoaded]=useState(false),[draftError,setDraftError]=useState(''),[draftRetry,setDraftRetry]=useState(0),[intent,setIntent]=useState(0);
  const uploading=useComposerUploads();
  const options=useForumQuery(source?{kind:'edit-source',url:source.url,floor:source.floor}:{kind:'composer-options'},account.id||0),draftKey=source?`edit:${source.url.match(/post-(\d+)/)?.[1]||'unknown'}:${source.floor}`:'new-topic';const edit=options.data?.edit;
  const loadedDraftScope=useRef(''),topicSubmission=useRef(0),publishing=useRef(false),composerScope=useRef(''),mounted=useRef(false),publicationRequest=useRef(0),session=useRef(Symbol('topic-composer')),intentRef=useRef(0);
  const currentDraftScope=String(account.id||'')+':'+draftKey,topicDraftRevision=topicSubmission.current;composerScope.current=currentDraftScope;
  const latestDraft=useRef({title,content,category,rank,imageWidths:widths});latestDraft.current={title,content,category,rank,imageWidths:widths};
  const receipt=useComposerReceipt(account.id,draftKey,latestDraft.current,intent);
  const applyDraft=(snapshot:typeof latestDraft.current|Partial<typeof latestDraft.current>,nextIntent:number)=>{const next={title:snapshot.title||'',content:snapshot.content||'',category:snapshot.category||'daily',rank:snapshot.rank||0,imageWidths:snapshot.imageWidths||{}};latestDraft.current=next;intentRef.current=nextIntent;setIntent(nextIntent);setTitle(next.title);setContent(next.content);setCategory(next.category);setRank(next.rank);setWidths(next.imageWidths);};
  const editDraft=(patch:Partial<typeof latestDraft.current>)=>{const next={...latestDraft.current,...patch};applyDraft(next,account.id?editComposerDraft(account.id,draftKey,next):0);};
  const sameDraft=(snapshot:typeof latestDraft.current)=>{const current=latestDraft.current;return snapshot.title===current.title&&snapshot.content===current.content&&snapshot.category===current.category&&snapshot.rank===current.rank&&JSON.stringify(snapshot.imageWidths)===JSON.stringify(current.imageWidths);};
  const ownsDraft=()=>composerScope.current===currentDraftScope&&topicComposerSessions.get(currentDraftScope)===session.current;
  useLayoutEffect(()=>{mounted.current=true;topicComposerSessions.set(currentDraftScope,session.current);publicationRequest.current++;publishing.current=false;setBusy(false);setConfirmation('');return()=>{mounted.current=false;};},[currentDraftScope]);
  useEffect(()=>{let current=true;loadedDraftScope.current='';setLoaded(false);setDraftError('');applyDraft({title:'',content:'',category:'daily',rank:0,imageWidths:{}},0);if(source&&!edit)return()=>{current=false;};void window.seekdesk.loadDraft(draftKey,account.id).then(value=>{if(!current)return;const original=edit?{title:edit.title||'',content:edit.content,category:edit.category||'daily',rank:edit.rank||0,imageWidths:{}}:undefined;const fallback=value?{title:value.title||'',content:value.content,category:value.category||'daily',rank:value.rank||0,imageWidths:value.imageWidths||{}}:original||{title:'',content:'',category:'daily',rank:0,imageWidths:{}};const restored=account.id?restoreComposerDraft(account.id,draftKey,fallback,{authoritativeEdit:original}):{snapshot:fallback,intent:0};applyDraft(restored.snapshot,restored.intent);loadedDraftScope.current=currentDraftScope;setLoaded(true);if(!source&&account.id&&composerReceiptState(account.id,draftKey,fallback,restored.intent)==='accepted')void window.seekdesk.saveDraft(draftKey,null,account.id).catch(()=>{if(current)onNotify('该主题已发布，但本机旧草稿尚未同步，请勿重复提交。','info');});}).catch(error=>{if(current)setDraftError(errorMessage(error));});return()=>{current=false;};},[draftKey,account.id,edit?.content,draftRetry]);
  useEffect(()=>{if(!loaded||!account.id||loadedDraftScope.current!==currentDraftScope||source&&!edit?.editable||busy||receipt==='accepted')return;const snapshot={title,content,category,rank,imageWidths:widths},atIntent=intent;const timer=setTimeout(()=>{if(ownsDraft()&&intentRef.current===atIntent&&sameComposerSnapshot(latestDraft.current,snapshot)&&composerReceiptState(account.id,draftKey,snapshot,atIntent)!=='accepted')void window.seekdesk.saveDraft(draftKey,snapshot,account.id).catch(error=>{if(mounted.current&&ownsDraft())onNotify(errorMessage(error),'error');});},600);return()=>clearTimeout(timer);},[title,content,category,rank,widths,draftKey,loaded,account.id,busy,intent,receipt]);
  useEffect(()=>{if(source||!account.id||!loaded||publishing.current||!ownsDraft()||composerReceiptState(account.id,draftKey,latestDraft.current,intentRef.current)!=='accepted')return;const current=latestDraft.current;topicSubmission.current++;const cleared=restoreComposerDraft(account.id,draftKey,current);applyDraft(cleared.snapshot,cleared.intent);setConfirmation('');onNotify('该主题已发布，未修改的旧草稿已移除。','info');void window.seekdesk.saveDraft(draftKey,null,account.id).catch(()=>{if(mounted.current&&ownsDraft())onNotify('该主题已发布，但本机旧草稿尚未同步，请勿重复提交。','info');});},[receipt,loaded,busy,account.id,draftKey]);
  useUpdateDraftSaver(()=>composerReceiptState(account.id,draftKey,latestDraft.current,intentRef.current)==='accepted'?Promise.resolve():saveUpdateDraft({owner:account.status==='signed-in'?account.id:undefined,key:draftKey,scope:currentDraftScope,ready:loaded&&loadedDraftScope.current===currentDraftScope,readOnly:Boolean(source&&!edit?.editable),value:{title,content,category,rank,imageWidths:widths}},
    {scope:()=>composerScope.current,busy:()=>publishing.current},(key,value,owner)=>window.seekdesk.saveDraft(key,value,owner)),{owner:account.id,saveOnUnmount:true,isCurrent:()=>ownsDraft()&&topicSubmission.current===topicDraftRevision&&composerReceiptState(account.id,draftKey,{title,content,category,rank,imageWidths:widths},intentRef.current)!=='accepted'});
  const safeBackRef=useRef<()=>void>(()=>{});
  safeBackRef.current=()=>{if(busy||uploading)return;onBack();};
  useEffect(()=>{if(inline)return;onRegisterBack?.(()=>safeBackRef.current());return()=>onRegisterBack?.(null);},[inline,onRegisterBack]);
  if(account.status!=='signed-in')return <LoginPrompt onLogin={onLogin}/>;
  const canPublish=Boolean(account.id&&loaded&&loadedDraftScope.current===currentDraftScope&&!busy&&!uploading&&receipt==='none'&&content.trim()&&content.length<=20000&&title.length<=150&&((source&&edit?.mode==='edit-comment')||title.trim())&&(source?edit?.editable:options.data?.options?.canPost));
  const publish=async(confirmed=false)=>{
    if(!canPublish||publishing.current||getComposerUploadCount()>0||!ownsDraft())return;
    const owner=account.id!,scope=currentDraftScope,key=draftKey,snapshot={...latestDraft.current,imageWidths:{...latestDraft.current.imageWidths}},request=++publicationRequest.current;
    const ticket=beginComposerSubmission(owner,key,snapshot,intentRef.current);if(!ticket)return;
    const current=()=>publicationRequest.current===request&&composerScope.current===scope&&topicComposerSessions.get(scope)===session.current;
    const visible=()=>mounted.current&&current();
    publishing.current=true;setBusy(true);let accepted=false;
    try{
      const prepared=await window.seekdesk.prepareImages(snapshot.content,snapshot.imageWidths);
      if(!visible()||getComposerUploadCount()>0)return;
      const result=await window.seekdesk.writeForum(source?{kind:'edit',url:source.url,floor:source.floor,...(source.floor==='0'?{title:snapshot.title}:{}),content:prepared}:{kind:'new-topic',title:snapshot.title,content:prepared,category:snapshot.category,rank:snapshot.rank,confirmed},owner);
      if(result.confirmation){if(visible())setConfirmation(result.confirmation);return;}
      accepted=true;acceptComposerSubmission(ticket);
      if(!current())return;
      let draftSaved=true;
      try{
        if(sameDraft(snapshot)&&composerReceiptState(owner,key,latestDraft.current,intentRef.current)==='accepted'){
          topicSubmission.current++;
          await window.seekdesk.saveDraft(key,null,owner);
          if(visible()&&sameDraft(snapshot)){setLoaded(false);setContent('');setTitle('');}
          else if(current()&&!sameDraft(snapshot))await window.seekdesk.saveDraft(key,latestDraft.current,owner);
        }else await window.seekdesk.saveDraft(key,latestDraft.current,owner);
      }catch{draftSaved=false;}
      if(!visible())return;
      onNotify(draftSaved?result.message:'服务器已保存内容，但本机草稿未能同步，请勿重复提交。',draftSaved?'success':'info');
      if(result.url)onPublished(toPost({id:String(result.postId||result.url.match(/post-(\d+)/)?.[1]||''),url:result.url,title:snapshot.title||'帖子'}));else onBack();
    }catch(error){if(visible())onNotify(errorMessage(error),'error');}
    finally{
      rejectComposerSubmission(ticket);
      if(publicationRequest.current===request){publishing.current=false;if(mounted.current)setBusy(false);}
      // Leaving during image preparation must not lose the draft, and a later
      // composer for the same owner/key must never be overwritten by this one.
      if(!mounted.current&&!accepted&&current()&&composerReceiptState(owner,key,latestDraft.current,intentRef.current)!=='accepted')void window.seekdesk.saveDraft(key,latestDraft.current,owner).catch(()=>{});
    }
  };
  const editorTitle=source?(edit?.mode==='edit-comment'?'编辑回复':'编辑帖子'):'发表新帖';
  const publishButton=<button data-testid="publish-topic" className="primary-button" disabled={!canPublish} onClick={()=>void publish()}>{busy?<LoaderCircle className="spin" size={17}/>:<Send size={17}/>} {source?'保存修改':'发布帖子'}</button>;
  const saveLocalDraft=async()=>{if(!account.id||publishing.current||!loaded||!ownsDraft()||composerReceiptState(account.id,draftKey,latestDraft.current,intentRef.current)==='accepted')return;try{await window.seekdesk.saveDraft(draftKey,latestDraft.current,account.id);if(mounted.current&&ownsDraft())onNotify('草稿已保存','success');}catch(error){if(mounted.current&&ownsDraft())onNotify(errorMessage(error),'error');}};
  return <section className={inline?'inline-topic-editor':'full-page topic-compose-page'} aria-label={inline?'楼层原地编辑':undefined}>
    {inline?<header className="inline-editor-heading"><strong>{editorTitle}</strong><div><button className="secondary-button" disabled={busy} onClick={onBack}>取消</button>{publishButton}</div></header>:<PageHeading title={editorTitle} onBack={onBack} backDisabled={busy}><button className="secondary-button" disabled={busy||!loaded||receipt==='accepted'} onClick={()=>void saveLocalDraft()}><Save size={17}/>保存草稿</button>{publishButton}</PageHeading>}
    {options.loading?<Loading/>:options.error?<ErrorState error={options.error} onRetry={busy?undefined:options.reload}/>:draftError?<ErrorState error={draftError} onRetry={()=>setDraftRetry(value=>value+1)}/>:<div className="topic-editor-container">
      {(!source||edit?.mode==='edit-post')&&<><input className="topic-title-input" aria-label="帖子标题" placeholder="请输入帖子标题" value={title} disabled={busy||!loaded} onChange={event=>editDraft({title:event.target.value})} maxLength={150}/>{!source&&<div className="compose-metadata"><label>论坛版块<select aria-label="发帖版块" value={category} disabled={busy||!loaded} onChange={event=>editDraft({category:event.target.value})}>{(options.data?.options?.categories||defaultCategories).map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label><label>阅读限制<select aria-label="帖子阅读限制" value={rank} disabled={busy||!loaded} onChange={event=>editDraft({rank:Number(event.target.value)})}>{(options.data?.options?.ranks||Array.from({length:8},(_,i)=>({value:i,title:i?`Lv ${i} 及以上`:'所有人可见'}))).map(item=><option key={item.value} value={item.value}>{item.title}</option>)}</select></label><span className="muted">草稿自动保存在本机</span></div>}</>}
      <MarkdownComposer key={currentDraftScope} value={content} onChange={value=>editDraft({content:value})} onSubmit={()=>void publish()} disabled={!loaded||Boolean(source&&!edit?.editable)} busy={busy} initialMode={inline?'edit':appearance.composerMode} label={source?'编辑正文':'帖子正文'} placeholder="开始编写你的帖子…" sendShortcut={appearance.sendShortcut} onUpload={onUpload} stickers={stickers} onImportStickers={onStickers} onMediaSettings={onMedia} imageWidths={widths} onImageWidthsChange={imageWidths=>editDraft({imageWidths})}/>
      <footer className="composer-status"><span>{content.length} / 20,000 字 · 支持 Markdown</span>{uploading&&<span role="status">图片上传完成后即可发布</span>}{source&&!edit?.editable&&<span>当前账号没有编辑此内容的权限</span>}</footer>
    </div>}
    {confirmation&&<Modal title="确认发布" onClose={()=>{if(!publishing.current)setConfirmation('');}}><p>{confirmation}</p><div className="panel-actions"><button className="secondary-button" disabled={busy} onClick={()=>setConfirmation('')}>取消</button><button className="primary-button" disabled={busy||uploading} onClick={()=>{setConfirmation('');void publish(true);}}>确认发布</button></div></Modal>}
  </section>;
}
export const defaultCategories=[{id:'daily',title:'日常'},{id:'tech',title:'技术'},{id:'info',title:'情报'},{id:'review',title:'测评'},{id:'trade',title:'交易'},{id:'carpool',title:'拼车'},{id:'dev',title:'Dev'},{id:'photo-share',title:'贴图'},{id:'promotion',title:'推广'},{id:'life',title:'生活'},{id:'inside',title:'内版'},{id:'sandbox',title:'沙盒'},{id:'expose',title:'曝光'}];

export function SearchPanel({history,onHistory,onClose,onPosts,onMember,onOpenPost}:{history:SearchHistory[];onHistory:(value:SearchHistory[])=>void;onClose:()=>void;onPosts:(result:ForumQueryResult,term:string,categories:string[])=>void;onMember:(id:number)=>void;onOpenPost:OpenPost}) {
  const [term,setTerm]=useState(''),[mode,setMode]=useState<'posts'|'users'>('posts'),[categories,setCategories]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[users,setUsers]=useState<MemberProfile[]|null>(null);const token=useRef(0),mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;token.current++;};},[]);
  const dismiss=()=>{token.current++;onClose();};
  const invalidate=()=>{token.current++;setBusy(false);setError('');setUsers(null);};
  const search=async(text=term,kind=mode,scope=categories)=>{const clean=text.trim();if(!clean)return;try{const url=new URL(clean);const match=url.pathname.match(/^\/post-([1-9]\d*)(?:-([1-9]\d*))?\/?$/);if(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&['nodeseek.com','www.nodeseek.com'].includes(url.hostname)&&match){onOpenPost(toPost({id:match[1],url:`https://www.nodeseek.com/post-${match[1]}-${match[2]||1}${/^#(?:comment-)?\d+$/.test(url.hash)?url.hash:''}`,title:`帖子 #${match[1]}`}),false,true);dismiss();return;}}catch{}const request=++token.current;setBusy(true);setError('');try{const result=await window.seekdesk.queryForum(kind==='users'?{kind:'search-users',term:clean}:{kind:'search',term:clean,categories:scope});if(!mounted.current||request!==token.current)return;const next=[{term:clean,mode:kind,categories:scope,date:new Date().toISOString()},...history.filter(item=>!(item.term===clean&&item.mode===kind&&JSON.stringify(item.categories)===JSON.stringify(scope)))].slice(0,20);onHistory(next);if(kind==='users')setUsers(result.users||[]);else{onPosts(result,clean,scope);dismiss();}}catch(reason){if(mounted.current&&request===token.current)setError(errorMessage(reason));}finally{if(mounted.current&&request===token.current)setBusy(false);}};
  return <Modal title="搜索 NodeSeek" onClose={dismiss} wide><form onSubmit={event=>{event.preventDefault();void search();}}><div className="search-modal-field"><Search size={19}/><input autoFocus placeholder="搜索帖子、用户名或粘贴帖子链接" aria-label="搜索 NodeSeek" value={term} onChange={event=>{invalidate();setTerm(event.target.value);}}/>{term&&<IconButton label="清除关键词" onClick={()=>{invalidate();setTerm('');}}><X size={17}/></IconButton>}</div><div className="section-tabs"><button type="button" className={mode==='posts'?'selected':''} onClick={()=>{invalidate();setMode('posts');}}>帖子</button><button type="button" className={mode==='users'?'selected':''} onClick={()=>{invalidate();setMode('users');}}>用户</button></div>{mode==='posts'&&<div className="search-scope"><strong>搜索版块</strong><div><button type="button" className={!categories.length?'selected':''} onClick={()=>{invalidate();setCategories([]);}}>全部版块</button>{defaultCategories.map(board=><button type="button" key={board.id} className={categories.includes(board.id)?'selected':''} onClick={()=>{invalidate();setCategories(categories.includes(board.id)?categories.filter(value=>value!==board.id):[...categories,board.id]);}}>{board.title}</button>)}</div></div>}{error&&<ErrorState error={error}/>}<div className="panel-actions"><span className="muted">{mode==='users'?'按用户名查找论坛成员。':'版块筛选只作用于帖子。'}</span><button type="button" className="secondary-button" onClick={dismiss}>取消</button><button className="primary-button" disabled={busy||!term.trim()} type="submit">{busy?<LoaderCircle className="spin" size={17}/>:<Search size={17}/>}搜索</button></div></form>{users?<div className="search-people-results">{users.length?users.map(user=><MemberCard key={user.id} user={user} onClick={()=>{onMember(user.id);dismiss();}}/>):<Empty>没有找到匹配用户</Empty>}</div>:history.length>0&&<div className="search-history"><header><strong>最近搜索</strong><button className="text-button" onClick={()=>onHistory([])}>清空记录</button></header>{history.slice(0,5).map((item,index)=><button key={index} onClick={()=>{setTerm(item.term);setMode(item.mode);setCategories(item.categories);void search(item.term,item.mode,item.categories);}}><Clock size={15}/><span>{item.term}</span><small>{item.mode==='users'?'用户':item.categories.length?`${item.categories.length} 个版块`:'全部版块'}</small></button>)}</div>}</Modal>;
}

export function RankingPanel({period='realtime',showScore=false,refreshSeconds=180,onOpenPost,onBack,onRegisterRefresh}:{period?:RankingPeriod;showScore?:boolean;refreshSeconds?:number;onOpenPost:OpenPost;onBack:()=>void;onRegisterRefresh?:(fn:(()=>void)|null)=>void}) {
  const [selected,setSelected]=useState(period),[result,setResult]=useState<RankingResult|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
  const request=useRef(0);
  const reload=useCallback(async(force=false)=>{const revision=++request.current;setLoading(true);setError('');try{const value=await window.seekdesk.getHotRanking(selected,force);if(revision===request.current){setResult(value);setError(value.error||'');}}catch(error){if(revision===request.current)setError(errorMessage(error));}finally{if(revision===request.current)setLoading(false);}},[selected]);
  useEffect(()=>{void reload();const timer=setInterval(()=>void reload(),Math.max(60,Math.min(1800,refreshSeconds))*1000);return()=>{request.current++;clearInterval(timer);};},[reload,refreshSeconds]);
  useEffect(()=>{onRegisterRefresh?.(()=>void reload(true));return()=>onRegisterRefresh?.(null);},[onRegisterRefresh,reload]);
  return <section className="full-page ranking-page"><PageHeading title="NodeSeek 热榜" onBack={onBack}><IconButton label="刷新热榜" onClick={()=>void reload(true)}><RefreshCw size={18}/></IconButton></PageHeading><div className="section-tabs">{([['realtime','实时'],['daily','日榜'],['weekly','周榜']] as const).map(([id,label])=><button key={id} className={selected===id?'selected':''} onClick={()=>setSelected(id)}>{label}</button>)}</div><div className="page-scroll">{loading&&!result?<Loading/>:error&&!result?<ErrorState error={error} onRetry={()=>void reload()}/>:<>{error&&<ErrorState error={error} onRetry={()=>void reload()}/>}<div className="ranking-full">{result?.items.map(item=><RankingRow key={item.id} item={item} showScore={showScore} onClick={()=>onOpenPost(toPost(item))}/>)}{!result?.items.length&&<Empty>当前没有热榜内容</Empty>}</div><footer className="ranking-footer"><time dateTime={result?.fetchedAt}>更新 {result?.fetchedAt?new Date(result.fetchedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—'}</time><span className="ranking-count">共 {result?.items.length||0} 条</span></footer></>}</div></section>;
}
export {RankingRow} from './components/RankingRow';

export function RulingsDialog({member,onClose}:{member:{id:number;name:string};onClose:()=>void}) {
  const [result,setResult]=useState<Awaited<ReturnType<Window['seekdesk']['queryRulings']>>|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[retry,setRetry]=useState(0);
  useEffect(()=>{let current=true;setLoading(true);setError('');void window.seekdesk.queryRulings(member.id,member.name).then(value=>{if(current)setResult(value);}).catch(reason=>{if(current)setError(errorMessage(reason));}).finally(()=>{if(current)setLoading(false);});return()=>{current=false;};},[member.id,member.name,retry]);
  return <Modal title={`${member.name} 的管理记录`} onClose={onClose} wide>{loading?<Loading label="正在查询公开管理记录…"/>:error?<ErrorState error={error} onRetry={()=>setRetry(value=>value+1)}/>:<><div className="rulings-list">{result?.records.length?result.records.map(record=><article key={record.id}><strong>{record.action}</strong><p>{record.reason}</p><small>{record.date}{record.operator&&` · ${record.operator}`}</small>{record.url&&<button className="text-button" onClick={()=>void window.seekdesk.openExternal(record.url!)}>查看原记录</button>}</article>):<Empty>未查询到公开管理记录</Empty>}</div><p className="muted">{result?.source} · {result?.fetchedAt?dateLabel(result.fetchedAt,true):''}</p></>}</Modal>;
}

const extensionCards=[{id:'hot',title:'NodeSeek 热榜',icon:'🔥',text:'实时、日榜、周榜与侧栏榜单，可配置刷新和显示。'},{id:'attendance',title:'每日签到',icon:'📅',text:'固定或随机鸡腿，登录后自动签到。'},{id:'office',title:'摸鱼老板键',icon:'💼',text:'一键切换到办公页面，自定义标题与快捷键。'},{id:'value',title:'剩余价值计算器',icon:'🧮',text:'使用 sy.3xme.com 计算剩余价值。'},{id:'block',title:'屏蔽用户',icon:'🙈',text:'按用户名或 UID 屏蔽帖子和回复。'},{id:'authorOnly',title:'只看楼主',icon:'👤',text:'阅读时只显示楼主的内容，保留完整楼层。'},{id:'keywords',title:'关键词监控',icon:'🔔',text:'定时检查新帖并记录关键词命中。'},{id:'rulings',title:'管理记录查询',icon:'⚖️',text:'查询用户的公开管理记录。'}] as const;
export function ExtensionsPanel({account,state,onChange,onBack,onNotify,onOpenRanking,onOpenPost,onMember,onAttendanceSuccess,initialExtension}:{initialExtension?:ExtensionsState['installed'][number];titleHint?:string;account:AccountState;state:ExtensionsState;onChange:(state:ExtensionsState)=>Promise<void>;onBack:()=>void;onNotify:Notify;onOpenRanking:()=>void;onOpenPost:OpenPost;onMember:(id:number)=>void;onAttendanceSuccess?:()=>void}) {
  const [tab,setTab]=useState<'installed'|'all'>('installed'),[selected,setSelected]=useState<ExtensionsState['installed'][number]|null>(initialExtension||null),[saving,setSaving]=useState(false),[blockName,setBlockName]=useState(''),[uid,setUid]=useState(''),[rulings,setRulings]=useState<Awaited<ReturnType<Window['seekdesk']['queryRulings']>>|null>(null),[querying,setQuerying]=useState(false),[local,setLocal]=useState(state);
  const original=useRef(state),editSession=useRef(0),saveRequest=useRef(0);
  const selectExtension=(value:ExtensionsState['installed'][number]|null)=>{editSession.current++;original.current=state;setLocal(state);setSelected(value);setSaving(false);};
  useEffect(()=>{if(!selected){original.current=state;setLocal(state);}},[state,selected]);
  useEffect(()=>{if(initialExtension)selectExtension(initialExtension);},[initialExtension]);
  const save=async(value?:ExtensionsState)=>{const submitted=local,next=value||mergeExtensionEdits(state,original.current,submitted);if(selected==='hot'&&(!Number.isInteger(next.hotSidebarCount)||next.hotSidebarCount<5||next.hotSidebarCount>30)){onNotify('侧栏显示条数应为 5–30 之间的整数。','error');return false;}const session=editSession.current,request=++saveRequest.current;setSaving(true);try{await onChange(next);if(session!==editSession.current||request!==saveRequest.current)return false;if(!value){original.current=next;setLocal(current=>mergeExtensionEdits(next,submitted,current));}return true;}catch(error){if(session===editSession.current&&request===saveRequest.current)onNotify(errorMessage(error),'error');return false;}finally{if(session===editSession.current&&request===saveRequest.current)setSaving(false);}};
  const toggleInstall=(id:ExtensionsState['installed'][number])=>{const installed=state.installed.includes(id),session=editSession.current,next={...state,installed:installed?state.installed.filter(value=>value!==id):[...state.installed,id],enabled:installed?state.enabled.filter(value=>value!==id):[...state.enabled,id],...(installed&&id==='attendance'?{autoAttendance:false}:{}),...(installed&&id==='keywords'?{watchSystemNotifications:false}:{})};void save(next).then(saved=>{if(saved&&session===editSession.current){original.current=next;setLocal(next);}});};
  const installedCards=extensionCards.filter(card=>state.installed.includes(card.id)),availableCards=extensionCards.filter(card=>!state.installed.includes(card.id)),selectedCard=extensionCards.find(card=>card.id===selected);
  const openExtension=(id:ExtensionsState['installed'][number])=>{selectExtension(id);if(id==='keywords'&&state.unread)void save({...state,unread:0});};
  const external=(url:string)=>void window.seekdesk.openExternal(url).catch(error=>onNotify(errorMessage(error),'error'));
  const extensionIcon=(id:ExtensionsState['installed'][number])=>({hot:<Flame size={17}/>,attendance:<CalendarCheck size={17}/>,office:<Table2 size={17}/>,value:<Calculator size={17}/>,block:<UserRoundMinus size={17}/>,authorOnly:<Contact size={17}/>,keywords:<Radio size={17}/>,rulings:<ShieldHalf size={17}/>}[id]);
  const card=(item:(typeof extensionCards)[number])=>{
    const installed=state.installed.includes(item.id),active=installed&&state.enabled.includes(item.id),status=installed?(active?'已启用':'已停用'):'未安装';
    return <button type="button" className="extension-card" data-installed={installed} key={item.id} aria-label={item.title} aria-description={installed?'已安装，'+status:status} onClick={()=>openExtension(item.id)}><div className="extension-card-top"><div className="extension-icon">{extensionIcon(item.id)}</div><span className={'extension-status-pill'+(active?' active':'')}>{active?<CheckCircle2 size={12}/>:installed?<PauseCircle size={12}/>:<ArrowDownCircle size={12}/>} {status}</span></div><h2>{item.title}</h2><p>{item.id==='hot'?'原作者 · @小号':item.id==='rulings'?'原项目 @slugger · 时区修正 @sss1231':item.text}</p></button>;
  };
  const section=(title:string,items:ReadonlyArray<(typeof extensionCards)[number]>)=><section className="extension-catalog-section" aria-label={title}><h2>{title}</h2><div className="extension-grid">{items.map(card)}</div></section>;
  return <section className="full-page extensions-page">
    <header className="page-heading extension-page-heading">{selected&&<button className="secondary-button" onClick={()=>selectExtension(null)}><ChevronLeft size={17}/>返回扩展中心</button>}<h1>{selectedCard?.title||'扩展中心'}</h1><div className="page-heading-actions"><button className="secondary-button" onClick={onBack}><ChevronLeft size={17}/>返回论坛</button></div></header>
    {!selected?<><div className="section-tabs extension-catalog-tabs"><button className={tab==='installed'?'selected':''} onClick={()=>setTab('installed')}>已安装 <small>{state.installed.length}</small></button><button className={tab==='all'?'selected':''} onClick={()=>setTab('all')}>全部扩展 <small>{extensionCards.length}</small></button></div><div className="page-scroll extension-catalog">{tab==='all'&&availableCards.length>0&&section('未安装',availableCards)}{installedCards.length>0&&section('已安装',installedCards)}{tab==='installed'&&!installedCards.length&&<Empty><p>还没有已安装的扩展</p><button className="secondary-button" onClick={()=>setTab('all')}>浏览全部扩展</button></Empty>}</div></>:<div className="page-scroll extension-detail"><article className="extension-detail-card" data-testid="extension-detail" aria-label={selectedCard?.title}><header><div className="extension-icon">{extensionIcon(selected)}</div><div className="extension-detail-intro"><h2>{selectedCard?.title}</h2><p>{selectedCard?.text}</p></div>{state.installed.includes(selected)?<button role="switch" aria-label={'启用'+selectedCard?.title} aria-checked={state.enabled.includes(selected)} className={'toggle'+(state.enabled.includes(selected)?' checked':'')} disabled={saving} onClick={()=>void save({...state,enabled:state.enabled.includes(selected)?state.enabled.filter(value=>value!==selected):[...state.enabled,selected]})}><span/></button>:<button className="primary-button" disabled={saving} onClick={()=>toggleInstall(selected)}><Download size={16}/>安装扩展</button>}</header>
      {selected==='hot'&&<div className="extension-attribution"><button className="text-button" onClick={()=>void window.seekdesk.openOfficial('https://www.nodeseek.com/space/10539').catch(error=>onNotify(errorMessage(error),'error'))}>原作者 @小号<ExternalLink size={14}/></button><button className="text-button" onClick={()=>external('https://greasyfork.org/scripts/560065')}>原热榜项目<ExternalLink size={14}/></button></div>}
      {selected==='rulings'&&<div className="extension-attribution"><button className="text-button" onClick={()=>external('https://greasyfork.org/scripts/567915')}>原脚本 · @slugger（sluggerbox）<ExternalLink size={14}/></button><button className="text-button" onClick={()=>external('https://github.com/theslugger/ns-seek')}>NS Seek 后端 · @slugger<ExternalLink size={14}/></button><button className="text-button" onClick={()=>void window.seekdesk.openOfficial('https://www.nodeseek.com/post-870735-1').catch(error=>onNotify(errorMessage(error),'error'))}>北京时间修正 · @sss1231<ExternalLink size={14}/></button></div>}
      {state.installed.includes(selected)&&<><hr/><div className="extension-controls">{selected==='hot'?<div className="hot-ranking-settings">
  <label className="field-label">默认榜单<select aria-label="热榜默认榜单" value={local.hotDefaultPeriod||'realtime'} onChange={event=>setLocal({...local,hotDefaultPeriod:event.target.value as RankingPeriod})}><option value="realtime">实时榜</option><option value="daily">日榜</option><option value="weekly">周榜</option></select></label>
  <label className="field-label">侧栏显示条数<input type="number" min={5} max={30} step={1} aria-label="热榜侧栏显示条数" value={local.hotSidebarCount??10} onChange={event=>setLocal({...local,hotSidebarCount:Number(event.target.value)})}/></label>
  <label className="field-label">自动刷新间隔<select aria-label="热榜自动刷新间隔" value={local.hotRefreshSeconds??180} onChange={event=>setLocal({...local,hotRefreshSeconds:Number(event.target.value)})}>{[[60,'1 分钟'],[120,'2 分钟'],[180,'3 分钟'],[300,'5 分钟'],[600,'10 分钟'],[900,'15 分钟'],[1800,'30 分钟']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
  <SettingCheck label="显示热度分值" checked={local.hotShowScore===true} onChange={value=>setLocal({...local,hotShowScore:value})}/>
  <button className="secondary-button" disabled={!state.enabled.includes('hot')} onClick={()=>{selectExtension(null);onOpenRanking();}}>打开完整热榜<ArrowRight size={16}/></button>
</div>:selected==='attendance'?<><div className="setting-row"><strong>签到模式</strong><select value={local.attendanceMode} onChange={event=>setLocal({...local,attendanceMode:event.target.value as 'fixed'|'random'})}><option value="fixed">固定鸡腿</option><option value="random">随机鸡腿</option></select></div><SettingCheck label="登录后自动签到" disabled={!state.enabled.includes('attendance')} checked={local.autoAttendance} onChange={value=>setLocal({...local,autoAttendance:value})}/>{state.attendance&&<p>{state.attendance.message||state.attendance.kind}{state.attendance.gain!==undefined&&` · +${state.attendance.gain} 鸡腿`}</p>}<button className="secondary-button" disabled={!account.id} onClick={()=>void window.seekdesk.writeForum({kind:'attendance',mode:local.attendanceMode},account.id!).then(result=>{const ok=result.attendance?.kind==='completed'||result.attendance?.kind==='alreadyCompleted';onNotify(result.message,ok?'success':'error');if(ok)onAttendanceSuccess?.();}).catch(error=>onNotify(errorMessage(error),'error'))}>立即签到</button></>:selected==='office'?<><label className="field-label">办公页标题<input value={local.officeTitle} onChange={event=>setLocal({...local,officeTitle:event.target.value})}/></label><label className="field-label">返回按钮文字<input value={local.officeButton} onChange={event=>setLocal({...local,officeButton:event.target.value})}/></label><label className="field-label">Ctrl + Shift + 快捷键<input maxLength={1} value={local.officeKey} onChange={event=>setLocal({...local,officeKey:event.target.value})} placeholder="字母或数字，例如 9（Ctrl + Shift + 9）"/></label><button className="secondary-button" disabled={!state.enabled.includes('office')} onClick={()=>void window.seekdesk.toggleBossKey().catch(error=>onNotify(errorMessage(error),'error'))}>立即切换</button></>:selected==='authorOnly'?<SettingCheck label="阅读时只看楼主" checked={local.authorOnly} onChange={value=>setLocal({...local,authorOnly:value})}/>:selected==='block'?<><form className="inline-field" onSubmit={event=>{event.preventDefault();const name=blockName.trim();if(!name)return;setLocal({...local,blocked:[...local.blocked,{name,memberId:/^\d+$/.test(name)?Number(name):undefined}]});setBlockName('');}}><input value={blockName} placeholder="用户名或 UID" aria-label="屏蔽用户名或UID" onChange={event=>setBlockName(event.target.value)}/><button type="submit" className="primary-button" disabled={!blockName.trim()}>添加</button></form><div className="blocked-user-list">{local.blocked.map((user,index)=><div key={index}><Avatar name={user.name} id={user.memberId}/><span>{user.name}</span>{user.memberId&&<button className="text-button" onClick={()=>onMember(user.memberId!)}>资料</button>}<button className="text-button" onClick={()=>setLocal({...local,blocked:local.blocked.filter((_,i)=>i!==index)})}>解除屏蔽</button></div>)}</div></>:selected==='keywords'?<><label className="field-label">监控关键词<textarea value={local.watchWords} onChange={event=>setLocal({...local,watchWords:event.target.value})} placeholder="香港+CN2,美国+9929"/></label><p className="muted">同组词使用 + 同时匹配，不同组使用逗号分隔；仅监控启用后读取的新帖。</p><label className="field-label">备注<input value={local.watchNote} onChange={event=>setLocal({...local,watchNote:event.target.value})}/></label><SettingCheck label="系统通知" disabled={!state.enabled.includes('keywords')} checked={local.watchSystemNotifications} onChange={value=>setLocal({...local,watchSystemNotifications:value})}/><p className="muted">最后检查 {state.lastCheck?dateLabel(state.lastCheck,true):'—'}{state.watchError&&` · ${state.watchError}`}</p><div className="keyword-hits">{state.hits.map(hit=><button className="activity-row" key={`${hit.post.id}-${hit.date}`} onClick={()=>{onOpenPost(hit.post);selectExtension(null);}}><Bell size={17}/><span><strong>{hit.post.title}</strong><small>{hit.words.join(' · ')} · {dateLabel(hit.date)}</small></span></button>)}</div></>:selected==='rulings'?<><form className="inline-field" onSubmit={event=>{event.preventDefault();const trimmed=uid.trim();if(querying||!trimmed||!state.enabled.includes('rulings'))return;const numeric=/^[1-9]\d*$/.test(trimmed)&&Number.isSafeInteger(Number(trimmed));setQuerying(true);void window.seekdesk.queryRulings(numeric?Number(trimmed):0,numeric?undefined:trimmed).then(setRulings).catch(error=>onNotify(errorMessage(error),'error')).finally(()=>setQuerying(false));}}><input value={uid} onChange={event=>setUid(event.target.value)} placeholder="输入用户名或 UID" aria-label="查询管理记录UID"/><button type="submit" className="primary-button" disabled={querying||!uid.trim()||!state.enabled.includes('rulings')}>查询</button></form>{querying?<Loading/>:rulings&&<div className="rulings-list">{rulings.records.length?rulings.records.map(record=><article key={record.id}><strong>{record.action}</strong><p>{record.reason}</p><small>{record.date}{record.operator&&` · ${record.operator}`}</small>{record.url&&<button className="text-button" onClick={()=>void window.seekdesk.openExternal(record.url!)}>查看原记录</button>}</article>):<Empty>未查询到公开管理记录</Empty>}</div>}</>:selected==='value'?<><p>使用你的剩余价值计算器。</p><a className="calculator-site-link" aria-disabled={!state.enabled.includes('value')} href="https://sy.3xme.com" onClick={event=>{event.preventDefault();if(!state.enabled.includes('value'))return;void window.seekdesk.openCalculator().catch(error=>onNotify(errorMessage(error),'error'));}}>sy.3xme.com<ExternalLink size={15}/></a><button className="primary-button" disabled={!state.enabled.includes('value')} onClick={()=>void window.seekdesk.openCalculator().catch(error=>onNotify(errorMessage(error),'error'))}>打开计算器<ArrowRight size={16}/></button></>:null}</div>{!['value','rulings'].includes(selected)&&<div className="panel-actions">{JSON.stringify(local)!==JSON.stringify(original.current)&&<span className="muted">有未保存的更改</span>}<button className="primary-button" disabled={saving} onClick={()=>void save().then(saved=>{if(saved)onNotify('扩展配置已保存','success');})}><Save size={17}/>保存设置</button></div>}<hr/><button className="text-button extension-remove" disabled={saving} onClick={()=>toggleInstall(selected)}><Trash2 size={15}/>移除扩展</button></>}
    </article></div>}
  </section>;
}
function SettingCheck({label,checked,onChange,disabled=false}:{label:string;checked:boolean;onChange:(value:boolean)=>void;disabled?:boolean}) {return <div className="setting-row"><strong>{label}</strong><button className={`toggle${checked?' checked':''}`} role="switch" aria-label={label} aria-checked={checked} disabled={disabled} onClick={()=>onChange(!checked)}><span/></button></div>;}

export function FriendsPanel({onBack}:{onBack:()=>void}) {
  return <section className="full-page"><PageHeading title="友情链接" onBack={onBack}/><div className="page-scroll friend-grid">
    <article className="friend-card"><img src="./assets/partner-impart.png" alt="Impart Logo"/><strong>Impart</strong><p>全球自建家宽测速，VPS与IDC、银行卡、电话卡交流与优惠。</p><div className="session-actions"><a className="text-button" href="https://t.me/Impart_Cloud" onClick={event=>{event.preventDefault();void window.seekdesk.openExternal('https://t.me/Impart_Cloud');}}>Telegram 群组<ExternalLink size={15}/></a></div></article>
    <article className="friend-card source-code-card"><span className="friend-source-icon"><Code2 size={28}/></span><strong>SeekDesk 原代码</strong><p>查看上游 SeekDesk 的源码、完整功能说明与项目文档。</p><div className="session-actions"><a className="text-button" href="https://github.com/cshaizhihao/SeekDesk/tree/main?tab=readme-ov-file" onClick={event=>{event.preventDefault();void window.seekdesk.openExternal('https://github.com/cshaizhihao/SeekDesk/tree/main?tab=readme-ov-file');}}>GitHub 原代码<ExternalLink size={15}/></a></div></article>
  </div></section>;
}
