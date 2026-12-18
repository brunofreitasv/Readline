export type InterfaceLocale = 'pt' | 'en';

export function isInterfaceLocale(value: unknown): value is InterfaceLocale {
  return value === 'pt' || value === 'en';
}

export function interfaceLanguageTag(locale: InterfaceLocale): 'pt-BR' | 'en-US' {
  return locale === 'en' ? 'en-US' : 'pt-BR';
}
