import { ChartIcon } from '@/components/icons';
import { PageShell } from '@/components/PageShell';
import { StatsView } from '@/components/StatsView';

export const metadata = { title: 'Stats' };

export default function StatsPage() {
  return (
    <PageShell
      kind="Library"
      title="Your stats"
      tint="#8e24aa"
      Icon={ChartIcon}
      meta="Computed on this device from your own listening. Nothing is sent anywhere."
    >
      <StatsView />
    </PageShell>
  );
}
