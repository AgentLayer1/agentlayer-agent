import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOLDERS } from '@/config';
import { PROJECT_PAGES } from '@/shared/house';

const HOUSE_PAGES = ['src/status/dashboard.html', ...PROJECT_PAGES];

const styleOf = (relative: string): string => {
  const html = readFileSync(join(FOLDERS.ROOT, relative), 'utf-8');
  return html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
};

describe('pages in the house style', () => {
  test.each(HOUSE_PAGES)('%s takes the house style first and keeps no palette of its own', (relative) => {
    const style = styleOf(relative);
    expect(style.startsWith('<style>\n{{HOUSE}}\n')).toBe(true);
    expect(style).not.toMatch(/:root\s*\{|\[data-theme="(light|dark)"\]\s*\{|--bg\s*:/);
  });

  test.each([...PROJECT_PAGES])('%s carries the banner, the home row back and the theme switch', (relative) => {
    const html = readFileSync(join(FOLDERS.ROOT, relative), 'utf-8');
    ['{{THEME}}', '{{BANNER}}', '{{HOME}}', 'id="theme-slot"'].forEach((slot) => expect(html).toContain(slot));
  });
});
