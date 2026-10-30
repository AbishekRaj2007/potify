'use client';
import { create } from 'zustand';

export interface Notice {
  id: string;
  kind: 'info' | 'success' | 'error';
  text: string;
}

interface NoticeState {
  notices: Notice[];
  push(kind: Notice['kind'], text: string): void;
  dismiss(id: string): void;
}

/** Small toast queue. */
export const useNotices = create<NoticeState>((set) => ({
  notices: [],
  push(kind, text) {
    const id = crypto.randomUUID();
    set((s) => ({ notices: [...s.notices.slice(-3), { id, kind, text }] }));
    setTimeout(() => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })), 8000);
  },
  dismiss(id) {
    set((s) => ({ notices: s.notices.filter((n) => n.id !== id) }));
  },
}));
