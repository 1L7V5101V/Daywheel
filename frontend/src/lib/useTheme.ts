import { useEffect } from 'react';
import type { Theme } from '../api/types';
import { applyTheme } from './theme';

/** Keep an explicit theme stable; follow OS changes only in system mode. */
export function useTheme(theme: Theme | undefined) {
 useEffect(() => {
  if (theme === undefined) return;
  const update = () => applyTheme(theme);
  update();
  const media = matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
 }, [theme]);
}
