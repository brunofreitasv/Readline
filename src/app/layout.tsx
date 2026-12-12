import type { Metadata } from 'next';
import { headers } from 'next/headers';
import './globals.css';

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
      {language && <script dangerouslySetInnerHTML={{ __html: restoreTheme }} />}
      <link rel="preload" href={language ? '/fonts/geist.woff2' : '/fonts/dm-sans.woff2'} as="font" type="font/woff2" crossOrigin="anonymous" />
    </head>
    <body>{children}</body>
  </html>;
}
