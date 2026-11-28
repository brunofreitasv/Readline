import { notFound } from 'next/navigation';
import { BlogHeader } from '@/features/blog/header';
import { getSiteProfile } from '@/features/settings/service';
import '../../portfolio.css';

export const dynamic = 'force-dynamic';

export default async function About({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (locale !== 'pt' && locale !== 'en') notFound();
  const profile = await getSiteProfile();
  const bio = locale === 'pt' ? profile.bio_pt : profile.bio_en;
  return <main className="shell">
    <BlogHeader locale={locale} />
    <article className="prose">
      <h1>{locale === 'pt' ? 'Sobre' : 'About'}</h1>
      {bio ? <p className="profile-bio">{bio}</p> : <p>{locale === 'pt'
        ? 'Ensaios e notas sobre software, inteligência artificial e o trabalho de criar.'
        : 'Essays and notes on software, AI, and the work of building.'}</p>}
      {(profile.github_url || profile.linkedin_url) && <nav className="profile-links" aria-label={locale === 'pt' ? 'Perfis' : 'Profiles'}>
        {profile.github_url && <a href={profile.github_url} target="_blank" rel="noreferrer">GitHub<span aria-hidden="true"> ↗</span></a>}
        {profile.linkedin_url && <a href={profile.linkedin_url} target="_blank" rel="noreferrer">LinkedIn<span aria-hidden="true"> ↗</span></a>}
      </nav>}
    </article>
  </main>;
}

