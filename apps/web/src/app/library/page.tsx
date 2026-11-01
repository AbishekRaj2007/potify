import { DownloadIcon } from '@/components/icons';
import { OfflineLibrary } from '@/components/OfflineLibrary';
import { PageShell } from '@/components/PageShell';

export const metadata = { title: 'Offline' };

export default function OfflinePage() {
  return (
    <PageShell
      kind="Library"
      title="Offline"
      tint="#4000f4"
      Icon={DownloadIcon}
      meta="Songs saved on this device. They play with no network."
    >
      <OfflineLibrary />
    </PageShell>
  );
}
