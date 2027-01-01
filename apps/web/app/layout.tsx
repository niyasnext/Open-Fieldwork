import type { Metadata } from 'next';
import './globals.css';
import '@/components/navigation.css';
import '@/components/settings.css';
import '@/components/reminders/reminders.css';
import '@/components/invoicing/invoicing.css';
import '@/components/lists.css';
import '@/components/home.css';

export const metadata: Metadata = {
  title: 'Open Fieldwork · Service management',
  description: 'A clear view of your work, your people, and your business.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
