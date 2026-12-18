'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { studioCopy } from '@/features/interface-language/studio-copy';

const links = [
  { href: '/studio', key: 'articles' },
  { href: '/studio/resume', key: 'resume' },
  { href: '/studio/metrics', key: 'metrics' },
  { href: '/studio/settings', key: 'settings' },
] as const;

export function StudioNavigation() {
  const pathname = usePathname();
  const copy = studioCopy[useInterfaceLocale()];
  const articleSection = pathname.startsWith('/studio/articles/');

  return <nav className="studio-navigation" aria-label={copy.nav}>
    {links.map(({ href, key }) => <Link
      key={href}
      href={href}
      aria-current={pathname === href ? 'page' : href === '/studio' && articleSection ? 'location' : undefined}
    >{copy[key]}</Link>)}
  </nav>;
}
