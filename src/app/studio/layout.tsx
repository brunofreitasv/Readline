import Link from 'next/link';
import type { ReactNode } from 'react';
import { ThemeToggle } from '@/features/editorial/theme-toggle';
import { ReadlineWordmark } from '@/features/editorial/wordmark';
import { StudioNavigation } from './navigation';

export const dynamic = 'force-dynamic';

export default function StudioLayout({ children }: { children: ReactNode }) {
  return <div className="studio-surface">
    <a className="studio-skip" href="#studio-content">Pular para o conteúdo</a>
    <header className="studio-header">
      <div className="studio-header-inner">
        <div className="studio-identity">
          <ReadlineWordmark href="/studio" />
          <Link className="studio-publication-link" href="/pt">Ver publicação</Link>
        </div>
        <StudioNavigation />
        <ThemeToggle locale="pt" />
      </div>
    </header>
    {children}
  </div>;
}
