import React, { createContext, useContext, useEffect, useLayoutEffect, useState } from 'react';
import { api } from '@/lib/api';

export type Theme = 'system' | 'light' | 'dark';
interface ThemeContextType {
  theme: Theme;
  dark: boolean;
  setTheme: (value: Theme) => void;
}
const ThemeContext = createContext<ThemeContextType>({ theme: 'system', dark: false, setTheme: () => {} });
export function useTheme() {
  return useContext(ThemeContext);
}

const query = window.matchMedia('(prefers-color-scheme: dark)');
export default function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem('theme') as Theme) || 'system');
  const [system, setSystem] = useState(query.matches);
  useEffect(() => {
    const handler = () => setSystem(query.matches);
    query.addListener(handler);
    return () => query.removeListener(handler);
  }, []);
  const dark = theme === 'dark' || (theme === 'system' && system);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('theme', theme);
    if (window.Lingganji) void api('theme', { dark }).catch(() => {});
  }, [theme, dark]);
  return <ThemeContext.Provider value={{ theme, dark, setTheme }}>{children}</ThemeContext.Provider>;
}
