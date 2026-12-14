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
  const language = (await headers()).get('x-readline-language');
  const lang = language === 'en-US' ? 'en-US' : 'pt-BR';
  return <html lang={lang} suppressHydrationWarning>
    <head>
      <script dangerouslySetInnerHTML={{ __html: restoreTheme }} />
      <link rel="preload" href="/fonts/geist.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
    </head>
    <body>{children}</body>
  </html>;
}
