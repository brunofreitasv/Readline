import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Locale } from '@/features/articles/types';
import { listPublished } from '@/features/blog/queries';
import { BlogHeader } from '@/features/blog/header';
import { getSiteProfile } from '@/features/settings/service';
import '../portfolio.css';

export const dynamic = 'force-dynamic';
export default async function BlogHome({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<{ tag?: string }> }) {
  const { locale: value } = await params;
  if (value !== 'pt' && value !== 'en') notFound();
  const locale = value as Locale;
  const { tag } = await searchParams;
  const posts = await listPublished(locale, tag);
  const profile = await getSiteProfile();
  const pt = locale === 'pt';
  const projectTags = new Set(['projeto', 'projetos', 'project', 'projects', 'portfolio']);
  const projects = posts.filter((post) => post.tags.some((value) => projectTags.has(value.trim().toLocaleLowerCase())));
  const articles = posts.filter((post) => !projects.some((project) => project.id === post.id));
  const bio = pt ? profile.bio_pt : profile.bio_en;
  return <main className="shell">
    <BlogHeader locale={locale} />
    <section className="intro"><h1>{pt ? profile.title_pt : profile.title_en}</h1><p>{bio || (pt ? 'Ensaios e notas sobre software, inteligência artificial e o trabalho de criar.' : 'Essays and notes on software, artificial intelligence, and the work of building.')}</p><ProfileLinks locale={locale} github={profile.github_url} linkedin={profile.linkedin_url} /></section>
    {projects.length > 0 && <section className="selected-work" aria-labelledby="selected-work-title">
      <div className="section-heading"><h2 id="selected-work-title">{pt ? 'Projetos selecionados' : 'Selected projects'}</h2></div>
      <div className="project-grid">{projects.map((post) => <article className="project-card" key={post.id}>
        <p className="post-meta">{new Date(post.createdAt).toLocaleDateString(pt ? 'pt-BR' : 'en-US')}</p>
        <h3><Link href={pt ? `/pt/artigos/${post.slug}` : `/en/articles/${post.slug}`}>{post.title}</Link></h3>
        <p>{post.body.replace(/[#*`>\[\]()]/g, '').slice(0, 220)}</p>
        <div className="tags">{post.tags.filter((value) => !projectTags.has(value.trim().toLocaleLowerCase())).map((value) => <span key={value}>#{value}</span>)}</div>
      </article>)}</div>
    </section>}
    <section aria-label={pt ? 'Artigos publicados' : 'Published articles'} className="post-list"><div className="section-heading"><h2>{pt ? 'Artigos' : 'Articles'}</h2></div>{articles.length ? articles.map((post) => <article className="post-card" key={post.id}><p className="post-meta">{new Date(post.createdAt).toLocaleDateString(pt ? 'pt-BR' : 'en-US')}</p><h2><Link href={pt ? `/pt/artigos/${post.slug}` : `/en/articles/${post.slug}`}>{post.title}</Link></h2><p>{post.body.replace(/[#*`>\[\]()]/g, '').slice(0, 220)}</p><div className="tags">{post.tags.map((value) => <Link key={value} href={`/${locale}?tag=${encodeURIComponent(value)}`}>#{value}</Link>)}</div></article>) : <p className="empty">{posts.length ? (pt ? 'Nenhum artigo nesta seleção.' : 'No articles in this selection.') : (pt ? 'Novos textos aparecerão aqui.' : 'New writing will appear here.')}</p>}</section>
    <footer><a href={`/${locale}/rss.xml`}>RSS</a></footer>
  </main>;
}

function ProfileLinks({ locale, github, linkedin }: { locale: Locale; github: string; linkedin: string }) {
  const links = [
    github && { label: 'GitHub', href: github },
    linkedin && { label: 'LinkedIn', href: linkedin },
  ].filter((link): link is { label: string; href: string } => Boolean(link));
  if (!links.length) return null;
  return <nav className="profile-links" aria-label={locale === 'pt' ? 'Perfis' : 'Profile links'}>{links.map((link) => <a key={link.label} href={link.href} target="_blank" rel="noreferrer">{link.label}<span aria-hidden="true"> ↗</span></a>)}</nav>;
}
