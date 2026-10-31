import { LibraryView } from '@/components/LibraryView';
import { WelcomeCard } from '@/components/WelcomeCard';

export const metadata = { title: 'Library' };

export default function LibraryPage() {
  return (
    <>
      <WelcomeCard />
      <LibraryView />
    </>
  );
}
