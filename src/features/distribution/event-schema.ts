import { z } from 'zod';

const publicArticlePaths = {
  pt: /^\/pt\/artigos\/[a-z0-9]+(?:-[a-z0-9]+)*$/,
  en: /^\/en\/articles\/[a-z0-9]+(?:-[a-z0-9]+)*$/,
} as const;
const publicAssetPath = /^\/(?:[a-z\d_-][a-z\d._-]*\/)*[a-z\d_-][a-z\d._-]*\.(?:avif|gif|jpe?g|png|webp)$/i;

type PublicationUrlPolicy = 'https' | 'draft' | 'live';

function parsePublicUrl(value: string, policy: PublicationUrlPolicy): URL | undefined {
  try {
    const url = new URL(value);
    // Compare the raw input so URL normalization cannot hide credentials, dot
    // segments, whitespace, fragments, or even an empty query.
    const host = url.hostname.replace(/\.$/, '');
    const exactLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    const loopback = exactLocal || host === 'localhost' || host.endsWith('.localhost')
      || /^127\./.test(host) || /^\[::ffff:7f[\da-f]{2}:/.test(host);
    const permitted = url.protocol === 'https:' ? policy !== 'live' || !loopback
      : policy === 'draft' && url.protocol === 'http:' && exactLocal;
    if (permitted && value === url.origin + url.pathname) return url;
  } catch {
    return undefined;
  }
}

export function parseExpectedOrigin(value: string, policy: PublicationUrlPolicy = 'https'): string {
  const url = parsePublicUrl(value.endsWith('/') ? value : value + '/', policy);
  if (!url || url.pathname !== '/') throw new Error('INVALID_PUBLICATION_SITE_ORIGIN');
  return url.origin;
}

/** Compose a native article URL without ever resolving an untrusted relative path. */
export function publicationCanonicalUrl(siteOrigin: string, locale: unknown, slug: string, policy: PublicationUrlPolicy = 'https'): string {
  const origin = parseExpectedOrigin(siteOrigin, policy);
  const path = locale === 'pt' ? '/pt/artigos/' + slug
    : locale === 'en' ? '/en/articles/' + slug : '';
  if ((locale !== 'pt' && locale !== 'en') || !publicArticlePaths[locale].test(path) || slug.length > 200) {
    throw new Error('INVALID_PUBLICATION_CANONICAL_URL');
  }
  return origin + path;
}

const publicationEventSchema = z.strictObject({
  schemaVersion: z.literal(1),
  eventId: z.uuid(),
  eventType: z.enum(['article.published', 'article.updated']),
  articleId: z.uuid(),
  publicationId: z.uuid(),
  revisionId: z.uuid(),
  publicationVersion: z.int().positive(),
  publishedAt: z.iso.datetime({ offset: true }),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  locale: z.enum(['pt', 'en']),
  // The pinned Zod string max counts code points like PostgreSQL length().
  // SQL trim() removes only ASCII spaces, and tags are copied verbatim.
  title: z.string().max(1_000).refine((title) => /[^ ]/u.test(title)),
  bodyMarkdown: z.string().max(100_000),
  tags: z.array(z.string()).max(100),
  canonicalUrl: z.string(),
  imageUrl: z.string().max(2_048).nullable(),
});

export type PublicationEvent = z.infer<typeof publicationEventSchema>;

// Pass the configured origin at trust boundaries. Without one, this checks only
// the shape of the URL and that an optional image shares its origin.
export function parsePublicationEvent(input: unknown, expectedSiteOrigin?: string, policy: PublicationUrlPolicy = 'https'): PublicationEvent {
  const event = publicationEventSchema.parse(input);
  const expectedOrigin = expectedSiteOrigin !== undefined ? parseExpectedOrigin(expectedSiteOrigin, policy) : undefined;
  const canonical = parsePublicUrl(event.canonicalUrl, policy);
  if (!canonical || (expectedOrigin !== undefined && canonical.origin !== expectedOrigin)
    || !publicArticlePaths[event.locale].test(canonical.pathname)
    || canonical.pathname.split('/').at(-1)!.length > 200) {
    throw new Error('INVALID_PUBLICATION_CANONICAL_URL');
  }
  if (event.imageUrl !== null) {
    const image = parsePublicUrl(event.imageUrl, policy);
    if (!image || image.origin !== canonical.origin || !publicAssetPath.test(image.pathname)) {
      throw new Error('INVALID_PUBLICATION_IMAGE_URL');
    }
  }
  return event;
}
