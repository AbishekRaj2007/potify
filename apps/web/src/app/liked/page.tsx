import { HeartIcon } from '@/components/icons';
import { LikedView } from '@/components/LikedView';
import { PageShell } from '@/components/PageShell';

export const metadata = { title: 'Liked songs' };

export default function LikedPage() {
  return (
    <PageShell
      kind="Library"
      title="Liked songs"
      tint="#fa243c"
      Icon={HeartIcon}
      meta="Songs you hearted. They shape your recommendations, and stay on this device."
    >
      <LikedView />
    </PageShell>
  );
}
