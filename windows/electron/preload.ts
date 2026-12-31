import { contextBridge, ipcRenderer } from 'electron';
import type { SeekDeskAPI, AccountState, OfficialViewState } from '../shared/types';

const updatePreparers=new Set<(reason?:'quit'|'update')=>Promise<void>>();
ipcRenderer.on('app:update-prepare',(_event,requestId:unknown,reason:unknown='update')=>{
  if(!Number.isSafeInteger(requestId)||Number(requestId)<=0)return;
  if(reason!=='quit'&&reason!=='update')return;
  void Promise.resolve().then(async()=>{
    if(!updatePreparers.size){if(reason==='quit')return;throw new Error('Renderer is not ready');}
    const results=await Promise.allSettled([...updatePreparers].map(prepare=>prepare(reason)));
    if(results.some(result=>result.status==='rejected'))throw new Error('Local changes could not be saved');
  }).then(()=>ipcRenderer.invoke('app:update-prepared',requestId,true),()=>ipcRenderer.invoke('app:update-prepared',requestId,false)).catch(()=>{});
});

const api: SeekDeskAPI = {
  getProCredentials:()=>ipcRenderer.invoke('script:credentials'),
  saveProCredential:input=>ipcRenderer.invoke('script:credential-save',input),
  exportProPreferences:()=>ipcRenderer.invoke('script:export'),
  getProState:()=>ipcRenderer.invoke('script:state'),
  onProState:callback=>{const handler=(_event:Electron.IpcRendererEvent,state:Parameters<typeof callback>[0])=>callback(state);ipcRenderer.on('script:state-change',handler);return()=>ipcRenderer.removeListener('script:state-change',handler);},
  onProCredentialsOpen:callback=>{const handler=()=>callback();ipcRenderer.on('script:credentials-open',handler);return()=>ipcRenderer.removeListener('script:credentials-open',handler);},
  getDesktopPreferences: () => ipcRenderer.invoke('app:desktop-preferences'),
  setCloseBehavior: behavior => ipcRenderer.invoke('app:close-behavior',behavior),
  setAutomaticUpdates: enabled => ipcRenderer.invoke('app:automatic-updates',enabled),
  getUpdateState: () => ipcRenderer.invoke('app:update-state'),
  downloadUpdate: () => ipcRenderer.invoke('app:update-download'),
  cancelUpdate: () => ipcRenderer.invoke('app:update-cancel'),
  installUpdate: () => ipcRenderer.invoke('app:update-install'),
  applyUpdate: () => ipcRenderer.invoke('app:update-apply'),
  onBeforeUpdateInstall: callback => {updatePreparers.add(callback);return()=>{updatePreparers.delete(callback);};},
  onSaveCancelled: callback => {const handler=(_event:Electron.IpcRendererEvent,reason:unknown)=>{if(reason==='quit'||reason==='update')callback(reason);};ipcRenderer.on('app:save-cancelled',handler);return()=>ipcRenderer.removeListener('app:save-cancelled',handler);},
  readReadingLibrary: owner => ipcRenderer.invoke('library:read',owner),
  mutateReadingLibrary: (request,owner) => ipcRenderer.invoke('library:mutate',request,owner),
  onUpdateChange: callback => {const handler=(_event:Electron.IpcRendererEvent,state:Parameters<typeof callback>[0])=>callback(state);ipcRenderer.on('app:update-change',handler);return()=>ipcRenderer.removeListener('app:update-change',handler);},
  openCalculator: () => ipcRenderer.invoke('tool:calculator'),
  queryForum: request => ipcRenderer.invoke('parity:query',request),
  writeForum: (request,owner) => ipcRenderer.invoke('parity:write',request,owner),
  retryReplyDraftCleanup:(key,owner)=>ipcRenderer.invoke('parity:reply-cleanup',key,owner),
  loadDraft: (key,owner) => ipcRenderer.invoke('parity:draft-load',key,owner),
  saveDraft: (key,value,owner) => ipcRenderer.invoke('parity:draft-save',key,value,owner),
  readConversationContacts: owner => ipcRenderer.invoke('parity:contacts-read',owner),
  rememberConversationContact: (contact,owner) => ipcRenderer.invoke('parity:contacts-remember',contact,owner),
  rememberConversationContacts: (contacts,owner) => ipcRenderer.invoke('parity:contacts-remember-batch',contacts,owner),
  uploadImage: input => ipcRenderer.invoke('media:upload',input),
  prepareImages: (content,widths) => ipcRenderer.invoke('media:prepare',content,widths),
  saveImage: url => ipcRenderer.invoke('media:image-save',url),
  copyImage: url => ipcRenderer.invoke('media:image-copy',url),
  loadReaderImage: (url,width,refresh,requestId) => ipcRenderer.invoke('media:reader-image',url,width,refresh,requestId),
  cancelReaderImage:requestId=>ipcRenderer.invoke('media:reader-cancel',requestId),
  getMediaSettings: () => ipcRenderer.invoke('media:settings'),
  setMediaSettings: input => ipcRenderer.invoke('media:save-settings',input),
  getStickers: () => ipcRenderer.invoke('media:stickers'),
  importStickers: group => ipcRenderer.invoke('media:import',group),
  removeSticker: id => ipcRenderer.invoke('media:remove',id),
  uploadSticker: id => ipcRenderer.invoke('media:sticker-upload',id),
  parityBootstrap: () => ipcRenderer.invoke('parity:bootstrap'),
  saveAppearance: value => ipcRenderer.invoke('parity:appearance',value),
  getExtensions: () => ipcRenderer.invoke('extensions:get'),
  saveExtensions: value => ipcRenderer.invoke('extensions:save',value),
  getHotRanking: (period,force) => ipcRenderer.invoke('extensions:ranking',period,force),
  queryRulings: (id,username) => ipcRenderer.invoke('extensions:rulings',id,username),
  getExchangeRates: base => ipcRenderer.invoke('extensions:rates',base),
  calculateRemaining: input => ipcRenderer.invoke('extensions:calculate',input),
  toggleBossKey: () => ipcRenderer.invoke('extensions:boss-toggle'),
  saveSearchHistory: value => ipcRenderer.invoke('parity:history',value),
  copyText: text => ipcRenderer.invoke('app:clipboard',text),
  checkUpdates: () => ipcRenderer.invoke('app:update-check'),
  onBossKey: callback => {const handler=(_event:Electron.IpcRendererEvent,visible:boolean)=>callback(visible);ipcRenderer.on('extensions:boss',handler);return ()=>ipcRenderer.removeListener('extensions:boss',handler);},
  onExtensionsChange: callback => {const handler=(_event:Electron.IpcRendererEvent,state:Parameters<typeof callback>[0])=>callback(state);ipcRenderer.on('extensions:change',handler);return ()=>ipcRenderer.removeListener('extensions:change',handler);},
  onOpenPost: callback => {const handler=(_event:Electron.IpcRendererEvent,post:Parameters<typeof callback>[0])=>callback(post);ipcRenderer.on('app:open-post',handler);return ()=>ipcRenderer.removeListener('app:open-post',handler);},
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  listPosts: request => ipcRenderer.invoke('forum:list', request),
  readThread: (post, page) => ipcRenderer.invoke('forum:thread', post, page),
  readUserProfiles: request => ipcRenderer.invoke('forum:profiles', request),
  openOfficial: url => ipcRenderer.invoke('forum:open', url),
  closeOfficial: () => ipcRenderer.invoke('forum:close'),
  reloadOfficial: () => ipcRenderer.invoke('forum:reload'),
  setOfficialBounds: bounds => ipcRenderer.invoke('forum:bounds', bounds),
  forumAction: (action,owner) => ipcRenderer.invoke('forum:action', action,owner),
  setBlockedUsers: ids => ipcRenderer.invoke('app:blocked-users', ids),
  loadAvatar: id => ipcRenderer.invoke('forum:avatar', id),
  openScriptSettings: () => ipcRenderer.invoke('script:settings'),
  openExternal: url => ipcRenderer.invoke('app:external', url),
  checkAccount: () => ipcRenderer.invoke('forum:account'),
  clearSession: () => ipcRenderer.invoke('forum:clear'),
  saveSettings: settings => ipcRenderer.invoke('app:settings', settings),
  saveWorkspace: workspace => ipcRenderer.invoke('app:workspace', workspace),
  windowAction: action => ipcRenderer.send('app:window', action),
  getWindowMaximized: () => ipcRenderer.invoke('app:window-maximized'),
  onWindowMaximizedChange: callback => {
    const handler = (_event: Electron.IpcRendererEvent, maximized: boolean) => callback(Boolean(maximized));
    ipcRenderer.on('app:window-maximized', handler);
    return () => ipcRenderer.removeListener('app:window-maximized', handler);
  },
  onNavigateBack: callback => {
    const handler = () => callback();
    ipcRenderer.on('app:navigate-back', handler);
    return () => ipcRenderer.removeListener('app:navigate-back', handler);
  },
  notifyInbox: delta => ipcRenderer.send('app:inbox-notify', delta),
  setUnreadBadge: count => ipcRenderer.send('app:unread-badge', count),
  onOpenInbox: callback => {
    const handler = (_event: Electron.IpcRendererEvent, category: unknown) => {
      if (category === 'messages' || category === 'mentions' || category === 'replies') callback(category);
    };
    ipcRenderer.on('app:open-inbox', handler);
    return () => ipcRenderer.removeListener('app:open-inbox', handler);
  },
  onPowerResume: callback => {
    const handler = () => callback();
    ipcRenderer.on('app:power-resume', handler);
    return () => ipcRenderer.removeListener('app:power-resume', handler);
  },
  onJumpAction: callback => {
    const handler = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (action === 'compose' || action === 'notifications' || action === 'settings') callback(action);
    };
    ipcRenderer.on('app:jump-action', handler);
    return () => ipcRenderer.removeListener('app:jump-action', handler);
  },
  onAccountChange: callback => {
    const handler = (_event: Electron.IpcRendererEvent, state: AccountState) => callback(state);
    ipcRenderer.on('forum:account-change', handler);
    return () => ipcRenderer.removeListener('forum:account-change', handler);
  },
  onOfficialChange: callback => {
    const handler = (_event: Electron.IpcRendererEvent, state: OfficialViewState) => callback(state);
    ipcRenderer.on('forum:view-change', handler);
    return () => ipcRenderer.removeListener('forum:view-change', handler);
  }
};
contextBridge.exposeInMainWorld('seekdesk', api);
