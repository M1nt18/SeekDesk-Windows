import type {ProAPI} from './pro';
import type {ParityAPI} from './parity';
import type {DesktopAPI} from './desktop';
import type {UserProfilesAPI} from './profiles';
import type {ReadingLibraryAPI} from './library';
export interface Post {
  id: string;
  url: string;
  title: string;
  author: string;
  category: string;
  published: string;
  summary: string;
  avatar?: string;
  replies?: number;
  readingRank?: number;
  authorId?: number;
  featured?: boolean;
}
export interface ListingRequest {
  category?: string;
  order?: 'postTime' | 'replyTime';
  page?: number;
}
export interface ListingResult {
  posts: Post[];
  source: 'web' | 'rss';
  fetchedAt: string;
  nextPage: number | null;
  notice?: string;
}
export interface Comment {
  id: string;
  author: string;
  avatar?: string;
  date: string;
  floor: string;
  html: string;
  authorId?: number;
  level?: number;
  role?: string;
  signature?: string;
  signatureHtml?: string;
  likes?: number;
  following?: boolean;
  chicken?: number;
  dislikes?: number;
  liked?: boolean;
  gaveChicken?: boolean;
  disliked?: boolean;
  isAuthor?: boolean;
  isOwn?: boolean;
  /** Official NodeSeek hot flag or its metadata badge, independent of chicken. */
  isHot?: boolean;
  /** The official configuration spells the pinned flag `pined`. */
  isPinned?: boolean;
  sourcePage?: number;
  actionUrl?: string;
}
export interface ThreadResult {
  id: string;
  url: string;
  title: string;
  comments: Comment[];
  source: 'web' | 'rss';
  notice?: string;
  page: number;
  nextPage: number | null;
  rootAuthorId?: number;
  category?: string;
  pages?: {number:number;url:string}[];
  totalPages?: number;
  replyRestriction?: string;
  accessStatus?: 'private';
}
export interface AccountState {
  status: 'unknown' | 'signed-out' | 'signed-in' | 'verification';
  name?: string;
  id?: number;
  avatar?: string;
  level?: number;
  coin?: number;
}
export interface OfficialViewState {
  visible: boolean;
  url: string;
  loading: boolean;
  purpose: 'login' | 'browse' | 'calculator';
  error?: string;
}
export interface OfficialViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Settings {
  theme: 'system' | 'light' | 'dark';
  fontSize: number;
  uiFontSize: number;
  nodeSeekPro: boolean;
  compact: boolean;
  restoreTabs: boolean;
  defaultSource: 'auto' | 'rss';
}
export interface SavedReadingAnchor {floor:string;page:number;offset:number;blockPath?:number[];blockOffset?:number;blockFingerprint?:string}
export interface SavedWorkspace {
  tabs: Post[];
  activeId: string | null;
  overviewOpen?: boolean;
  listHidden?: boolean;
  scrollPositions?: Record<string,number>;
  readingAnchors?: Record<string,SavedReadingAnchor>;
}
export type ForumActionRequest =
  | {kind:'reply';url:string;content:string;localDraft?:{content:string;imageWidths:Record<string,number>};quote?:{floor:string;author:string;text:string}}
  | {kind:'react';url:string;commentId:string;reaction:'like'|'dislike'|'chicken';approval?:'quote'|'free'|'paid'}
  | {kind:'follow';memberId:number;follow:boolean}
  | {kind:'block';memberId:number;block:boolean}
  | {kind:'message';memberId:number;content:string;markdown?:boolean};
export interface ForumActionResult {
  localWarning?:string;
  message: string;
  confirmation?: 'free' | 'paid';
  count?: number;
  coin?: number;
  destination?: {url:string;page:number;floor?:string};
}
export interface Bootstrap {
  settings: Settings;
  workspace: SavedWorkspace;
  account: AccountState;
  version: string;
  buildNumber?: string;
  storageWarning?: string;
  preferencesReadOnly?: boolean;
  official: OfficialViewState;
  blockedUsers: number[];
}
export interface SeekDeskAPI extends ParityAPI,DesktopAPI,UserProfilesAPI,ReadingLibraryAPI,ProAPI {
  bootstrap(): Promise<Bootstrap>;
  listPosts(request: ListingRequest): Promise<ListingResult>;
  readThread(post: Post, page?: number): Promise<ThreadResult>;
  openOfficial(url?: string): Promise<void>;
  closeOfficial(): Promise<void>;
  reloadOfficial(): Promise<void>;
  setOfficialBounds(bounds: OfficialViewBounds): Promise<void>;
  forumAction(action: ForumActionRequest,expectedOwner:number): Promise<ForumActionResult>;
  setBlockedUsers(ids: number[]): Promise<number[]>;
  loadAvatar(memberId: number): Promise<string | null>;
  openScriptSettings(): Promise<void>;
  openExternal(url: string): Promise<void>;
  checkAccount(): Promise<AccountState>;
  clearSession(): Promise<void>;
  saveSettings(settings: Settings): Promise<Settings>;
  saveWorkspace(workspace: SavedWorkspace): Promise<void>;
  windowAction(action: 'minimize' | 'maximize' | 'close'): void;
  getWindowMaximized?(): Promise<boolean>;
  onWindowMaximizedChange?(callback: (maximized: boolean) => void): () => void;
  onNavigateBack?(callback: () => void): () => void;
  notifyInbox?(delta: {messages: number; mentions: number; replies: number}): void;
  setUnreadBadge?(count: number): void;
  onOpenInbox?(callback: (category: 'messages' | 'mentions' | 'replies') => void): () => void;
  onPowerResume?(callback: () => void): () => void;
  onJumpAction?(callback: (action: 'compose' | 'notifications' | 'settings') => void): () => void;
  onAccountChange(callback: (account: AccountState) => void): () => void;
  onOfficialChange(callback: (state: OfficialViewState) => void): () => void;
}
declare global {
  interface Window { seekdesk: SeekDeskAPI; }
}
