import { DownloadView } from '@/components/DownloadView';
import { DownloadIcon } from '@/components/icons';
import { PageShell } from '@/components/PageShell';

export const metadata = { title: 'Get the Android app' };

export default function DownloadPage() {
  return (
    <PageShell
      kind="Android"
      title="Get the app"
      tint="#3ddc84"
      Icon={DownloadIcon}
      meta="Swarmplay for Android: the same music, Nearby sharing and no account. Installed straight from this site."
    >
      <DownloadView />
    </PageShell>
  );
}
