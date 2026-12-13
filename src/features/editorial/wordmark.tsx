import Link from 'next/link';

export function ReadlineWordmark({ href, current }: { href: string; current?: boolean }) {
  return <Link className="portfolio-brand" href={href} aria-current={current ? 'page' : undefined}>
    readline<span aria-hidden="true">.</span>
  </Link>;
}
