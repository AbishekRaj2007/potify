import { HomeView } from '@/components/HomeView';
import { WelcomeCard } from '@/components/WelcomeCard';

export const metadata = { title: 'Home' };

export default function HomePage() {
  return (
    <>
      <WelcomeCard />
      <HomeView />
    </>
  );
}
