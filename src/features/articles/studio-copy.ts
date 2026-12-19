import type { InterfaceLocale } from '@/features/interface-language/locale';

const pt = {
  heading: "Artigos",
  create: "Novo artigo",
  untitled: "Sem título",
  updated: "Atualizado em",
  empty: "Você ainda não criou artigos.",
  archiveFailed: "Não foi possível carregar o arquivo de edições publicadas.",
  archiveHeadline: "Edições publicadas anteriores (privado)",
  archiveInfo: "Consulte e copie o conteúdo exato que já esteve no site. Estas cópias não podem ser republicadas por aqui.",
  archiveFallback: "Cópia original (dados do arquivo)",
  aiTranslation: "Traduzida por IA",
  legacyEdition: "Edição legada",
  originallyPublished: "Publicada originalmente em",
  statusDraft: "Rascunho",
  statusPublished: "Publicado",
  statusChanged: "Alterações não publicadas",
  statusReviewing: "Em revisão",
};

const en: typeof pt = {
  heading: "Articles",
  create: "New article",
  untitled: "Untitled",
  updated: "Updated on",
  empty: "You haven’t created any articles yet.",
  archiveFailed: "Could not load the archive of published editions.",
  archiveHeadline: "Previous published editions (private)",
  archiveInfo: "View and copy the exact content previously published on the site. You cannot republish these copies here.",
  archiveFallback: "Original copy (archive data)",
  aiTranslation: "AI-translated",
  legacyEdition: "Legacy edition",
  originallyPublished: "Originally published on",
  statusDraft: "Draft",
  statusPublished: "Published",
  statusChanged: "Unpublished changes",
  statusReviewing: "In review",
};

export const copy: Record<InterfaceLocale, typeof pt> = { pt, en };
