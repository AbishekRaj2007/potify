import { create } from 'zustand';

/** Short notices at the bottom of the screen (the web's Toasts): one at a time, gone after a few seconds. */
type Kind = 'info' | 'success' | 'error';

interface ToastState {
  message: string | null;
  kind: Kind;
  show(message: string, kind?: Kind): void;
}

let timer: ReturnType<typeof setTimeout> | null = null;

export const useToast = create<ToastState>((set) => ({
  message: null,
  kind: 'info',
  show(message, kind = 'info') {
    if (timer) clearTimeout(timer);
    set({ message, kind });
    timer = setTimeout(() => set({ message: null }), kind === 'error' ? 6000 : 3500);
  },
}));
