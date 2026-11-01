import { SlidersIcon } from '@/components/icons';
import { PageShell } from '@/components/PageShell';
import { SettingsForm } from '@/components/SettingsForm';

export const metadata = { title: 'Settings' };

export default function SettingsPage() {
  return (
    <PageShell
      kind="Preferences"
      title="Settings"
      tint="#535353"
      Icon={SlidersIcon}
      meta="Everything is stored on this device."
    >
      <SettingsForm />
    </PageShell>
  );
}
