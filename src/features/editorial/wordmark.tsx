import Link from 'next/link';

export function ReadlineWordmark({ href, current, title = 'readline' }: { href: string; current?: boolean; title?: string }) {
  return <Link className="portfolio-brand" href={href} aria-current={current ? 'page' : undefined}>
    {title}<span aria-hidden="true">.</span>
  </Link>;
}
