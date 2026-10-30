import { SettingsForm } from '@/components/SettingsForm';

export const metadata = { title: 'Settings' };

export default function SettingsPage() {
  return (
    <>
      <h1 className="mb-1 text-2xl font-semibold">Settings</h1>
      <p className="text-muted mb-6 text-sm">Everything is stored on this device.</p>
      <SettingsForm />
    </>
  );
}
