import type { InterfaceLocale } from '@/features/interface-language/locale';

const pt = {
  sections: { home: 'Início', blog: 'Artigos', projects: 'Projetos', about: 'Sobre', resume: 'Currículo' },
  navigation: 'Navegação principal',
  skip: 'Ir para o conteúdo',
  footer: 'Rodapé',
  rss: 'Feed RSS',
  newTab: 'Abre em uma nova aba',
  socials: 'Redes e feed',
  byline: (name: string) => `Escrito por ${name}.`,
  home: {
    eyebrow: 'Engenharia de software / Inteligência artificial',
    description: 'Como os sistemas inteligentes estão mudando a maneira de criar software.',
    featured: 'Ensaio em destaque', read: 'Ler ensaio', duration: 'min de leitura',
    latest: 'Publicações recentes', all: 'Todos os artigos',
    failed: 'Artigos temporariamente indisponíveis.', empty: 'Ainda não há artigos publicados.',
  },
  aboutPlaceholder: 'Ensaios e notas sobre software, inteligência artificial e o trabalho de criar.',
  archive: {
    pagination: 'Paginação', page: (number: number) => `Página ${number}`, previous: 'Anterior', next: 'Próxima',
    topic: 'Assunto', allTopics: 'Todos os assuntos', search: 'Buscar',
    retry: 'Tentar novamente', first: 'Primeira página', clear: 'Limpar filtros',
    blog: {
      search: 'Buscar artigos', failed: 'Os artigos estão temporariamente indisponíveis.',
      outOfRange: 'Não há artigos nesta página.', noMatches: 'Nenhum artigo corresponde aos filtros.',
      empty: 'Ainda não há artigos publicados.', other: 'Ver projetos',
    },
    projects: {
      search: 'Buscar projetos', failed: 'Os projetos estão temporariamente indisponíveis.',
      outOfRange: 'Não há projetos nesta página.', noMatches: 'Nenhum projeto corresponde aos filtros.',
      empty: 'Ainda não há projetos publicados.', other: 'Ver artigos',
    },
  },
  edition: {
    ambiguous: 'Identificação da edição original indisponível.',
    historical: 'Tradução histórica.', ai: 'Traduzida por IA.',
    original: 'Ler o original', missing: 'O original não está disponível.',
  },
  resume: {
    unavailable: 'O currículo ainda não está disponível.',
    experience: 'Experiência', education: 'Formação', skills: 'Competências', present: 'Atual',
  },
};

const en: typeof pt = {
  sections: { home: 'Home', blog: 'Articles', projects: 'Projects', about: 'About', resume: 'Résumé' },
  navigation: 'Main navigation',
  skip: 'Skip to content',
  footer: 'Footer',
  rss: 'RSS feed',
  newTab: 'Opens in a new tab',
  socials: 'Social links and feed',
  byline: (name) => `Written by ${name}.`,
  home: {
    eyebrow: 'Software engineering / Artificial intelligence',
    description: 'How intelligent systems are changing the way we build software.',
    featured: 'Featured essay', read: 'Read essay', duration: 'min read',
    latest: 'Recent posts', all: 'All articles',
    failed: 'Articles are temporarily unavailable.', empty: 'No articles have been published yet.',
  },
  aboutPlaceholder: 'Essays and notes on software, AI, and the work of building.',
  archive: {
    pagination: 'Pagination', page: (number) => `Page ${number}`, previous: 'Previous', next: 'Next',
    topic: 'Topic', allTopics: 'All topics', search: 'Search',
    retry: 'Try again', first: 'First page', clear: 'Clear filters',
    blog: {
      search: 'Search articles', failed: 'Articles are temporarily unavailable.',
      outOfRange: 'There are no articles on this page.', noMatches: 'No articles match these filters.',
      empty: 'No articles have been published yet.', other: 'View projects',
    },
    projects: {
      search: 'Search projects', failed: 'Projects are temporarily unavailable.',
      outOfRange: 'There are no projects on this page.', noMatches: 'No projects match these filters.',
      empty: 'No projects have been published yet.', other: 'View articles',
    },
  },
  edition: {
    ambiguous: 'The original edition could not be identified.',
    historical: 'Historical translation.', ai: 'Translated by AI.',
    original: 'Read the original', missing: 'The original is not available.',
  },
  resume: {
    unavailable: 'The résumé is not available yet.',
    experience: 'Experience', education: 'Education', skills: 'Skills', present: 'Present',
  },
};

export const publicCopy = { pt, en } satisfies Record<InterfaceLocale, typeof pt>;
