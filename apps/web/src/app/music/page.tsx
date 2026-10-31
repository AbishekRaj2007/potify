import { MyMusicView } from '@/components/MyMusicView';

export const metadata = { title: 'My music' };

export default function MyMusicPage() {
  return (
    <>
      <h1 className="mb-1 text-2xl font-semibold">My music</h1>
      <p className="text-muted mb-6 max-w-xl text-sm">
        Your own music folder. It plays from this device and stays private until you choose to share
        songs.
      </p>
      <MyMusicView />
    </>
  );
}
