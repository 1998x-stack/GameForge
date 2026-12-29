'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

const key = 'gameforge-language';
export type Translate = (en: string, zh: string) => string;
const language = createContext<{ t: Translate; toggle: () => void }>({ t: en => en, toggle: () => {} });

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [chinese, setChinese] = useState(() => {
    try {
      const value = localStorage.getItem(key);
      if (value) return value === 'zh';
    } catch { /* private browsing */ }
    return /^zh/i.test(navigator.language);
  });
  useEffect(() => {
    document.documentElement.lang = chinese ? 'zh-CN' : 'en';
  }, [chinese]);
  function toggle() {
    setChinese(!chinese);
    try { localStorage.setItem(key, chinese ? 'en' : 'zh'); } catch { /* optional */ }
  }
  return <language.Provider value={{ t: (en, zh) => chinese ? zh : en, toggle }}>
    {children}
  </language.Provider>;
}

export function useLanguage() { return useContext(language).t; }

export function LanguageSwitch() {
  const { t, toggle } = useContext(language);
  return <button type="button" onClick={toggle} title={t('Switch language', '切换语言')} lang={t('zh-CN', 'en')}>
    {t('中文', 'EN')}
  </button>;
}
