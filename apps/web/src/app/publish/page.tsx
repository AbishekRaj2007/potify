import { UploadIcon } from '@/components/icons';
import { PageShell } from '@/components/PageShell';
import { PublishView } from '@/components/PublishView';

export const metadata = { title: 'Publish' };

export default function PublishPage() {
  return (
    <PageShell
      kind="Channel"
      title="Publish"
      tint="#b5651d"
      Icon={UploadIcon}
      meta="Make your own signed catalog of music you are allowed to share, entirely in this browser. Listeners subscribe with your address and public key."
    >
      <PublishView />
    </PageShell>
  );
}
