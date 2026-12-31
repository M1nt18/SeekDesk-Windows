import {anonymousImageFetch} from './image-network';
import {atomicWriteFile} from './atomic-write';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {deflateSync} from 'node:zlib';
import { app, autoUpdater, BrowserWindow, WebContentsView, ipcMain, session, shell, clipboard, Notification, globalShortcut, nativeImage, nativeTheme, dialog, screen, Tray, Menu, safeStorage, powerMonitor, type Session, type IpcMainInvokeEvent, type WebContents, type MenuItemConstructorOptions } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import type { AccountState, ListingRequest, ListingResult, Post, ThreadResult, OfficialViewBounds, OfficialViewState, ForumActionRequest, ForumActionResult } from '../shared/types';
import { FORUM_ORIGIN, RSS_URL, isOfficialUrl, normalizePostUrl, listingUrl, parseRss, sanitizeContent, extractListingScript, extractThreadScript, extractIdentityScript, captureTerminalsScript } from './forum';
import {MemberProfilesService,createUserProfileScript,type ProfileFetchResult} from './member-profiles';
import {createActionScript,validateActionRequest} from './interactions';
import { Store, validateWorkspace, validateBlockedUsers } from './store';
import {restoredWorkspace} from '../shared/restored-workspace';
import {canAccessLocalDraft} from '../shared/draft-owner';
import {UserscriptHost} from './userscripts';
import {DesktopWindowController} from './desktop-window';
import {UpdaterService} from './updater';
import {ReadingLibraryStore} from './reading-library';
import {prepareCaptureMode,captureModeImage,type CaptureMode} from './capture-mode';
import {ParityStore,validateHistory,validateDraft} from './parity-store';
import {MediaService} from './media';
import {ExtensionsService} from './extensions';
import {createQueryScript,createWriteScript,requestPage,validateQueryRequest,validateWriteRequest} from './parity-forum';
import type {ForumQueryRequest,ForumQueryResult,ForumWriteRequest,ForumWriteResult,ExtensionsState,RankingPeriod} from '../shared/parity';

// Remote website contents never receive a preload, Node.js, or application IPC.
let captureMode:CaptureMode|undefined;
try{captureMode=prepareCaptureMode(process.argv,{workingDirectory:process.cwd(),temporaryDirectory:app.getPath('temp')});}
catch{console.error('截图参数无效，请指定新的 PNG 输出文件');app.exit(1);}
const testing = process.env.SEEKDESK_TEST === '1'||Boolean(captureMode);
if(captureMode)app.setPath('userData',captureMode.userDataDirectory);
else if (testing && process.env.SEEKDESK_USER_DATA) app.setPath('userData', process.env.SEEKDESK_USER_DATA);
const devURL = captureMode?undefined:process.env.SEEKDESK_DEV_URL;
if (devURL && devURL !== 'http://127.0.0.1:5173') throw new Error('开发地址无效');
const rendererFile = path.join(__dirname, '../../dist/index.html');
const rendererURL = devURL ? new URL(devURL).href : pathToFileURL(rendererFile).href;
let mainWindow: BrowserWindow | null = null;
let updatePrepareSequence=0;
let updatePreparation:{id:number;contents:WebContents;finish:(success:boolean)=>void}|undefined;
let officialView: WebContentsView | null = null;
let calculatorView: WebContentsView | null = null;
let calculatorSession: Session;
const CALCULATOR_URL='https://sy.3xme.com/';
let officialState: OfficialViewState = {visible:false,url:'',loading:false,purpose:'login'};
let officialPoll: ReturnType<typeof setInterval> | undefined;
let officialIdleTimer: ReturnType<typeof setTimeout> | undefined;
let calculatorIdleTimer: ReturnType<typeof setTimeout> | undefined;
let readerIdleTimer: ReturnType<typeof setTimeout> | undefined;
let officialInspectionPending = false;
let readerWindow: BrowserWindow | null = null;
let profileWindow: BrowserWindow | null = null;
let listQueueToken = 0;
let unreadBadgeCount = 0;
let lastMainCrashAt = 0;
const overlayIconCache = new Map<string, Electron.NativeImage>();
type JumpAction = 'compose' | 'notifications' | 'settings';
function parseJumpArg(argv: string[]): JumpAction | undefined {
  const arg = argv.find(item => item.startsWith('--jump='));
  const value = arg?.slice('--jump='.length);
  return value === 'compose' || value === 'notifications' || value === 'settings' ? value : undefined;
}
let pendingJumpAction: JumpAction | undefined = parseJumpArg(process.argv);
// Pro queues metadata reads with a 300 ms gap; keep the same pacing while
// retaining cache/deduplication and account-bound cancellation for every author.
const memberProfiles = new MemberProfilesService(fetchUserProfile,{maxConcurrency:1,requestDelayMs:300,retryDelayMs:300});
let forumSession: Session;
let publicSession: Session;
let store: Store;
let userscriptHost: UserscriptHost;
let desktopWindow:DesktopWindowController;
let updater:UpdaterService;
let readingLibrary:ReadingLibraryStore;
let buildNumber='源码调试';
let features:ParityStore;
let media:MediaService;
let extensions:ExtensionsService;
let bossVisible=false;
let bossShortcut:string|undefined;
const readerSetup=new WeakMap<BrowserWindow,Promise<void>>();
let account: AccountState = {status:'unknown'};
let confirmedIdentity: string | undefined;
let generation = 0;
let identityEpoch=0;
let clearingSession=false;
const remoteNavigation=new WeakMap<WebContents,{revision:number;identityEpoch:number}>();
let verificationUntil = 0;
let websiteQueue: Promise<unknown> = Promise.resolve();
let profileOriginWindow: BrowserWindow | null = null;
let profileOriginGeneration = -1;
let profileActiveReaders = 0;
let profileWriterActive = false;
const profileWaiters: { exclusive: boolean; grant: () => void }[] = [];

function pumpProfileWaiters() {
  while (profileWaiters.length) {
    const next = profileWaiters[0];
    if (next.exclusive) {
      if (profileWriterActive || profileActiveReaders > 0) return;
      profileWaiters.shift()!.grant();
      return;
    }
    if (profileWriterActive) return;
    profileWaiters.shift()!.grant();
  }
}
function acquireProfileLock(exclusive: boolean): Promise<{ release: () => void; downgrade: () => void }> {
  return new Promise(resolve => {
    const grant = () => {
      let mode: 'exclusive' | 'shared' | 'released' = exclusive ? 'exclusive' : 'shared';
      if (exclusive) profileWriterActive = true;
      else profileActiveReaders++;
      resolve({
        downgrade: () => {
          if (mode !== 'exclusive') return;
          mode = 'shared';
          profileWriterActive = false;
          profileActiveReaders++;
          pumpProfileWaiters();
        },
        release: () => {
          if (mode === 'released') return;
          const prev = mode;
          mode = 'released';
          if (prev === 'exclusive') profileWriterActive = false;
          else profileActiveReaders--;
          pumpProfileWaiters();
        },
      });
    };
    const hasPendingExclusive = profileWaiters.some(w => w.exclusive);
    if (!exclusive && !profileWriterActive && !hasPendingExclusive) grant();
    else if (exclusive && !profileWriterActive && profileActiveReaders === 0) grant();
    else profileWaiters.push({ exclusive, grant });
  });
}
let rssCache: {posts: Post[]; time:number} | null = null;
const publicLibraryPosts=new Map<string,Post>();
let rssPending: Promise<Post[]> | null = null;
let actionPending = false;
const imageRequests=new Map<string,AbortController>();
const avatarCache = new Map<number,{data:string;time:number}>();
const avatarPending = new Map<number,Promise<string|null>>();
const avatarFailed = new Map<number,number>();

function assertLocal(event: IpcMainInvokeEvent | Electron.IpcMainEvent) {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame || event.senderFrame.url.split('#')[0] !== rendererURL) throw new Error('无效的应用调用');
}
function setAccount(value: AccountState) {
  const merged: AccountState =
    value.status === 'unknown' || value.status === 'verification'
      ? {...account, status: value.status}
      : value.status === 'signed-in' && account.status === 'signed-in' && value.id === account.id && value.coin === undefined && account.coin !== undefined
        ? {...value, coin: account.coin}
        : value;
  const changed=account.status!==merged.status||account.id!==merged.id;
  const fieldChanged=changed||account.name!==merged.name||account.avatar!==merged.avatar||account.level!==merged.level||account.coin!==merged.coin;
  const identity = merged.status === 'signed-in' ? `user:${merged.id}` : merged.status === 'signed-out' ? 'signed-out' : undefined;
  if (identity !== undefined) {
    if (confirmedIdentity !== identity && (confirmedIdentity !== undefined || merged.status === 'signed-in')) {
      generation++;
      resetProfileScope();
      verificationUntil = 0;
      clearTimeout(readerIdleTimer);
      readerIdleTimer = undefined;
      const previousReader = readerWindow;
      readerWindow = null;
      previousReader?.destroy();
    }
    confirmedIdentity = identity;
  }
  account = merged;
  if(changed)extensions?.accountChanged();
  if (fieldChanged && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('forum:account-change', account);
}
function safeHttp(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('链接无效');
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('仅允许 HTTP / HTTPS 网页链接');
  return url.href;
}
function remoteOptions(official=false) {
  return {session:forumSession, nodeIntegration:false, contextIsolation:true, sandbox:true, webSecurity:true, spellcheck:false,...(official?{preload:path.join(__dirname,'userscript-preload.js')}:{})};
}
function openNativePost(url:string){
  if(!officialState.visible||officialState.purpose!=='browse')return false;
  try{const normalized=normalizePostUrl(url),id=new URL(normalized).pathname.match(/^\/post-(\d+)-/)![1];closeOfficial();mainWindow?.webContents.send('app:open-post',{id,url:normalized,title:'帖子 #'+id,author:'',category:'',published:'',summary:''} satisfies Post);return true;}catch{return false;}
}
function secureRemote(contents: WebContents, isOfficialView = false, background = false) {
  contents.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{
    if(mainFrame&&!inPlace)remoteNavigation.set(contents,{revision:(remoteNavigation.get(contents)?.revision||0)+1,identityEpoch});
  });
  if (isOfficialView) attachEmbeddedControls(contents);
  contents.setWindowOpenHandler(({url}) => {
    if(background)return {action:'deny'};
    if (isOfficialUrl(url)) {
      if(isOfficialView&&openNativePost(url))return {action:'deny'};
      // Login redirects and site popups stay in the original view, preserving
      // its login purpose so successful authentication can return to React.
      if (isOfficialView) void contents.loadURL(url).catch(() => {});
      else void openOfficial(url).catch(() => {});
    }
    else { try { void shell.openExternal(safeHttp(url)); } catch { /* Reject executable / custom scheme links. */ } }
    return {action:'deny'};
  });
  contents.on('will-navigate', (event, url) => {
    if(isOfficialView&&isOfficialUrl(url)&&openNativePost(url)){event.preventDefault();return;}
    if (!isOfficialUrl(url)) {
      event.preventDefault();
      if(!background)try { void shell.openExternal(safeHttp(url)); } catch { /* Disallow non-web schemes. */ }
    }
  });
  contents.on('will-redirect', (event,url,isInPlace,isMainFrame) => {
    if (isMainFrame && !isOfficialUrl(url)) event.preventDefault();
  });
}
async function inspectAccount(contents: WebContents, authoritative=false,reader=false) {
  const version = generation,navigation=remoteNavigation.get(contents),epoch=identityEpoch;
  if (clearingSession||contents.isDestroyed() || !isOfficialUrl(contents.getURL())||navigation?.identityEpoch!==epoch||!reader&&contents.isLoadingMainFrame()) return account;
  try {
    const result = reader?await evaluateReader<AccountState>(contents,extractIdentityScript):await contents.executeJavaScript(extractIdentityScript) as AccountState;
    if (!contents.isDestroyed()&&epoch===identityEpoch&&navigation===remoteNavigation.get(contents)&&version === generation && result && ['unknown','signed-in','signed-out','verification'].includes(result.status)) {
      if (authoritative || !officialState.visible || officialState.purpose==='calculator') {setAccount(result);return account;}
      return result;
    }
  } catch { /* Navigation may still be in progress. */ }
  return account;
}
function updateOfficial(patch: Partial<OfficialViewState>) {
  officialState = {...officialState,...patch};
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('forum:view-change',officialState);
}
function scheduleOfficialIdleCleanup(delayMs = 180_000) {
  clearTimeout(officialIdleTimer);
  if (!officialView || officialState.visible) return;
  officialIdleTimer = setTimeout(() => {
    officialIdleTimer = undefined;
    if (!officialState.visible && officialView) destroyOfficial();
  }, delayMs);
}
function scheduleCalculatorIdleCleanup(delayMs = 180_000) {
  clearTimeout(calculatorIdleTimer);
  if (!calculatorView || (officialState.visible && officialState.purpose === 'calculator')) return;
  calculatorIdleTimer = setTimeout(() => {
    calculatorIdleTimer = undefined;
    if (!(officialState.visible && officialState.purpose === 'calculator') && calculatorView) destroyCalculator();
  }, delayMs);
}
function scheduleReaderIdleCleanup() {
  clearTimeout(readerIdleTimer);
  if (!readerWindow || readerWindow.isDestroyed()) return;
  readerIdleTimer = setTimeout(() => {
    readerIdleTimer = undefined;
    if (readerWindow && !readerWindow.isDestroyed() && !actionPending) {
      const stale = readerWindow;
      readerWindow = null;
      stale.destroy();
    }
  }, 300_000);
}
function closeOfficial(quickDisposeLogin = false) {
  clearInterval(officialPoll);
  officialPoll = undefined;
  officialView?.setVisible(false);
  calculatorView?.setVisible(false);
  updateOfficial({visible:false});
  if (officialView) scheduleOfficialIdleCleanup(quickDisposeLogin ? 5000 : 180_000);
  if (calculatorView) scheduleCalculatorIdleCleanup(180_000);
  mainWindow?.webContents.focus();
}
function destroyOfficial() {
  clearTimeout(officialIdleTimer);
  officialIdleTimer = undefined;
  if (officialState.visible && officialState.purpose !== 'calculator') closeOfficial();
  if (officialView) {
    mainWindow?.contentView.removeChildView(officialView);
    if (!officialView.webContents.isDestroyed()) officialView.webContents.close({waitForBeforeUnload:false});
    officialView=null;
  }
}
function destroyCalculator(){
  clearTimeout(calculatorIdleTimer);
  calculatorIdleTimer = undefined;
  if(!calculatorView)return;
  mainWindow?.contentView.removeChildView(calculatorView);
  if (!calculatorView.webContents.isDestroyed()) calculatorView.webContents.close({waitForBeforeUnload:false});
  calculatorView=null;
}
function isCalculatorUrl(input:string){try{const url=new URL(input);return url.origin===CALCULATOR_URL.slice(0,-1)&&!url.username&&!url.password;}catch{return false;}}
async function openCalculator(){
  if(!mainWindow||mainWindow.isDestroyed())throw new Error('客户端窗口尚未就绪');
  clearTimeout(calculatorIdleTimer);
  calculatorIdleTimer = undefined;
  closeOfficial();
  if(!calculatorView||calculatorView.webContents.isDestroyed()){
    const view=new WebContentsView({webPreferences:{session:calculatorSession,nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,spellcheck:false}});
    calculatorView=view;view.setVisible(false);mainWindow.contentView.addChildView(view);
    attachEmbeddedControls(view.webContents);
    view.webContents.setWindowOpenHandler(({url})=>{if(isCalculatorUrl(url))void view.webContents.loadURL(url).catch(()=>{});else{try{void shell.openExternal(safeHttp(url));}catch{}}return {action:'deny'};});
    view.webContents.on('will-navigate',(event,url)=>{if(!isCalculatorUrl(url)){event.preventDefault();try{void shell.openExternal(safeHttp(url));}catch{}}});
    view.webContents.on('will-redirect',(event,url,_inPlace,isMainFrame)=>{if(isMainFrame&&!isCalculatorUrl(url))event.preventDefault();});
    const current=()=>view===calculatorView&&officialState.purpose==='calculator';
    const syncZoom=()=>{if(!view.webContents.isDestroyed())view.webContents.setZoomFactor((store?.settings.uiFontSize||16)/16);};
    view.webContents.on('dom-ready',syncZoom);
    view.webContents.on('did-start-loading',()=>{if(current())updateOfficial({loading:true,error:undefined});});
    view.webContents.on('did-stop-loading',()=>{if(current())updateOfficial({loading:false});});
    view.webContents.on('did-navigate',(_event,url)=>{syncZoom();if(current())updateOfficial({url});});
    view.webContents.on('did-fail-load',(_event,code,_description,_url,isMainFrame)=>{if(current()&&isMainFrame&&code!==-3)updateOfficial({loading:false,error:'计算器暂时无法加载，请检查网络后重试'});});
    view.webContents.on('render-process-gone',()=>{if(view===calculatorView){destroyCalculator();if(officialState.visible&&officialState.purpose==='calculator')updateOfficial({loading:false,error:'计算器页面意外中断，请点击重新加载'});}});
  }
  updateOfficial({visible:true,purpose:'calculator',url:calculatorView.webContents.getURL()||CALCULATOR_URL,loading:!calculatorView.webContents.getURL(),error:undefined});
  calculatorView.webContents.setZoomFactor(store.settings.uiFontSize/16);
  if(!isCalculatorUrl(calculatorView.webContents.getURL())){
    try{await calculatorView.webContents.loadURL(CALCULATOR_URL);}catch{if(officialState.purpose==='calculator')updateOfficial({loading:false,error:'计算器暂时无法加载，请检查网络后重试'});}
  }
}
async function inspectOfficial() {
  if(officialState.purpose==='calculator')return account;
  const view=officialView;
  if (!view || view.webContents.isDestroyed() || officialInspectionPending) return account;
  officialInspectionPending=true;
  try {
    const result=await inspectAccount(view.webContents,true);
    if (view===officialView && result.status==='signed-in') {
      verificationUntil=0;
      if (officialState.visible && officialState.purpose==='login') closeOfficial(true);
    }
    return result;
  } finally {officialInspectionPending=false;}
}
function setOfficialBounds(input: OfficialViewBounds) {
  if (!input || !['x','y','width','height'].every(key=>typeof input[key as keyof OfficialViewBounds]==='number' && Number.isFinite(input[key as keyof OfficialViewBounds]))) throw new Error('官方页面区域参数无效');
  const view=officialState.purpose==='calculator'?calculatorView:officialView;
  if (!officialState.visible || !view || !mainWindow) return;
  const container=mainWindow.getContentBounds();
  const zoom=mainWindow.webContents.getZoomFactor();
  const x=Math.max(0,Math.min(container.width,Math.round(input.x*zoom)));
  const y=Math.max(38,Math.min(container.height,Math.round(input.y*zoom)));
  const width=Math.max(0,Math.min(container.width-x,Math.round(input.width*zoom)));
  const height=Math.max(0,Math.min(container.height-y,Math.round(input.height*zoom)));
  view.setBounds({x,y,width,height});
  view.setVisible(width>0 && height>0);
}
async function openOfficial(input?: string) {
  if(clearingSession)throw Error('正在清除会话，请稍后重试');
  const target = input || FORUM_ORIGIN + '/signIn.html';
  if (!isOfficialUrl(target)) throw new Error('请使用 NodeSeek 官方 HTTPS 页面');
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error('客户端窗口尚未就绪');
  clearTimeout(officialIdleTimer);
  officialIdleTimer = undefined;
  calculatorView?.setVisible(false);
  if (!officialView || officialView.webContents.isDestroyed()) {
    officialView = new WebContentsView({webPreferences:remoteOptions(true)});
    const view=officialView;
    view.setVisible(false);
    mainWindow.contentView.addChildView(view);
    secureRemote(view.webContents,true);
    const syncZoom=()=>{if(!view.webContents.isDestroyed())view.webContents.setZoomFactor((store?.settings.uiFontSize||16)/16);};
    view.webContents.on('dom-ready',syncZoom);
    view.webContents.on('did-navigate',syncZoom);
    view.webContents.on('did-start-loading',()=>{userscriptHost?.reset();if(view===officialView&&officialState.purpose!=='calculator')updateOfficial({loading:true,error:undefined});});
    view.webContents.on('did-stop-loading',()=>{if(view===officialView&&officialState.purpose!=='calculator')updateOfficial({loading:false});});
    view.webContents.on('did-fail-load',(_event,code,_description,_url,isMainFrame)=>{if(view===officialView&&officialState.purpose!=='calculator'&&isMainFrame&&code!==-3)updateOfficial({loading:false,error:'官方页面加载失败，请检查网络后重试'});});
    view.webContents.on('render-process-gone',()=>{if(view===officialView){destroyOfficial();if(officialState.visible&&officialState.purpose!=='calculator')updateOfficial({loading:false,error:'官方页面意外中断，请点击重新加载'});}});
    const loaded=()=>{
      if(view!==officialView||officialState.purpose==='calculator') return;
      syncZoom();
      updateOfficial({url:view.webContents.getURL(),loading:false});
      verificationUntil=0;
      void inspectOfficial();
      if(store.settings.nodeSeekPro)void userscriptHost.inject(view.webContents).catch(()=>{});
    };
    view.webContents.on('did-finish-load',loaded);
    view.webContents.on('did-navigate-in-page',loaded);
  }
  const purpose=new URL(target).pathname==='/signIn.html'?'login':'browse';
  clearInterval(officialPoll);
  officialPoll=undefined;
  if (purpose==='login' || account.status!=='signed-in') {
    officialPoll=setInterval(()=>{
      if(officialState.visible && (officialState.purpose==='login' || account.status!=='signed-in') && mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()){
        void inspectOfficial();
      }
    },1000);
  }
  updateOfficial({visible:true,url:target,loading:true,purpose,error:undefined});
  // The renderer supplies the reading area's actual bounds before showing the
  // native view. The site's content can never overlap the application toolbar.
  const view=officialView;
  view.webContents.setZoomFactor(store.settings.uiFontSize/16);
  try {
    if (view.webContents.getURL()!==target||remoteNavigation.get(view.webContents)?.identityEpoch!==identityEpoch) await view.webContents.loadURL(target);
    else {updateOfficial({loading:false});await inspectOfficial();}
  } catch {
    if(view===officialView)updateOfficial({loading:false,error:'官方页面加载失败，请检查网络后重试'});
  }
}
function isOfficialAssetUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && (host === 'nodeseek.com' || host.endsWith('.nodeseek.com'));
  } catch { return false; }
}
function getReader(metadata=false):BrowserWindow {
  const current=metadata?profileWindow:readerWindow;
  if(current&&!current.isDestroyed())return current;
  // Reuse the existing profile context for read-only APIs; slow notifications
  // cannot hold the document queue, and no third hidden renderer is needed.
  const win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{...remoteOptions(),backgroundThrottling:false}});
  if(metadata)profileWindow=win;else readerWindow=win;
  const resetWin=()=>{if(readerWindow===win)readerWindow=null;if(profileWindow===win){profileWindow=null;if(profileOriginWindow===win)profileOriginWindow=null;}if(!win.isDestroyed())win.destroy();};
  secureRemote(win.webContents,false,true);
  win.webContents.on('render-process-gone',resetWin);
  const setup=(async()=>{
    await bounded(win.loadURL('about:blank'),6000,'读取页初始化超时');
    const debuggerApi=win.webContents.debugger;debuggerApi.attach('1.3');
    debuggerApi.on('detach',resetWin);
    await bounded(debuggerApi.sendCommand('Page.enable'),6000,'读取页调试通道初始化超时');
    // Only these hidden targets skip media/third-party noise. The official login
    // view shares the session, so session-wide interception would break its UI/captcha.
    const blockedTypes=metadata?new Set(['Image','Font','Media','Stylesheet','Ping']):new Set(['Image','Font','Media','Ping']);
    debuggerApi.on('message',(_event,method,params)=>{
      if(method!=='Fetch.requestPaused')return;
      if(blockedTypes.has(params.resourceType)||!isOfficialAssetUrl(params.request?.url||'')){
        void debuggerApi.sendCommand('Fetch.failRequest',{requestId:params.requestId,errorReason:'Aborted'}).catch(()=>{});
      }else{
        void debuggerApi.sendCommand('Fetch.continueRequest',{requestId:params.requestId}).catch(()=>{});
      }
    });
    const patterns=(metadata?['Image','Font','Media','Stylesheet','Script','Ping']:['Image','Font','Media','Stylesheet','Script','Ping']).map(resourceType=>({resourceType,requestStage:'Request'}));
    await bounded(debuggerApi.sendCommand('Fetch.enable',{patterns}),6000,'读取页资源策略初始化超时');
    if(!metadata){
      await bounded(debuggerApi.sendCommand('Page.addScriptToEvaluateOnNewDocument',{source:String.raw`(()=>{
        const settled=new WeakSet();
        const record=event=>{if(event.target instanceof HTMLLinkElement)settled.add(event.target);};
        document.addEventListener('load',record,true);document.addEventListener('error',record,true);
        window.__seekDeskStylesReady=()=>Promise.all([...document.querySelectorAll('link[rel~="stylesheet"]')].map(link=>{
          if(link.sheet||settled.has(link)||link.disabled||link.media&&!matchMedia(link.media).matches)return;
          return new Promise(resolve=>{const done=()=>{link.removeEventListener('load',done);link.removeEventListener('error',done);resolve();};link.addEventListener('load',done);link.addEventListener('error',done);});
        }));
      })();`}),6000,'读取页样式策略初始化超时');
      // Keep stylesheet/script caching. Each document navigation below is still
      // revalidated, so asset reuse never substitutes an old reply document.
      await bounded(debuggerApi.sendCommand('Page.addScriptToEvaluateOnNewDocument',{source:captureTerminalsScript}),6000,'终端报告初始化超时');
    }
  })();
  setup.catch(resetWin);
  readerSetup.set(win,setup);
  win.on('closed',()=>{if(readerWindow===win)readerWindow=null;if(profileWindow===win){profileWindow=null;if(profileOriginWindow===win)profileOriginWindow=null;}});
  return win;
}
async function bounded<T>(promise: Promise<T>, ms: number, message='官网读取超时'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise,new Promise<never>((_,reject) => {timer=setTimeout(() => reject(new Error(message)),ms);})]); }
  finally { clearTimeout(timer); }
}
async function loadReaderDocument(win:BrowserWindow,url:string,waitForStyles=true) {
  const contents=win.webContents,start=Date.now();
  let ready!:()=>void,fail!:(error:Error)=>void;
  const documentReady=new Promise<void>((resolve,reject)=>{ready=resolve;fail=reject;});
  const destroyed=()=>fail(new Error('会话已变更，请重新读取'));
  contents.once('dom-ready',ready);contents.once('destroyed',destroyed);
  // DOM-ready includes deferred scripts, but not unrelated images/iframes.
  // Reader documents await official CSS so computed hidden-content rules apply;
  // API-only profile documents skip stylesheets completely.
  void win.loadURL(url,{extraHeaders:'Cache-Control: no-cache\r\nPragma: no-cache\r\n'}).catch(fail);
  try{
    await bounded(documentReady,16000);
    if(waitForStyles)await bounded(evaluateReader(contents,'window.__seekDeskStylesReady()'),Math.max(1,16000-(Date.now()-start)),'官网样式加载超时');
  }finally{contents.removeListener('dom-ready',ready);contents.removeListener('destroyed',destroyed);}
}
async function evaluateReader<T>(contents:WebContents,script:string):Promise<T> {
  // executeJavaScript itself waits for the full load event. CDP evaluates in
  // the same sandboxed, official renderer as soon as its document is ready.
  const evaluation=await contents.debugger.sendCommand('Runtime.evaluate',{expression:script,returnByValue:true,awaitPromise:true});
  if(evaluation.exceptionDetails)throw new Error(evaluation.exceptionDetails.exception?.description||evaluation.exceptionDetails.text||'官网读取失败');
  return evaluation.result.value as T;
}
function resetProfileScope() {
  memberProfiles.resetScope(generation);
  const previous=profileWindow;profileWindow=null;profileOriginWindow=null;profileOriginGeneration=-1;
  previous?.destroy();
}
async function fetchUserProfile(memberId:number,signal:AbortSignal):Promise<ProfileFetchResult> {
  const version=generation,owner=account.status==='signed-in'?account.id:undefined;
  try {
    const result=await onWebsite<ProfileFetchResult>(FORUM_ORIGIN+'/',createUserProfileScript(memberId,owner),{metadata:true,reuse:true,timeout:12500,signal});
    if(signal.aborted||version!==generation)return {ok:false,reason:'session-changed'};
    if(!result.ok&&(result.reason==='verification'||result.reason==='signed-out')){
      profileOriginWindow=null;profileOriginGeneration=-1;
      if(result.reason==='verification'){
        verificationUntil=Date.now()+60000;
        const stale=profileWindow;profileWindow=null;if(stale&&!stale.isDestroyed())stale.destroy();
      }
    }
    return result;
  } catch(error) {
    if(signal.aborted||version!==generation)return {ok:false,reason:'session-changed'};
    return {ok:false,reason:error instanceof Error&&/超时/.test(error.message)?'timeout':'network'};
  }
}
function isProfileOriginReady(version:number,href:string):boolean {
  return Boolean(profileWindow&&!profileWindow.isDestroyed()&&profileOriginWindow===profileWindow&&profileOriginGeneration===version&&profileWindow.webContents.getURL().split('#')[0]===href);
}
async function onProfileWebsite<T>(url:string,script:string,options:{timeout?:number;action?:boolean;reuse?:boolean;signal?:AbortSignal;authoritativeIdentity?:boolean}):Promise<T> {
  const version=generation;
  const documentUrl=new URL(url);documentUrl.hash='';
  const needsExclusive=!options.reuse||!isProfileOriginReady(version,documentUrl.href);
  let lock=await acquireProfileLock(needsExclusive);
  let exclusive=needsExclusive;
  try {
    if(clearingSession||version!==generation||options.signal?.aborted)throw new Error('会话已变更，请重新读取');
    if(Date.now()<verificationUntil)throw new Error('官网需要验证或当前不可用');
    if(!exclusive&&!isProfileOriginReady(version,documentUrl.href)){
      lock.release();
      lock=await acquireProfileLock(true);
      exclusive=true;
      if(clearingSession||version!==generation||options.signal?.aborted)throw new Error('会话已变更，请重新读取');
      if(Date.now()<verificationUntil)throw new Error('官网需要验证或当前不可用');
    }
    const win=getReader(true);
    try {
      if(exclusive&&(!options.reuse||!isProfileOriginReady(version,documentUrl.href))){
        await bounded(readerSetup.get(win)!,19000,'读取页初始化超时');
        await loadReaderDocument(win,documentUrl.href,false);
        if(version!==generation)throw new Error('会话已变更，请重新读取');
        const actual=new URL(win.webContents.getURL());
        if(!isOfficialUrl(actual.href)||actual.pathname!==new URL(url).pathname)throw new Error('页面跳转，请在官方窗口登录后重试');
        const observed=await inspectAccount(win.webContents,options.authoritativeIdentity,true);
        if(observed.status==='verification')throw new Error('官网需要人工验证');
        if(version!==generation)throw new Error('会话已变更，请重新读取');
        profileOriginWindow=win;profileOriginGeneration=version;
      }
      if(exclusive){lock.downgrade();exclusive=false;}
      if(version!==generation||options.signal?.aborted)throw new Error('会话已变更，请重新读取');
      const result=await bounded(evaluateReader<T>(win.webContents,script),options.timeout??6000,options.action?'操作结果尚未确认，请先刷新核实，勿重复提交':'官网读取超时');
      if(version!==generation)throw new Error('会话已变更，请重新读取');
      if(!result)throw new Error('当前官网内容不可读取，请在官方窗口查看');
      return result;
    }catch(error){
      const message=error instanceof Error?error.message:'';
      if(!win.isDestroyed()){
        if(/验证|跳转|初始化超时|登录已失效|请先登录|未登录/.test(message)){if(profileWindow===win){profileWindow=null;if(profileOriginWindow===win)profileOriginWindow=null;}win.destroy();}
        else if(exclusive)win.webContents.stop();
      }
      if(version===generation&&!options.action&&/验证|跳转/.test(message))verificationUntil=Date.now()+60000;
      if(version===generation&&/登录已失效|请先登录|未登录/.test(message)&&account.status==='signed-in'){
        profileOriginWindow=null;profileOriginGeneration=-1;
        setAccount({status:'signed-out'});
      }
      throw error;
    }
  }finally{lock.release();}
}
function onWebsite<T>(url: string, script: string, options: {timeout?:number;action?:boolean;reuse?:boolean;metadata?:boolean;signal?:AbortSignal;authoritativeIdentity?:boolean;staleCheck?:()=>boolean}={}): Promise<T> {
  if(options.metadata)return onProfileWebsite<T>(url,script,options);
  const version = generation;
  const task = websiteQueue.catch(() => {}).then(async () => {
    if (clearingSession||version !== generation||options.signal?.aborted||options.staleCheck?.()) throw new Error('会话已变更，请重新读取');
    if (Date.now() < verificationUntil) throw new Error('官网需要验证或当前不可用');
    clearTimeout(readerIdleTimer);readerIdleTimer=undefined;
    const win = getReader(false);
    try {
      await bounded(readerSetup.get(win)!,19000,'读取页初始化超时');
      // A floor fragment only identifies a location in React. Navigating Chromium
      // with it can reuse the previous document instead of fetching new replies.
      const documentUrl=new URL(url);documentUrl.hash='';
      if(!options.reuse||win.webContents.getURL().split('#')[0]!==documentUrl.href)await loadReaderDocument(win,documentUrl.href,true);
      if (version !== generation||options.staleCheck?.()) throw new Error('会话已变更，请重新读取');
      const actual = new URL(win.webContents.getURL());
      if (!isOfficialUrl(actual.href) || actual.pathname !== new URL(url).pathname) throw new Error('页面跳转，请在官方窗口登录后重试');
      const observed = await inspectAccount(win.webContents,options.authoritativeIdentity,true);
      if (observed.status === 'verification') throw new Error('官网需要人工验证');
      if(version!==generation||options.signal?.aborted||options.staleCheck?.())throw new Error('会话已变更，请重新读取');
      const result = await bounded(evaluateReader<T>(win.webContents,script),options.timeout ?? 6000,options.action?'操作结果尚未确认，请先刷新核实，勿重复提交':'官网读取超时');
      if (version !== generation) throw new Error('会话已变更，请重新读取');
      if (!result) throw new Error('当前官网内容不可读取，请在官方窗口查看');
      return result;
    } catch (error) {
      const message=error instanceof Error?error.message:'';
      if (!win.isDestroyed()) {
        if(/验证|跳转|初始化超时/.test(message)){if(readerWindow===win)readerWindow=null;win.destroy();}
        else win.webContents.stop();
      }
      // A slow resource or API is not a site challenge. Ordinary transient
      // failures must allow the next refresh instead of locking all reads 60s.
      if(version === generation && !options.action && /验证|跳转/.test(message)) verificationUntil = Date.now() + 60000;
      throw error;
    } finally {
      scheduleReaderIdleCleanup();
    }
  });
  websiteQueue = task;
  return task;
}
async function queryForum(input:ForumQueryRequest):Promise<ForumQueryResult>{
  const request=validateQueryRequest(input),owner=account.status==='signed-in'?account.id:undefined,version=generation;
  const metadata=!['search','edit-source','composer-options'].includes(request.kind);
  // Account checks always reload a fresh official document for authoritative identity.
  // All other same-origin API queries reuse the verified profile context concurrently.
  const reuse=metadata&&request.kind!=='account';
  const result=await onWebsite<ForumQueryResult>(requestPage(request),createQueryScript(request,owner),{timeout:35000,metadata,reuse});
  if(version!==generation)throw new Error('会话已变更，请重新读取');
  if(result.posts)result.posts=result.posts.map(post=>({...post,url:normalizePostUrl(post.url),summary:sanitizeContent(post.summary||'')}));
  if(result.activity)result.activity=result.activity.map(item=>({...item,html:item.html?sanitizeContent(item.html):undefined}));
  if(request.kind==='account'&&result.profile&&owner===result.profile.id){const profile=result.profile;setAccount({...account,name:profile.name,avatar:profile.avatar,level:profile.rank,coin:profile.coin});}
  return result;
}
async function writeForum(input:ForumWriteRequest,fromAttendance=false):Promise<ForumWriteResult>{
  const request=validateWriteRequest(input);
  if(request.kind==='attendance'&&!fromAttendance){const attendance=await extensions.attend(request.mode);return {message:attendance.message||'签到状态已更新',attendance};}
  const owner=account.status==='signed-in'?account.id:undefined;if(!owner)throw new Error('请先在客户端的官方页面登录');
  const markRead=request.kind==='mark-read'||request.kind==='mark-category-read';
  const apiOnly=markRead||request.kind==='profile'||request.kind==='attendance';
  if(!markRead&&actionPending)throw new Error('上一项操作仍在处理中，请稍候');
  const version=generation;if(!markRead)actionPending=true;
  try{const result=await onWebsite<ForumWriteResult>(requestPage(request),createWriteScript(request,owner),{timeout:40000,action:true,metadata:apiOnly,reuse:apiOnly});if(version!==generation||account.status!=='signed-in'||account.id!==owner)throw new Error('账号已变化，操作结果需在官方页面核对');return result;}finally{if(!markRead)actionPending=false;}
}
function toggleBoss(){const state=extensions.getState();if(!state.enabled.includes('office')||!state.installed.includes('office'))throw new Error('请先安装并启用办公伪装');bossVisible=!bossVisible;mainWindow?.setTitle(bossVisible?state.officeTitle:'SeekDesk Windows');desktopWindow?.setTrayToolTip(bossVisible?state.officeTitle:'SeekDesk Windows');if(bossVisible){closeOfficial();mainWindow?.flashFrame(false);}applyUnreadOverlay();mainWindow?.webContents.send('extensions:boss',bossVisible);}
function configureBoss(enabled:boolean,state:ExtensionsState){if(bossShortcut)globalShortcut.unregister(bossShortcut);bossShortcut=undefined;if(enabled){const key='Control+Shift+'+state.officeKey;if(globalShortcut.register(key,()=>toggleBoss()))bossShortcut=key;}else if(bossVisible){bossVisible=false;mainWindow?.setTitle('SeekDesk Windows');desktopWindow?.setTrayToolTip('SeekDesk Windows');applyUnreadOverlay();mainWindow?.webContents.send('extensions:boss',false);}}
function crc32(buffer:Buffer):number{
  let crc=0xffffffff;
  for(let i=0;i<buffer.length;i++){crc^=buffer[i];for(let bit=0;bit<8;bit++)crc=(crc>>>1)^(crc&1?0xedb88320:0);}
  return (crc^0xffffffff)>>>0;
}
function pngChunk(type:string,data:Buffer):Buffer{
  const header=Buffer.alloc(8);header.writeUInt32BE(data.length,0);header.write(type,4,4,'ascii');
  const tail=Buffer.alloc(4);tail.writeUInt32BE(crc32(Buffer.concat([header.subarray(4),data])),0);
  return Buffer.concat([header,data,tail]);
}
const BADGE_GLYPHS:Record<string,string[]>={
  '0':['111','101','101','101','111'],'1':['010','110','010','010','111'],'2':['111','001','111','100','111'],
  '3':['111','001','111','001','111'],'4':['101','101','111','001','001'],'5':['111','100','111','001','111'],
  '6':['111','100','111','101','111'],'7':['111','001','001','010','010'],'8':['111','101','111','101','111'],
  '9':['111','101','111','001','111'],'+':['000','010','111','010','000'],
};
function createUnreadOverlayIcon(count:number):Electron.NativeImage{
  const label=count>9?'9+':String(count);
  const cached=overlayIconCache.get(label);if(cached)return cached;
  const size=16,raw=Buffer.alloc(size*(1+size*4));
  const setPixel=(x:number,y:number,r:number,g:number,b:number,a:number)=>{
    if(x<0||y<0||x>=size||y>=size)return;
    const offset=y*(1+size*4)+1+x*4;
    raw[offset]=r;raw[offset+1]=g;raw[offset+2]=b;raw[offset+3]=a;
  };
  for(let y=0;y<size;y++){
    for(let x=0;x<size;x++){
      const dx=x+0.5-size/2,dy=y+0.5-size/2,dist=Math.hypot(dx,dy);
      if(dist<=6.5)setPixel(x,y,225,73,82,255);
      else if(dist<=7.7)setPixel(x,y,255,255,255,Math.round(Math.max(0,Math.min(1,7.7-dist+0.5))*255));
    }
  }
  const glyphs=label.split('').map(ch=>BADGE_GLYPHS[ch]).filter(Boolean);
  const totalW=glyphs.length*3+Math.max(0,glyphs.length-1);
  let startX=Math.floor((size-totalW)/2),startY=Math.floor((size-5)/2);
  for(const glyph of glyphs){
    for(let gy=0;gy<5;gy++)for(let gx=0;gx<3;gx++)if(glyph[gy][gx]==='1')setPixel(startX+gx,startY+gy,255,255,255,255);
    startX+=4;
  }
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(size,0);ihdr.writeUInt32BE(size,4);ihdr[8]=8;ihdr[9]=6;
  const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',ihdr),pngChunk('IDAT',deflateSync(raw)),pngChunk('IEND',Buffer.alloc(0))]);
  const icon=nativeImage.createFromBuffer(png);
  overlayIconCache.set(label,icon);
  return icon;
}
function applyUnreadOverlay(){
  if(process.platform!=='win32'||!mainWindow||mainWindow.isDestroyed())return;
  if(bossVisible||unreadBadgeCount<=0)mainWindow.setOverlayIcon(null,'');
  else mainWindow.setOverlayIcon(createUnreadOverlayIcon(unreadBadgeCount),`${unreadBadgeCount} 条未读通知`);
}
function resolveBrandIconPath(brand:string):string{
  const safe=/^[a-z]+$/.test(brand)?brand:'blue';
  const candidates=[
    path.join(__dirname,'../../dist/brands',safe+'.ico'),
    path.join(__dirname,'../../public/brands',safe+'.ico'),
    path.join(__dirname,'../../build/icon.ico'),
    path.join(__dirname,'../../dist/brands',safe+'.png'),
  ];
  return candidates.find(candidate=>existsSync(candidate))||path.join(__dirname,'../../build/icon.ico');
}
function applyBrandIcon(){
  const iconPath=resolveBrandIconPath(features.appearance.brand);
  desktopWindow?.setTrayIcon(iconPath);
  if(!mainWindow||mainWindow.isDestroyed())return;
  const icon=nativeImage.createFromPath(iconPath);
  if(!icon.isEmpty())mainWindow.setIcon(icon);
}
function windowBackgroundColor():string{return nativeTheme.shouldUseDarkColors?'#191d25':'#f6f7f9';}
function applyNativeTheme(){
  const mode=store?.settings.theme;
  if(mode==='light'||mode==='dark'||mode==='system')nativeTheme.themeSource=mode;
  if(mainWindow&&!mainWindow.isDestroyed())mainWindow.setBackgroundColor(windowBackgroundColor());
}
function attachContextMenu(contents:WebContents,isRemote:boolean){
  contents.on('context-menu',(_event,params)=>{
    const items:MenuItemConstructorOptions[]=[];
    if(isRemote){
      items.push(
        {label:'后退',enabled:contents.navigationHistory.canGoBack(),click:()=>contents.navigationHistory.goBack()},
        {label:'前进',enabled:contents.navigationHistory.canGoForward(),click:()=>contents.navigationHistory.goForward()},
        {label:'刷新',click:()=>contents.reload()},
      );
      if(params.linkURL){
        items.push({type:'separator'},{label:'复制链接地址',click:()=>clipboard.writeText(params.linkURL)});
      }
    }
    const hasSelection=Boolean(params.selectionText?.trim());
    if(params.isEditable){
      if(items.length)items.push({type:'separator'});
      items.push(
        {label:'撤销',enabled:params.editFlags.canUndo,click:()=>contents.undo()},
        {label:'重做',enabled:params.editFlags.canRedo,click:()=>contents.redo()},
        {type:'separator'},
        {label:'剪切',enabled:params.editFlags.canCut,click:()=>contents.cut()},
        {label:'复制',enabled:params.editFlags.canCopy,click:()=>contents.copy()},
        {label:'粘贴',enabled:params.editFlags.canPaste,click:()=>contents.paste()},
        {type:'separator'},
        {label:'全选',enabled:params.editFlags.canSelectAll,click:()=>contents.selectAll()},
      );
    }else if(hasSelection){
      if(items.length)items.push({type:'separator'});
      items.push({label:'复制',click:()=>contents.copy()});
    }
    if(!items.length)return;
    const win=mainWindow&&!mainWindow.isDestroyed()?mainWindow:undefined;
    Menu.buildFromTemplate(items).popup(win?{window:win}:undefined);
  });
}
function attachEmbeddedControls(contents:WebContents){
  attachContextMenu(contents,true);
  contents.on('before-input-event',(event,input)=>{
    if(input.type!=='keyDown')return;
    const key=input.key.toLowerCase();
    if((input.control||input.meta)&&key==='w'){event.preventDefault();closeOfficial();return;}
    if(key==='escape'&&!input.control&&!input.alt&&!input.meta){event.preventDefault();closeOfficial();return;}
    if(key==='f5'||((input.control||input.meta)&&key==='r')){event.preventDefault();contents.reload();return;}
    if(input.alt&&!input.control&&!input.meta&&key==='arrowleft'&&contents.navigationHistory.canGoBack()){event.preventDefault();contents.navigationHistory.goBack();return;}
    if(input.alt&&!input.control&&!input.meta&&key==='arrowright'&&contents.navigationHistory.canGoForward()){event.preventDefault();contents.navigationHistory.goForward();}
  });
}
const activeNotifications=new Set<Notification>();
function trackNotification(notification:Notification){
  while(activeNotifications.size>=16)activeNotifications.delete(activeNotifications.values().next().value!);
  activeNotifications.add(notification);
  const release=()=>{activeNotifications.delete(notification);};
  notification.once('close',release);
  notification.once('failed',release);
  return release;
}
let pendingMatchHits:Post[]=[];
let matchToastTimer:ReturnType<typeof setTimeout>|undefined;
function queueMatchNotification(post:Post){
  if(bossVisible||!extensions.getState().watchSystemNotifications||!Notification.isSupported())return;
  pendingMatchHits.push(post);
  if(matchToastTimer)return;
  matchToastTimer=setTimeout(()=>{
    matchToastTimer=undefined;
    const batch=pendingMatchHits.splice(0);
    if(!batch.length||bossVisible||!extensions.getState().watchSystemNotifications)return;
    const first=batch[0];
    const title=batch.length===1?'SeekDesk · 关键词提醒':`SeekDesk · 发现 ${batch.length} 条关键词匹配`;
    const body=batch.length===1?first.title:`${first.title} 等 ${batch.length} 篇新帖`;
    const notification=new Notification({title,body,icon:resolveBrandIconPath(features.appearance.brand),silent:false});
    const release=trackNotification(notification);
    notification.once('click',()=>{
      release();
      if(bossVisible)try{toggleBoss();}catch{}
      desktopWindow?.show();
      if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('app:open-post',first);
    });
    notification.show();
  },400);
}
async function rssPosts(): Promise<Post[]> {
  if (rssCache && Date.now() - rssCache.time < 15000) return rssCache.posts;
  if (rssPending) return rssPending;
  rssPending = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(),16000);
    try {
      const response = await publicSession.fetch(RSS_URL,{headers:{Accept:'application/rss+xml, application/xml, text/xml'},credentials:'omit',redirect:'error',cache:'no-store',signal:controller.signal});
      // Electron's net.fetch currently leaves Response.url empty. The request is
      // fixed, redirects are rejected, and this partition also enforces a URL allowlist.
      if (!response.ok || (response.url && response.url !== RSS_URL)) throw new Error(`RSS 服务返回 ${response.status}`);
      const reader = response.body?.getReader();
      if (!reader) throw new Error('RSS 响应为空');
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const {done,value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 4_000_000) { await reader.cancel(); throw new Error('RSS 内容超出大小限制'); }
        chunks.push(value);
      }
      const posts = parseRss(Buffer.concat(chunks).toString('utf8'));
      for(const post of posts){publicLibraryPosts.delete(post.id);publicLibraryPosts.set(post.id,{id:post.id,url:post.url,title:post.title,author:post.author,category:post.category,published:post.published,summary:''});}
      while(publicLibraryPosts.size>200)publicLibraryPosts.delete(publicLibraryPosts.keys().next().value!);
      rssCache = {posts,time:Date.now()};
      return posts;
    } catch (error) {
      throw new Error('公开 RSS 读取失败，请检查网络后重试。' + (error instanceof Error && !/abort/i.test(error.message) ? ' ' + error.message : ''));
    } finally { clearTimeout(timer); }
  })();
  try { return await rssPending; } finally { rssPending = null; }
}
async function listPosts(input: ListingRequest): Promise<ListingResult> {
  const url = listingUrl(input); // Validate even when the user prefers RSS.
  const version = generation, listToken = ++listQueueToken;
  let notice = '';
  if (store.settings.defaultSource === 'auto') {
    try {
      const result = await onWebsite<{posts:Post[];nextPage:number|null}>(url,extractListingScript,{staleCheck:()=>(input.page||1)===1&&listToken!==listQueueToken});
      return {posts:result.posts.map(post => ({...post,url:normalizePostUrl(post.url),summary:sanitizeContent(post.summary || '')})),nextPage:result.nextPage,source:'web',fetchedAt:new Date().toISOString()};
    } catch {
      if (version !== generation || ((input.page||1)===1&&listToken!==listQueueToken)) throw new Error('会话已变更，请重新读取');
      notice = '官网暂不可读取，已切换公开 RSS。可在官方窗口完成登录或验证后刷新。';
    }
  }
  if ((input.page || 1) > 1) throw new Error('公开 RSS 仅提供最近帖子，无法读取下一页。可在官方窗口浏览更多。');
  let posts = await rssPosts();
  if (version !== generation) throw new Error('会话已变更，请重新读取');
  if (input.category) posts = posts.filter(post => post.category === input.category);
  if (input.order === 'replyTime') notice += ' RSS 仅提供发布时间，当前按发布时间展示。';
  return {posts,source:'rss',nextPage:null,fetchedAt:new Date(rssCache!.time).toISOString(),notice:notice.trim() || '公开 RSS 仅包含最近的公开帖子和摘要。'};
}
async function readThread(input: Post, requestedPage?: number): Promise<ThreadResult> {
  const normalized = normalizePostUrl(input?.url);
  const location = new URL(normalized);
  const page = requestedPage ?? Number(location.pathname.match(/-(\d+)$/)![1]);
  if (!Number.isInteger(page) || page < 1 || page > 100000) throw new Error('页码无效');
  const id = new URL(normalized).pathname.match(/^\/post-(\d+)-/)![1];
  const url = `${FORUM_ORIGIN}/post-${id}-${page}${Number(location.pathname.match(/-(\d+)$/)![1]) === page ? location.hash : ''}`;
  const version = generation;
  if (store.settings.defaultSource === 'auto') {
    try {
      const result = await onWebsite<ThreadResult>(url,extractThreadScript);
      return {...result,id,url,source:'web',comments:result.comments.map(c => ({...c,html:sanitizeContent(c.html),signatureHtml:c.signatureHtml?sanitizeContent(c.signatureHtml):undefined}))};
    } catch {
      if (version !== generation) throw new Error('会话已变更，请重新读取');
      // RSS fallback is explicitly marked as partial content.
    }
  }
  if (page > 1) throw new Error('RSS 不包含回复分页，请在官方窗口继续阅读');
  const posts = await rssPosts();
  if (version !== generation) throw new Error('会话已变更，请重新读取');
  const post = posts.find(p => p.id === id);
  if (!post) throw new Error('此帖不在当前公开 RSS 中，可能需要账号权限或已超出最近帖子范围。请在官方窗口阅读。');
  return {id,url,title:post.title,source:'rss',page:1,nextPage:null,notice:'当前显示公开 RSS 摘要。完整正文、图片与回复以官方页面为准。',comments:post.summary ? [{id:id+'-rss',author:post.author,date:post.published,floor:'摘要',html:sanitizeContent(post.summary)}] : []};
}
async function forumAction(input: ForumActionRequest): Promise<ForumActionResult> {
  const request=validateActionRequest(input);
  const userId=account.status==='signed-in'?account.id:undefined;
  if(!userId)throw new Error('请先在客户端内的官方页面登录，再进行操作');
  if(actionPending)throw new Error('上一项操作仍在处理中，请稍候');
  const version=generation,submittedAt=Date.now(),localDraft=request.kind==='reply'?validateDraft(input.kind==='reply'&&input.localDraft?input.localDraft:{content:request.content,imageWidths:{}}):null;
  const apiOnly=request.kind==='message'||request.kind==='follow'||request.kind==='block';
  const url=apiOnly?FORUM_ORIGIN+'/':normalizePostUrl(request.url);
  actionPending=true;
  try {
    const result=await onWebsite<ForumActionResult>(url,createActionScript(request,userId),{timeout:35000,action:true,metadata:apiOnly,reuse:apiOnly});
    if(version!==generation || account.status!=='signed-in' || account.id!==userId)throw new Error('账号已变化，操作状态需在官方页面核对');
    if(request.kind==='reply'&&localDraft){const id=new URL(request.url).pathname.match(/^\/post-(\d+)-/)![1];try{await features.markReplySubmitted(userId,'reply:'+id,localDraft,submittedAt);}catch{result.localWarning='回复已发布，但本机回执未能保存；请重试本机草稿清理，勿重复发送';}}
    if(request.kind==='follow')memberProfiles.updateFollowing(request.memberId,request.follow);
    return result;
  } finally {actionPending=false;}
}
async function loadAvatar(input: unknown): Promise<string | null> {
  if(!Number.isSafeInteger(input) || (input as number)<=0 || (input as number)>1_000_000_000)throw new Error('用户编号无效');
  const id=input as number;
  const cached=avatarCache.get(id);
  if(cached && Date.now()-cached.time<300000){avatarCache.delete(id);avatarCache.set(id,cached);return cached.data;}
  const failedAt=avatarFailed.get(id);
  if(failedAt && Date.now()-failedAt<60000)return null;
  const inflight=avatarPending.get(id);
  if(inflight)return inflight;
  const task=(async()=>{
    const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),8000);
    try {
      const response=await forumSession.fetch(`${FORUM_ORIGIN}/avatar/${id}.png`,{credentials:'include',redirect:'error',signal:controller.signal});
      const mime=response.headers.get('content-type')?.split(';')[0] || '';
      if(!response.ok || !['image/png','image/jpeg','image/webp','image/gif'].includes(mime)){avatarFailed.set(id,Date.now());return null;}
      if(Number(response.headers.get('content-length'))>1_000_000){avatarFailed.set(id,Date.now());return null;}
      const stream=response.body?.getReader();if(!stream){avatarFailed.set(id,Date.now());return null;}
      const chunks:Uint8Array[]=[];let size=0;
      while(true) {const {done,value}=await stream.read();if(done)break;size+=value.byteLength;if(size>1_000_000){await stream.cancel();avatarFailed.set(id,Date.now());return null;}chunks.push(value);}
      const data=`data:${mime};base64,${Buffer.concat(chunks).toString('base64')}`;
      avatarFailed.delete(id);
      if(!avatarCache.has(id)&&avatarCache.size>=150)avatarCache.delete(avatarCache.keys().next().value!);
      avatarCache.delete(id);avatarCache.set(id,{data,time:Date.now()});return data;
    } catch {avatarFailed.set(id,Date.now());return null;} finally {clearTimeout(timer);}
  })().finally(()=>{if(avatarPending.get(id)===task)avatarPending.delete(id);});
  avatarPending.set(id,task);
  return task;
}
async function prepareRendererSave(reason:'quit'|'update') {
  const contents=mainWindow&&!mainWindow.isDestroyed()?mainWindow.webContents:undefined;
  if(reason==='quit'&&(!contents||contents.isDestroyed()||contents.isCrashed())){
    await Promise.all([store?.storageWarning?undefined:store?.save(),features?.storageWarning?undefined:features?.save(),desktopWindow?.flush()]);
    return;
  }
  try{
    if(!contents||contents.isDestroyed()||contents.isCrashed()||contents.isLoadingMainFrame())throw new Error('客户端尚未就绪');
    if(updatePreparation)throw new Error('正在保存当前编辑内容，请稍后重试');
    closeOfficial();
    await new Promise<void>((resolve,reject)=>{
      const id=++updatePrepareSequence;
      const onDestroyed=()=>finish(false);
      const timer=setTimeout(()=>finish(false),15000);
      const finish=(success:boolean)=>{
        if(updatePreparation?.id!==id)return;
        clearTimeout(timer);contents.removeListener('destroyed',onDestroyed);updatePreparation=undefined;
        if(success)resolve();else reject(new Error('当前编辑内容未能保存'));
      };
      updatePreparation={id,contents,finish};
      contents.once('destroyed',onDestroyed);
      contents.send('app:update-prepare',id,reason);
    });
    await Promise.all([store.storageWarning?undefined:store.save(),features.storageWarning?undefined:features.save(),desktopWindow.flush()]);
  }catch(error){if(contents&&!contents.isDestroyed())contents.send('app:save-cancelled',reason);throw error;}
}
function registerIPC() {
  const handle = (name: string, fn: (...args: any[]) => unknown) => ipcMain.handle(name, async (event,...args) => {assertLocal(event); return fn(...args);});
  const assertOwner=(owner:unknown)=>{if(account.status!=='signed-in'||!Number.isSafeInteger(owner)||owner!==account.id)throw new Error('账号已变化，请确认当前账号后重新操作');};
  const libraryOwner=(owner:unknown):number|undefined=>{
    if(account.status==='signed-in'&&Number.isSafeInteger(owner)&&owner===account.id)return account.id;
    if(owner===undefined&&account.id===undefined&&account.status!=='signed-in')return undefined;
    throw new Error('当前会话尚未确认或已变化，请刷新后读取资料库');
  };
  handle('library:read',async(ownerInput)=>{
    const owner=libraryOwner(ownerInput),version=generation;await readingLibrary.load();
    if(version!==generation)throw new Error('会话已变化，请重新读取资料库');
    libraryOwner(ownerInput);return readingLibrary.read(owner);
  });
  handle('library:mutate',async(request,ownerInput)=>{
    const owner=libraryOwner(ownerInput),version=generation;await readingLibrary.load();
    if(version!==generation)throw new Error('会话已变化，请重新操作资料库');
    libraryOwner(ownerInput);
    if(owner===undefined&&account.status!=='signed-out'&&request&&['visit','bookmark-add','bookmark-toggle'].includes(request.kind)){
      // An unconfirmed guest may keep public RSS metadata, never private page
      // titles from a session whose owner has not yet been established.
      const publicPost=publicLibraryPosts.get(request.post?.id);
      if(!publicPost)throw new Error('当前会话尚未确认，请在官方页面验证后保存此帖子');
      request={...request,post:{...publicPost,url:request.post.url,summary:''}};
    }
    const result=await readingLibrary.mutate(owner,request);
    if(version!==generation)throw new Error('会话已变化，当前界面不再显示先前账号的资料库');
    return result;
  });
  handle('app:desktop-preferences',()=>desktopWindow.getPreferences());
  handle('app:close-behavior',(behavior)=>desktopWindow.setCloseBehavior(behavior));
  handle('app:automatic-updates',async(value)=>{const preferences=await desktopWindow.setAutomaticUpdates(value);updater.setAutomaticChecks(preferences.automaticUpdates!==false);return preferences;});
  handle('app:update-state',()=>updater.getState());
  handle('app:update-check',()=>updater.check());
  handle('app:update-download',()=>updater.download());
  handle('app:update-apply',()=>updater.apply());
  handle('app:update-cancel',()=>updater.cancel());
  handle('app:update-prepared',(id,success)=>{
    if(updatePreparation&&id===updatePreparation.id&&typeof success==='boolean')updatePreparation.finish(success);
  });
  handle('app:update-install',async()=>{
    if(updater.getState().status!=='downloaded'||!mainWindow)return updater.getState();
    const choice=await dialog.showMessageBox(mainWindow,{type:'question',title:'安装 SeekDesk 更新',message:'现在重启并安装更新？',detail:'请先保存正在编辑的内容。安装完成后会重新打开客户端。',buttons:['立即安装','取消'],defaultId:1,cancelId:1,noLink:true});
    if(choice.response!==0)return updater.getState();
    return updater.install();
  });
  handle('tool:calculator',openCalculator);
  handle('parity:query',queryForum);
  handle('parity:write',(request,owner)=>{assertOwner(owner);return writeForum(request);});
  handle('parity:bootstrap',async()=>({extensions:extensions.getState(),appearance:features.appearance,media:media.settings(),stickers:await media.getStickers(),searchHistory:features.history}));
  handle('parity:appearance',async(value:unknown)=>{const appearance=await features.commitAppearance(value);applyBrandIcon();return appearance;});
  handle('parity:history',async(value:unknown)=>{await features.commitHistory(value);});
  handle('parity:reply-cleanup',(key:string,owner:number)=>{assertOwner(owner);return features.retryReplyCleanup(owner,key);});
  handle('parity:draft-load',(key:string,owner?:number)=>features.loadDraft(canAccessLocalDraft(account,confirmedIdentity,owner)?owner:undefined,key));
  handle('parity:draft-save',(key:string,value:unknown,owner?:number)=>{if(!canAccessLocalDraft(account,confirmedIdentity,owner))throw new Error('草稿所属账号已变化，未保存到其他账号');return features.saveDraft(owner,key,value);});
  handle('parity:contacts-read',(owner?:number)=>{assertOwner(owner);return features.readConversationContacts(account.id);});
  handle('parity:contacts-remember',(contact,owner?:number)=>{assertOwner(owner);return features.rememberConversationContact(account.id,contact);});
  handle('parity:contacts-remember-batch',(contacts,owner?:number)=>{assertOwner(owner);return features.rememberConversationContacts(account.id,contacts);});
  handle('media:upload',(input)=>media.upload(input));
  handle('media:prepare',(content,widths)=>media.prepare(content,widths));
  handle('media:image-save',(url)=>media.saveImage(url));
  handle('media:image-copy',(url)=>media.copyImage(url));
  handle('media:reader-image',async(url,width,refresh,requestId)=>{if(requestId===undefined)return media.readerImage(url,width,refresh);if(typeof requestId!=='string'||!/^[-a-zA-Z0-9:]{1,128}$/.test(requestId)||imageRequests.has(requestId))throw Error('图片请求编号无效');if(imageRequests.size>=128)throw Error('图片请求过多，请稍后重试');const controller=new AbortController();imageRequests.set(requestId,controller);try{return await media.readerImage(url,width,refresh,controller.signal);}finally{if(imageRequests.get(requestId)===controller)imageRequests.delete(requestId);}});
  handle('media:reader-cancel',(requestId:unknown)=>{if(typeof requestId!=='string'||!/^[-a-zA-Z0-9:]{1,128}$/.test(requestId))throw Error('图片请求编号无效');imageRequests.get(requestId)?.abort();});
  handle('media:settings',()=>media.settings());
  handle('media:save-settings',(input)=>media.setSettings(input));
  handle('media:stickers',()=>media.getStickers());
  handle('media:import',(group)=>media.importStickers(group));
  handle('media:remove',(id)=>media.removeSticker(id));
  handle('media:sticker-upload',(id)=>media.uploadSticker(id));
  handle('extensions:get',()=>extensions.getState());
  handle('extensions:save',async(value)=>{if(!value||typeof value!=='object'||JSON.stringify(value).length>1000000)throw new Error('扩展设置无效');return extensions.commitUpdate(value,state=>features.commitExtensions(state));});
  handle('extensions:ranking',(period:RankingPeriod,force?:boolean)=>extensions.rankings(period,force===true));
  handle('extensions:rulings',async(id:number,username?:string)=>{if(!Number.isSafeInteger(id)||id<(username?0:1))throw new Error('用户编号无效');if(!username){const result=await queryForum({kind:'introduction',memberId:id});username=result.profile?.name;}return extensions.rulings(id,username||'');});
  handle('extensions:rates',(base)=>extensions.exchangeRates(base));
  handle('extensions:calculate',(input)=>extensions.calculate(input));
  handle('extensions:boss-toggle',()=>toggleBoss());
  handle('app:clipboard',(value:unknown)=>{if(typeof value!=='string'||value.length>2000000)throw new Error('复制文本无效');return clipboard.writeText(value);});
  handle('app:updates',()=>updater.check());
  handle('app:bootstrap', () => ({settings:store.settings,workspace:store.settings.restoreTabs ? restoredWorkspace(store.workspace) : {tabs:[],activeId:null,overviewOpen:store.workspace.overviewOpen ?? true,listHidden:store.workspace.listHidden===true},account,version:app.getVersion(),buildNumber,official:officialState,blockedUsers:store.blockedUsers,preferencesReadOnly:!!store.storageWarning,storageWarning:[store.storageWarning,features.storageWarning,media.storageWarning,userscriptHost.storageWarning].filter(Boolean).join('；')||undefined}));
  handle('forum:list', (request: ListingRequest) => listPosts(request || {}));
  handle('forum:thread', readThread);
  handle('forum:profiles',request=>memberProfiles.read(request));
  handle('forum:action',(request,owner)=>{assertOwner(owner);return forumAction(request);});
  handle('forum:avatar',loadAvatar);
  handle('app:blocked-users',(input:unknown)=>store.commitBlockedUsers(input));
  handle('script:credentials',()=>userscriptHost.credentials());
  handle('script:credential-save',input=>userscriptHost.saveCredential(input));
  handle('script:state',()=>userscriptHost.getState());
  handle('script:export',async()=>{const data=userscriptHost.exportPreferences(),selected=await dialog.showSaveDialog(mainWindow!,{title:'导出脚本偏好（不含凭据）',defaultPath:'SeekDesk-Pro-settings.json',filters:[{name:'JSON',extensions:['json']}]});if(selected.canceled||!selected.filePath)return {canceled:true};await atomicWriteFile(fs,selected.filePath,data,'utf8');return {canceled:false};});
  handle('script:settings',async()=>{
    if(!store.settings.nodeSeekPro)throw new Error('请先启用 NodeSeek Pro');
    if(!officialView || !officialState.visible || officialState.purpose==='calculator')await openOfficial(FORUM_ORIGIN+'/');
    if(!officialView)throw new Error('官方页面尚未就绪');
    await userscriptHost.inject(officialView.webContents);
    await userscriptHost.openMenu(officialView.webContents);
  });
  handle('forum:open', (url?: string) => openOfficial(url));
  handle('forum:close',closeOfficial);
  handle('forum:bounds',setOfficialBounds);
  handle('forum:reload',()=>{const view=officialState.purpose==='calculator'?calculatorView:officialView;if(view&&!view.webContents.isDestroyed())view.webContents.reload();});
  handle('app:external', (url: string) => shell.openExternal(safeHttp(url)));
  handle('forum:account', async () => {
    if(clearingSession)return account;
    identityEpoch++;
    try { await onWebsite(FORUM_ORIGIN+'/',extractIdentityScript,{metadata:true,authoritativeIdentity:true}); } catch { /* Never confirm an old retained official document. */ }
    return account;
  });
  handle('forum:clear', async () => {
    if(clearingSession)throw Error('正在清除会话，请稍后重试');
    clearingSession=true;identityEpoch++;
    generation++;
    resetProfileScope();
    destroyOfficial();
    clearTimeout(readerIdleTimer);readerIdleTimer=undefined;
    readerWindow?.destroy();
    readerWindow=null;
    avatarCache.clear();avatarFailed.clear();
    verificationUntil=0;
    try{
      await forumSession.clearStorageData();
      await forumSession.clearCache();
      await forumSession.closeAllConnections();
      try{await store.commitWorkspace({tabs:[],activeId:null});}catch{throw Error('会话已清除，但工作区无法保存；旧账号访问已失效');}
    }finally{
      clearingSession=false;
      setAccount({status:'signed-out'});
    }
  });
  handle('app:settings', async (value: unknown) => {
    const {settings:next,previous}=await store.commitSettings(value);
    if(previous.theme!==next.theme)applyNativeTheme();
    const scriptChanged=previous.nodeSeekPro!==next.nodeSeekPro;
    if(officialView) {
      officialView.webContents.setZoomFactor(next.uiFontSize/16);
      if(scriptChanged) {
        userscriptHost.reset();
        if(officialState.visible)officialView.webContents.reload();
        else destroyOfficial();
      }
    }
    calculatorView?.webContents.setZoomFactor(next.uiFontSize/16);
    return next;
  });
  handle('app:workspace',(value:unknown)=>store.commitWorkspace(value));
  handle('app:window-maximized',()=>Boolean(mainWindow&&!mainWindow.isDestroyed()&&mainWindow.isMaximized()));
  ipcMain.on('app:unread-badge',(event,count)=>{
    try{
      assertLocal(event);
      unreadBadgeCount=typeof count==='number'&&Number.isFinite(count)&&count>0?Math.min(999,Math.floor(count)):0;
      applyUnreadOverlay();
    }catch{}
  });
  ipcMain.on('app:inbox-notify',(event,input)=>{
    try{
      assertLocal(event);
      if(bossVisible||!input||typeof input!=='object')return;
      const row=input as Record<string,unknown>;
      const count=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0?Math.min(999,value):0;
      const messages=count(row.messages),mentions=count(row.mentions),replies=count(row.replies);
      if(!messages&&!mentions&&!replies)return;
      const unfocused=!mainWindow||mainWindow.isDestroyed()||!mainWindow.isVisible()||!mainWindow.isFocused();
      if(!unfocused)return;
      if(mainWindow&&!mainWindow.isDestroyed())mainWindow.flashFrame(true);
      if(!Notification.isSupported())return;
      const category:'messages'|'mentions'|'replies'=messages?'messages':replies?'replies':'mentions';
      const parts=[messages?`${messages} 条新私信`:'',replies?`${replies} 条新回复`:'',mentions?`${mentions} 条 @提醒`:''].filter(Boolean);
      const notification=new Notification({title:messages?'SeekDesk · 收到新私信':'SeekDesk · 收到新通知',body:`收到 ${parts.join('、')}，点击立即查看`,icon:resolveBrandIconPath(features.appearance.brand),silent:false});
      const release=trackNotification(notification);
      notification.once('click',()=>{
        release();
        if(bossVisible)try{toggleBoss();}catch{}
        desktopWindow?.show();
        if(mainWindow&&!mainWindow.isDestroyed()){mainWindow.flashFrame(false);mainWindow.webContents.send('app:open-inbox',category);}
      });
      notification.show();
    }catch{}
  });
  ipcMain.on('app:window',(event,action) => {try{assertLocal(event); if (action==='close') mainWindow?.close(); else if(action==='minimize') mainWindow?.minimize(); else if(action==='maximize' && mainWindow && !mainWindow.isDestroyed()) {if(mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();}}catch{}});
}
function createMain() {
  let captureStarted=false;
  const initialIcon=resolveBrandIconPath(features.appearance.brand);
  mainWindow = new BrowserWindow({...desktopWindow.createOptions(),show:false,frame:false,backgroundColor:windowBackgroundColor(),title:'SeekDesk Windows',icon:initialIcon,webPreferences:{preload:path.join(__dirname,'preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,spellcheck:false,...(captureMode?{backgroundThrottling:false}:{})},...(captureMode?{focusable:false}:{})});
  desktopWindow.attach(mainWindow);
  mainWindow.setMenuBarVisibility(false);
  applyBrandIcon();
  attachContextMenu(mainWindow.webContents,false);
  const emitMaximized=()=>{if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('app:window-maximized',mainWindow.isMaximized());};
  mainWindow.on('maximize',emitMaximized);
  mainWindow.on('unmaximize',emitMaximized);
  mainWindow.on('focus',()=>{if(mainWindow&&!mainWindow.isDestroyed())mainWindow.flashFrame(false);});
  mainWindow.on('app-command',(_event,command)=>{
    if(command==='browser-backward'){
      const activeView=officialState.visible?(officialState.purpose==='calculator'?calculatorView:officialView):null;
      if(activeView&&!activeView.webContents.isDestroyed()&&activeView.webContents.navigationHistory.canGoBack()){activeView.webContents.navigationHistory.goBack();return;}
      if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('app:navigate-back');
    }else if(command==='browser-forward'){
      const activeView=officialState.visible?(officialState.purpose==='calculator'?calculatorView:officialView):null;
      if(activeView&&!activeView.webContents.isDestroyed()&&activeView.webContents.navigationHistory.canGoForward())activeView.webContents.navigationHistory.goForward();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  mainWindow.webContents.on('will-navigate',(event,url) => {if(url !== rendererURL) event.preventDefault();});
  mainWindow.webContents.on('will-redirect',event => event.preventDefault());
  mainWindow.webContents.on('did-start-loading',()=>closeOfficial());
  mainWindow.webContents.on('did-finish-load',()=>{
    if(pendingJumpAction&&mainWindow&&!mainWindow.isDestroyed()){
      const jump=pendingJumpAction;pendingJumpAction=undefined;
      mainWindow.webContents.send('app:jump-action',jump);
    }
  });
  mainWindow.webContents.on('render-process-gone',(_event,details)=>{
    if(testing||details.reason==='clean-exit'||!mainWindow||mainWindow.isDestroyed())return;
    const now=Date.now();
    if(now-lastMainCrashAt>15000){
      lastMainCrashAt=now;
      void mainWindow.loadURL(rendererURL).catch(()=>{});
    }else{
      void dialog.showMessageBox(mainWindow,{type:'error',title:'SeekDesk 界面异常',message:'界面进程意外退出',detail:'点击“重新加载”尝试恢复，或关闭应用后重新打开。',buttons:['重新加载','退出'],defaultId:0,cancelId:1,noLink:true}).then(choice=>{
        if(choice.response===0&&mainWindow&&!mainWindow.isDestroyed())void mainWindow.loadURL(rendererURL).catch(()=>{});
        else desktopWindow?.allowQuit(),app.quit();
      }).catch(()=>{});
    }
  });
  mainWindow.on('ready-to-show',() => {desktopWindow.restore();const window=mainWindow;if(!window)return;emitMaximized();if(!captureMode){window.show();return;}if(captureStarted)return;captureStarted=true;window.setFocusable(false);window.showInactive();void captureModeImage(window.webContents,captureMode).then(()=>app.exit(0),()=>{console.error('截图未能完成，请确认本地构建后重试');app.exit(1);});});
  mainWindow.on('close',event=>{if(!event.defaultPrevented){destroyOfficial();destroyCalculator();}});
  mainWindow.on('closed',() => {mainWindow=null;app.quit();});
  void mainWindow.loadURL(rendererURL);
}
if(process.platform==='win32')app.setAppUserModelId('cc.seekdesk.windows');
if (!testing && !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',(_event,argv) => {
    desktopWindow?.show();
    const jump=parseJumpArg(argv);
    if(jump&&mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('app:jump-action',jump);
  });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    if(process.platform==='win32'&&!testing){
      try{
        app.setUserTasks([
          {program:process.execPath,arguments:'--jump=compose',iconPath:process.execPath,iconIndex:0,title:'发表新帖',description:'打开 SeekDesk 发帖编辑器'},
          {program:process.execPath,arguments:'--jump=notifications',iconPath:process.execPath,iconIndex:0,title:'通知与私信',description:'查看未读通知与私信对话'},
          {program:process.execPath,arguments:'--jump=settings',iconPath:process.execPath,iconIndex:0,title:'打开设置',description:'调整外观、阅读与更新设置'},
        ]);
      }catch{}
    }
    nativeTheme.on('updated',()=>{if(mainWindow&&!mainWindow.isDestroyed())mainWindow.setBackgroundColor(windowBackgroundColor());});
    forumSession = session.fromPartition('persist:nodeseek');
    calculatorSession = session.fromPartition('persist:calculator');
    calculatorSession.setPermissionRequestHandler((contents,permission,callback)=>callback(contents===calculatorView?.webContents&&isCalculatorUrl(contents.getURL())&&permission==='clipboard-sanitized-write'));
    calculatorSession.setPermissionCheckHandler((contents,permission,origin)=>contents===calculatorView?.webContents&&isCalculatorUrl(origin)&&permission==='clipboard-sanitized-write');
    calculatorSession.on('will-download',event=>event.preventDefault());
    publicSession = session.fromPartition('public-rss');
    publicSession.webRequest.onBeforeRequest((details,callback) => callback({cancel:details.url !== RSS_URL}));
    for (const s of [session.defaultSession,forumSession,publicSession]) {
      s.setPermissionRequestHandler((_webContents,_permission,callback) => callback(false));
      s.setPermissionCheckHandler(() => false);
      s.on('will-download',event => event.preventDefault());
    }
    const imageSession=session.fromPartition('public-media');imageSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));imageSession.setPermissionCheckHandler(()=>false);imageSession.on('will-download',event=>event.preventDefault());
    const extensionsSession=session.fromPartition('public-extensions');extensionsSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));extensionsSession.setPermissionCheckHandler(()=>false);extensionsSession.on('will-download',event=>event.preventDefault());
    store = new Store(app.getPath('userData'));
    features=new ParityStore(app.getPath('userData'));
    media=new MediaService(app.getPath('userData'),()=>mainWindow,{fetchImage:anonymousImageFetch(imageSession),uploadFetch:(input,init)=>imageSession.fetch(String(input),init),isProxyActive:async url=>{const resolved=await imageSession.resolveProxy(url);return Boolean(resolved&&resolved.trim().toUpperCase()!=='DIRECT');}});
    readingLibrary=new ReadingLibraryStore(app.getPath('userData'));
    userscriptHost=new UserscriptHost({storageDirectory:path.join(app.getPath('userData'),'userscripts'),storageProtection:safeStorage,fetchRemote:(input,init)=>extensionsSession.fetch(String(input),init),onManageCredentials:()=>{closeOfficial();if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('script:credentials-open');},onState:state=>{if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('script:state-change',state);},getOfficialContents:()=>officialState.purpose==='calculator'?null:officialView?.webContents ?? null,isEnabled:()=>store.settings.nodeSeekPro&&officialState.purpose!=='calculator',onOpen:async(url:string)=>{if(isOfficialUrl(url))await openOfficial(url);else await shell.openExternal(safeHttp(url));}});
    const [builtStat,,,,,loadedDesktop,installed]=await Promise.all([
      fs.stat(rendererFile).catch(()=>null),
      store.load(),
      features.load().then(()=>features.loadReceipts()),
      media.load(),
      readingLibrary.load(),
      DesktopWindowController.load({directory:app.getPath('userData'),app,screen,dialog,createTray:icon=>new Tray(icon),createMenu:template=>Menu.buildFromTemplate(template),trayIcon:resolveBrandIconPath('blue'),onFinalQuit:()=>prepareRendererSave('quit')}),
      app.isPackaged&&process.platform==='win32'&&!process.env.PORTABLE_EXECUTABLE_DIR?fs.stat(path.join(path.dirname(process.execPath),'Uninstall SeekDesk Windows.exe')).then(value=>value.isFile()).catch(()=>false):Promise.resolve(false),
      userscriptHost.load(),
    ]);
    if(builtStat)buildNumber=builtStat.mtime.toISOString().replace(/[-:TZ.]/g,'').slice(0,14);
    desktopWindow=loadedDesktop;
    desktopWindow.setTrayIcon(resolveBrandIconPath(features.appearance.brand));
    applyNativeTheme();
    updater=new UpdaterService({currentVersion:app.getVersion(),isPackaged:app.isPackaged,isInstalled:installed,userDataDirectory:app.getPath('userData'),automaticChecks:desktopWindow.getPreferences().automaticUpdates!==false,fetchRelease:(url,signal)=>extensionsSession.fetch(url,{signal,redirect:'error',credentials:'omit',headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'SeekDesk-Windows-Updater'}}),beforeInstall:()=>prepareRendererSave('update'),onChange:state=>{if(mainWindow&&!mainWindow.isDestroyed()){mainWindow.webContents.send('app:update-change',state);if(state.status==='downloading')mainWindow.setProgressBar(Math.max(0.01,Math.min(1,(state.progress?.percent??0)/100)));else if(state.status==='installing')mainWindow.setProgressBar(2);else mainWindow.setProgressBar(-1);}}});
    extensions=new ExtensionsService(features.extensions,{
      getAccount:()=>account,
      fetchPublic:(input,init)=>extensionsSession.fetch(String(input),{...init,credentials:'omit',redirect:'error'}),
      readAttendance:async()=>{const result=await queryForum({kind:'attendance-status'});return result.attendance||{kind:'failed'};},
      performAttendance:async(mode)=>{const result=await writeForum({kind:'attendance',mode},true);return result.attendance||{kind:'failed',message:result.message};},
      onChange:(state,persisted)=>{if(!persisted)void features.commitExtensions(state).catch(error=>console.error('保存扩展设置失败',error));else features.extensions=state;if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('extensions:change',state);},
      onBossKey:configureBoss,
      onMatch:hit=>queueMatchNotification(hit.post)
    });
    const onWake=()=>{
      verificationUntil=0;
      extensions?.resumeFromSleep();
      if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('app:power-resume');
    };
    powerMonitor.on('resume',onWake);
    powerMonitor.on('unlock-screen',onWake);
    userscriptHost.registerIPC(ipcMain);
    registerIPC();
    createMain();
    if(!testing)void updater.initialize().catch(()=>{});
  }).catch(error => {console.error('SeekDesk startup failed:',error);app.quit();});
}
// The verified updater already awaited renderer persistence before installation.
// Its native quit event must not start a second ordinary-exit preparation.
autoUpdater.on('before-quit-for-update',()=>{
  desktopWindow?.allowQuit();
  clearTimeout(officialIdleTimer);clearTimeout(calculatorIdleTimer);clearTimeout(readerIdleTimer);
  if(mainWindow&&!mainWindow.isDestroyed()){destroyOfficial();destroyCalculator();}
  if(readerWindow&&!readerWindow.isDestroyed())readerWindow.destroy();
  if(profileWindow&&!profileWindow.isDestroyed())profileWindow.destroy();
});
app.on('window-all-closed',() => app.quit());
app.on('will-quit',()=>{clearTimeout(officialIdleTimer);clearTimeout(calculatorIdleTimer);clearTimeout(readerIdleTimer);memberProfiles.dispose();if(readerWindow&&!readerWindow.isDestroyed())readerWindow.destroy();if(profileWindow&&!profileWindow.isDestroyed())profileWindow.destroy();extensions?.dispose();updater?.dispose();desktopWindow?.dispose();globalShortcut.unregisterAll();});
