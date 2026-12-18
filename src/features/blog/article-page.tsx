import Link from 'next/link';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import { notFound } from 'next/navigation';
import type { Locale } from '@/features/articles/types';
import { renderMarkdown } from '@/lib/markdown';
import { legacyArchiveHref } from './archive-params';
import { EditionNotice } from './edition-notice';
import { articleMetadata, languageTag } from './metadata';
import { PublicShell } from './public-shell';
import { getPublished, getPublicEditionStatus } from './queries';

export async function publishedArticleMetadata(locale: Locale, slug: string) {
  const article = await getPublished(locale, slug);
  return article ? articleMetadata(article, await getPublicEditionStatus(article)) : {};
}

export async function renderPublishedArticle(locale: Locale, slug: string) {
  const article = await getPublished(locale, slug);
  if (!article) notFound();
  const [body, status, uiLocale] = await Promise.all([
    renderMarkdown(article.body), getPublicEditionStatus(article), getInterfaceLocale(),
  ]);
  const uiLang = interfaceLanguageTag(uiLocale);
  return <PublicShell section="blog" article locale={uiLocale}>
    <article className="portfolio-reading portfolio-article" lang={languageTag(article.locale)}>
      <header>
        <time className="portfolio-date" dateTime={article.createdAt} lang={uiLang}>
          {new Date(article.createdAt).toLocaleDateString(uiLang, { dateStyle: 'long', timeZone: 'UTC' })}
        </time>
        <h1>{article.title}</h1>
        <EditionNotice article={article} locale={uiLocale} {...status} />
        {!!article.tags.length && <ul className="portfolio-tags">
          {article.tags.map((tag, index) => <li key={index}><Link href={legacyArchiveHref(tag)}>{tag}</Link></li>)}
        </ul>}
      </header>
      <div className="markdown" dangerouslySetInnerHTML={{ __html: body }} />
    </article>
  </PublicShell>;
}
