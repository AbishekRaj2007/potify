'use client';
import { create } from 'zustand';
import { queue as q, sleepOff, type CatalogTrack, type SleepTimer } from '@swarmplay/core';

export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export interface PlayerState {
  /** Known tracks by id: the queue stores ids only. */
  tracks: Record<string, CatalogTrack>;
  queue: q.QueueState;
  status: PlayerStatus;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  error: string | null;
  transport: 'cache' | 'rtc' | 'swarm' | 'http' | null;
  queueOpen: boolean;
  /** Not persisted: a reload stops the audio anyway, so a timer surviving it would only surprise. */
  sleep: SleepTimer;
}

export const usePlayer = create<PlayerState>(() => ({
  tracks: {},
  queue: q.emptyQueue(),
  status: 'idle',
  currentTime: 0,
  duration: 0,
  volume: 0.9,
  muted: false,
  error: null,
  transport: null,
  queueOpen: false,
  sleep: sleepOff(),
}));

export const currentTrack = (s: PlayerState): CatalogTrack | null => {
  const id = q.currentId(s.queue);
  return id ? (s.tracks[id] ?? null) : null;
};
export const nextTrack = (s: PlayerState): CatalogTrack | null => {
  const id = q.peekNext(s.queue);
  return id ? (s.tracks[id] ?? null) : null;
};

export const patchPlayer = (p: Partial<PlayerState>) => usePlayer.setState(p);
