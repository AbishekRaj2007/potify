import { FormatProbe } from '@/components/FormatProbe';

export const metadata = { title: 'Audio format probe' };

/**
 * Spike B (plan.md Phase 0): open this page in Chrome, Firefox and Safari to see which audio
 * formats each can decode. The result informs the canonical-format decision in docs/decisions.md.
 */
export default function FormatSpike() {
  return (
    <>
      <h1 className="mb-1 text-2xl font-semibold">Audio format probe</h1>
      <p className="text-muted mb-5 max-w-xl text-sm">
        Spike B: which formats this browser can play. The canonical track format must work
        everywhere, because one format means one swarm.
      </p>
      <FormatProbe />
    </>
  );
}
