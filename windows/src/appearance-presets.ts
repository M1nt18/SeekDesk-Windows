import type { ParitySettings } from '../shared/parity';
import { SIDEBAR_STANDARD } from '../shared/layout';

export const appearanceDefaults: ParitySettings = {
  brand: 'blue',
  readerGradient: true,
  sidebarWidth: SIDEBAR_STANDARD,
  listWidth: 370,
  listFontSize: 16,
  authorFontSize: 100,
  boardFontSize: 15,
  rankingFontSize: 14,
  nqScale: 100,
  tqScale: 100,
  sendShortcut: 'ctrl-enter',
  composerMode: 'split',
  notificationPolling: true,
  autoRefresh: true,
  autoLoadOlder: false,
};

export const palettes = [
  { id: 'blue', title: '原版钴蓝', color: '#5b8df3' },
  { id: 'teal', title: '海松青', color: '#42a8b2' },
  { id: 'green', title: '蕨叶绿', color: '#4fa97e' },
  { id: 'purple', title: '鸢尾紫', color: '#9a7de0' },
  { id: 'orange', title: '琥珀橙', color: '#df9753' },
  { id: 'red', title: '珊瑚红', color: '#db707d' },
] as const;
