import { PublishView } from '@/components/PublishView';

export const metadata = { title: 'Publish' };

export default function PublishPage() {
  return (
    <>
      <h1 className="mb-1 text-2xl font-semibold">Publish a channel</h1>
      <p className="text-muted mb-6 max-w-xl text-sm">
        Make your own signed catalog of music you are allowed to share, entirely in this browser.
        Nothing is uploaded: you get plain files to put on any web host. Listeners subscribe with
        your address and public key.
      </p>
      <PublishView />
    </>
  );
}
