'use client';
import { create } from 'zustand';
import type { PresenceInputs } from '@swarmplay/core';

/**
 * The browser-sampled facts that decide presence state and whether we may seed (plan.md section 6).
 * Updated by <PresenceBootstrap/> (Visibility API, online/offline, Network Information) and the
 * player (audio events); read by the presence client and the seeding controller.
 */
export const usePresenceInputs = create<PresenceInputs>(() => ({
  online: true,
  tabVisible: true,
  audioPlaying: false,
  seedingEnabled: true,
  saveData: false,
  underBandwidthCap: true,
}));

export const setPresenceInputs = (patch: Partial<PresenceInputs>) =>
  usePresenceInputs.setState(patch);
