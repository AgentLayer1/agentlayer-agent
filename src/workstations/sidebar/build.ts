import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGE = fileURLToPath(new URL('./page/', import.meta.url));

// A source file can't end the tag it's inlined into: `</script` inside a script, or `</style` inside a style.
const inline = (text: string, tag: 'script' | 'style'): string => text.replace(new RegExp(`</${tag}`, 'gi'), `<\\/${tag}`);

/** page/sidebar.html with its stylesheet and scripts written into it: the one file a home gets. */
export const buildSidebarPage = (): string =>
  readFileSync(join(PAGE, 'sidebar.html'), 'utf8')
    .replace(/<link rel="stylesheet" href="([\w.-]+)">/g, (_, file: string) =>
      `<style>\n${inline(readFileSync(join(PAGE, file), 'utf8'), 'style')}</style>`)
    .replace(/<script src="([\w.-]+)"><\/script>/g, (_, file: string) =>
      `<script>\n${inline(readFileSync(join(PAGE, file), 'utf8'), 'script')}</script>`);
