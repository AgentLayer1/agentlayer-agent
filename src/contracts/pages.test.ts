import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOLDERS } from '@/config';
import { HOUSE_CSS } from '@/shared/house';

// Project-page templates built on the house style; a new project page joins this list.
const PROJECT_PAGES = ['skills/finances/references/dashboard.html'];
const HOUSE_PAGES = ['src/status/dashboard.html', ...PROJECT_PAGES];

const read = (relative: string): string => readFileSync(join(FOLDERS.ROOT, relative), 'utf-8');
const styleOf = (html: string): string => html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
const selectors = (css: string): string[] =>
  [
    ...css
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\{\{\w+\}\}/g, '')
      .matchAll(/([^{}]+)\{[^{}]*\}/g)
  ].flatMap(([, list = '']) => list.split(',').map((selector) => selector.trim().replace(/\s+/g, ' ')));
const houseSelectors = new Set(selectors(HOUSE_CSS));

describe('pages in the house style', () => {
  test.each(HOUSE_PAGES)('%s takes the house style first and keeps no palette of its own', (relative) => {
    const style = styleOf(read(relative));
    expect(style.startsWith('<style>\n{{HOUSE}}\n')).toBe(true);
    expect(style).not.toMatch(/:root\s*\{|\[data-theme="(light|dark)"\]\s*\{|--bg\s*:/);
  });

  test.each(HOUSE_PAGES)('%s adds its own rules and restyles none of the house ones', (relative) => {
    expect(selectors(styleOf(read(relative))).filter((selector) => houseSelectors.has(selector))).toEqual([]);
  });

  test('the attention page takes the house palette and keeps none of its own', () => {
    const style = styleOf(read('src/status/attention.html'));
    expect(style.startsWith('<style>\n{{HOUSE_TOKENS}}\n')).toBe(true);
    expect(style).not.toMatch(/:root\s*\{|\[data-theme="(light|dark)"\]\s*\{|--bg\s*:/);
  });

  test.each(PROJECT_PAGES)('%s carries the banner, the home row back and the theme switch', (relative) => {
    const html = read(relative);
    ['{{THEME}}', '{{BANNER}}', '{{HOME}}', 'id="theme-slot"'].forEach((slot) => expect(html).toContain(slot));
  });
});
