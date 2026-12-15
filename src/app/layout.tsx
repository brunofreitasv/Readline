import type { Metadata } from 'next';
import { headers } from 'next/headers';
import './globals.css';
import './editorial-theme.css';
import './studio-ui.css';

export const metadata: Metadata = {
  title: { default: 'Readline', template: '%s · Readline' },
  description: 'Publicação independente sobre software, inteligência e engenharia.',
};

const restoreTheme = "try{var t=localStorage.getItem('readline-editorial-theme');if(t==='dark'||t==='light')document.documentElement.dataset.editorialTheme=t}catch{}";

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const requestHeaders = await headers();
  const nonce = requestHeaders.get('x-nonce') ?? undefined;
  return <html lang="pt-BR" suppressHydrationWarning>
    <head>
      <script nonce={nonce} dangerouslySetInnerHTML={{ __html: restoreTheme }} />
      <link rel="preload" href="/fonts/geist.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
    </head>
    <body>{children}</body>
  </html>;
}
