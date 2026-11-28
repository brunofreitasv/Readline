export type Locale = 'pt' | 'en';
export type Channel = 'blog' | 'linkedin' | 'substack';
export type Revision = {
  id: string;
  articleId: string;
  locale: Locale;
  title: string;
  slug: string;
  body: string;
  tags: string[];
  hash: string;
  sourcePtRevisionId: string | null;
  createdAt: string;
};
export type RevisionInput = Omit<Revision, 'id' | 'hash' | 'createdAt'>;
