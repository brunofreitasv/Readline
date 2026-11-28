import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = { title: { default: 'Caderno técnico', template: '%s · Caderno técnico' }, description: 'Ensaios sobre tecnologia, software e inteligência artificial.' };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="pt-BR"><body>{children}</body></html>;
}
