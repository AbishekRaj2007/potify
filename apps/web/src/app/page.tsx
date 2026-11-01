import { cookies } from 'next/headers';
import { HomeView } from '@/components/HomeView';
import { WelcomeCard } from '@/components/WelcomeCard';

export const metadata = { title: 'Home' };

export default async function HomePage() {
  // First-time visitors get the welcome card in the server-rendered HTML, so nothing is inserted (and shifted) later.
  const seenWelcome = (await cookies()).has('swarmplay_welcome');
  return (
    <>
      <WelcomeCard initialVisible={!seenWelcome} />
      <HomeView />
    </>
  );
}
