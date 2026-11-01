import { WifiIcon } from '@/components/icons';
import { NearbyView } from '@/components/NearbyView';
import { PageShell } from '@/components/PageShell';

export const metadata = { title: 'Nearby' };

export default function NearbyPage() {
  return (
    <PageShell
      kind="Lobby"
      title="Nearby"
      tint="#0d7377"
      Icon={WifiIcon}
      meta="Share songs with everyone on the same wifi, and play what they share. No account, no upload, no hosting."
    >
      <NearbyView />
    </PageShell>
  );
}
