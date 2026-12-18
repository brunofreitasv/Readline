import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import { InterfaceLocaleProvider } from '@/features/interface-language/provider';
import { studioCopy } from '@/features/interface-language/studio-copy';
import './globals.css';
import './editorial-theme.css';
import './studio-ui.css';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: { default: 'Readline', template: '%s · Readline' },
    description: studioCopy[await getInterfaceLocale()].baseDescription,
  };
}

const restoreTheme = "try{var t=localStorage.getItem('readline-editorial-theme');if(t==='dark'||t==='light')document.documentElement.dataset.editorialTheme=t}catch{}";

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const [requestHeaders, locale] = await Promise.all([headers(), getInterfaceLocale()]);
  const nonce = requestHeaders.get('x-nonce') ?? undefined;
  return <html lang={interfaceLanguageTag(locale)} suppressHydrationWarning>
    <head>
      <script nonce={nonce} dangerouslySetInnerHTML={{ __html: restoreTheme }} />
      <link rel="preload" href="/fonts/geist.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
    </head>
    <body><InterfaceLocaleProvider locale={locale}>{children}</InterfaceLocaleProvider></body>
  </html>;
}
