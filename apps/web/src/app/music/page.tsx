import { NoteIcon } from '@/components/icons';
import { MyMusicView } from '@/components/MyMusicView';
import { PageShell } from '@/components/PageShell';

export const metadata = { title: 'My music' };

export default function MyMusicPage() {
  return (
    <PageShell
      kind="Library"
      title="My music"
      tint="#1e5fbf"
      Icon={NoteIcon}
      meta="Your own music folder. It plays from this device and stays private until you choose to share songs."
    >
      <MyMusicView />
    </PageShell>
  );
}
