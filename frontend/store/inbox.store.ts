import { create } from 'zustand';
import { api } from '@/lib/api';

interface InboxState {
  supportUnread: number;
  newsUnread: number;
  refresh: () => Promise<void>;
}

export const useInboxStore = create<InboxState>((set) => ({
  supportUnread: 0,
  newsUnread: 0,
  refresh: async () => {
    try {
      const data = await api.inbox.summary();
      set({ supportUnread: data.supportUnread, newsUnread: data.newsUnread });
    } catch {
      // значок не должен ронять кабинет, если сеть моргнула
    }
  },
}));

export function inboxUnreadTotal(state: { supportUnread: number; newsUnread: number }): number {
  return state.supportUnread + state.newsUnread;
}
