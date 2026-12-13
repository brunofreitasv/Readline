'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const links = [
  { href: '/studio', label: 'Artigos' },
  { href: '/studio/resume', label: 'Currículo' },
  { href: '/studio/metrics', label: 'Métricas' },
  { href: '/studio/settings', label: 'Configurações' },
];

export function StudioNavigation() {
  const pathname = usePathname();
  const articleSection = pathname.startsWith('/studio/articles/') || pathname.startsWith('/studio/distribution/');

  return <nav className="studio-navigation" aria-label="Navegação do estúdio">
    {links.map(({ href, label }) => <Link
      key={href}
      href={href}
      aria-current={pathname === href ? 'page' : href === '/studio' && articleSection ? 'location' : undefined}
    >{label}</Link>)}
  </nav>;
}
