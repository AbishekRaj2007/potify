import { StatsView } from '@/components/StatsView';

export const metadata = { title: 'Stats' };

export default function StatsPage() {
  return (
    <>
      <h1 className="mb-1 text-2xl font-semibold">Your stats</h1>
      <p className="text-muted mb-6 text-sm">
        Computed on this device from your own listening. Nothing is sent anywhere.
      </p>
      <StatsView />
    </>
  );
}
