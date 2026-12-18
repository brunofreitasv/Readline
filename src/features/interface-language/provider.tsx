'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { InterfaceLocale } from './locale';

const InterfaceLocaleContext = createContext<InterfaceLocale>('pt');

export function InterfaceLocaleProvider({ locale, children }: { locale: InterfaceLocale; children: ReactNode }) {
  return <InterfaceLocaleContext.Provider value={locale}>{children}</InterfaceLocaleContext.Provider>;
}

export function useInterfaceLocale(): InterfaceLocale {
  return useContext(InterfaceLocaleContext);
}
