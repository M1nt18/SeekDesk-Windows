import type {UnreadCounts} from './parity';

export interface UnreadPollContext {
  inInbox: boolean;
  focused: boolean;
  visible: boolean;
  failures: number;
}

export interface ConversationPollContext {
  focused: boolean;
  visible: boolean;
  failures: number;
}

export function nextUnreadPollDelayMs({inInbox, focused, visible, failures}: UnreadPollContext): number {
  if (failures > 0) {
    return Math.min(120_000, 30_000 * Math.pow(2, Math.min(failures - 1, 2)));
  }
  if (!visible || !focused) return 30_000;
  return inInbox ? 8_000 : 15_000;
}

export function nextConversationPollDelayMs({focused, visible, failures}: ConversationPollContext): number | null {
  if (!visible || !focused) return null;
  if (failures > 0) {
    return Math.min(60_000, 15_000 * Math.pow(2, Math.min(failures - 1, 2)));
  }
  return 5_000;
}

export function unreadDelta(previous: UnreadCounts | null, next: UnreadCounts): UnreadCounts {
  if (!previous) return {mentions: 0, replies: 0, messages: 0};
  return {
    mentions: Math.max(0, next.mentions - previous.mentions),
    replies: Math.max(0, next.replies - previous.replies),
    messages: Math.max(0, next.messages - previous.messages),
  };
}
