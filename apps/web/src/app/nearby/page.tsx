import { NearbyView } from '@/components/NearbyView';

export const metadata = { title: 'Nearby' };

export default function NearbyPage() {
  return (
    <>
      <h1 className="mb-1 text-2xl font-semibold">Nearby</h1>
      <p className="text-muted mb-6 max-w-xl text-sm">
        Share songs with everyone on the same wifi, and play what they share. No account, no upload,
        no hosting.
      </p>
      <NearbyView />
    </>
  );
}
