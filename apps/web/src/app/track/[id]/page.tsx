import { TrackView } from '@/components/TrackView';

export const metadata = { title: 'Track' };

export default async function TrackPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // The id is a track's infohash (40 hex chars); anything else can't match a catalog entry.
  return <TrackView id={/^[0-9a-f]{40}$/.test(id) ? id : ''} />;
}
