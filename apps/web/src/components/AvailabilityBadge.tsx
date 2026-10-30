'use client';
import { availabilityOf } from '@swarmplay/core';

const COLOR = {
  available: 'text-good',
  'backed-up': 'text-accent',
  'owner-offline': 'text-warn',
} as const;

/** Honest availability (Phase 6). `replicas` comes from real presence; the count hides on tiny networks. */
export function AvailabilityBadge({
  replicas,
  backedUp,
  networkSize,
}: {
  replicas: number;
  backedUp: boolean;
  networkSize: number;
}) {
  const a = availabilityOf({ replicas, backedUp, networkSize });
  return <span className={`text-xs ${COLOR[a.kind]}`}>● {a.label}</span>;
}
