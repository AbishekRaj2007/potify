import { OfflineLibrary } from '@/components/OfflineLibrary';

export const metadata = { title: 'Offline library' };

export default function OfflinePage() {
  return (
    <>
      <h1 className="mb-1 text-2xl font-semibold">Offline library</h1>
      <p className="text-muted mb-5 text-sm">
        Songs saved on this device. They play with no network.
      </p>
      <OfflineLibrary />
    </>
  );
}
