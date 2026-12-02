import { describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOLDERS } from '@/config';
import {
  DIAGRAM_TEMPLATES,
  DIAGRAM_VIEWER_BLOCK,
  MERMAID_MODULE,
  diagramViewerBlockOf,
  withDiagramViewerBlock
} from './diagram-viewer';

describe('diagram viewer block', () => {
  test.each([...DIAGRAM_TEMPLATES])('%s carries the current block in <head>', (relative) => {
    const html = readFileSync(join(FOLDERS.ROOT, relative), 'utf-8');
    const head = html.slice(0, html.indexOf('</head>'));
    expect(diagramViewerBlockOf(head), 'run: bun src/shared/diagram-viewer.ts sync').toBe(DIAGRAM_VIEWER_BLOCK);
  });

  test.each([...DIAGRAM_TEMPLATES])('%s draws with the pinned Mermaid', (relative) => {
    expect(readFileSync(join(FOLDERS.ROOT, relative), 'utf-8')).toContain(MERMAID_MODULE);
  });

  test('the pinned Mermaid is the version the parse check runs', () => {
    const installed = JSON.parse(readFileSync(join(FOLDERS.ROOT, 'node_modules', 'mermaid', 'package.json'), 'utf-8')).version;
    expect(MERMAID_MODULE).toContain(`/mermaid@${installed}/`);
  });

  test('a sync replaces a stale block and leaves the rest of the page alone', () => {
    const page = '<head>\n<!-- diagram-viewer:start -->old<!-- diagram-viewer:end -->\n</head><body>$& $1</body>';
    expect(withDiagramViewerBlock(page)).toBe(`<head>\n${DIAGRAM_VIEWER_BLOCK}\n</head><body>$& $1</body>`);
  });
});

const DRAWN = '<svg viewBox="0 0 800 400"><g><text>drawn</text></g></svg>';

const page = async (body: string) => {
  const copied: string[] = [];
  const dom = new JSDOM(`<!doctype html><html><head>${DIAGRAM_VIEWER_BLOCK}</head><body>${body}</body></html>`, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse: (window) => {
      // jsdom has no modal dialogs; this marks the dialog open the way a browser would.
      window.HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      };
      window.HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
        this.removeAttribute('open');
        this.dispatchEvent(new window.Event('close'));
      };
      Object.defineProperty(window.navigator, 'clipboard', {
        value: { writeText: (text: string) => Promise.resolve(copied.push(text)) }
      });
    }
  });
  const { document } = dom.window;
  if (document.readyState === 'loading') {
    await new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve));
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { copied, document, settle };
};

describe('diagram viewer', () => {
  test('a drawn diagram gets one expand button, an undrawn one gets none', async () => {
    const { document } = await page(`<div class="diagram" id="drawn">${DRAWN}</div><pre class="diagram" id="source">flowchart LR\n  A --> B</pre>`);
    expect(document.querySelectorAll('#drawn > .dv-open')).toHaveLength(1);
    expect(document.querySelectorAll('#source > .dv-open')).toHaveLength(0);
  });

  test('a redraw that replaces the diagram gets its button back', async () => {
    const { document, settle } = await page('<div class="diagram" id="box">flowchart LR</div>');
    const box = document.getElementById('box');
    if (!box) {
      throw new Error('no box');
    }
    box.innerHTML = DRAWN;
    await settle();
    expect(box.querySelectorAll(':scope > .dv-open')).toHaveLength(1);
    box.innerHTML = DRAWN;
    await settle();
    expect(box.querySelectorAll(':scope > .dv-open')).toHaveLength(1);
  });

  test('the button opens the diagram in a titled viewer, and closing empties it', async () => {
    const { document } = await page(`<section><h2>Architecture</h2><div class="diagram">${DRAWN}</div></section>`);
    document.querySelector<HTMLButtonElement>('.dv-open')?.click();
    const dialog = document.querySelector('dialog.dv');
    expect(dialog?.hasAttribute('open')).toBe(true);
    expect(document.querySelector('.dv-title')?.textContent).toBe('Architecture');
    expect(document.querySelector('.dv-stage > svg text')?.textContent).toBe('drawn');
    document.querySelector<HTMLButtonElement>('.dv-bar button[aria-label="Close (Esc)"]')?.click();
    expect(dialog?.hasAttribute('open')).toBe(false);
    expect(document.querySelector('.dv-stage')?.children).toHaveLength(0);
  });

  test('Copy puts the source on the clipboard as a fenced mermaid block', async () => {
    const { copied, document, settle } = await page(`<div class="diagram" data-source="\nflowchart LR\n  A --> B\n">${DRAWN}</div>`);
    document.querySelector<HTMLButtonElement>('.dv-open')?.click();
    const copy = document.querySelector<HTMLButtonElement>('.dv-bar button[aria-label="Copy Mermaid source"]');
    expect(copy?.hidden).toBe(false);
    copy?.click();
    await settle();
    expect(copied).toEqual(['```mermaid\nflowchart LR\n  A --> B\n```\n']);
    expect(copy?.textContent).toBe('Copied');
  });

  test('a label too faint on its node fill turns dark, and a readable one is left alone', async () => {
    const node = (id: string, fill: string, ink: string) =>
      `<g class="node" id="${id}"><rect style="fill: ${fill}"></rect><g class="label"><foreignObject><div><span class="nodeLabel"><p style="color: ${ink}">${id}</p></span></div></foreignObject></g></g>`;
    const { document } = await page(
      `<div class="diagram"><svg viewBox="0 0 800 400">${node('pale', 'rgb(248, 232, 200)', 'rgb(236, 233, 245)')}${node('dark', 'rgb(27, 26, 46)', 'rgb(236, 233, 245)')}${node('set', 'rgb(248, 232, 200)', 'rgb(122, 59, 0)')}</svg></div>`
    );
    const ink = (id: string) => document.querySelector<HTMLElement>(`#${id} p`)?.style.color;
    expect(ink('pale')).toBe('rgb(17, 17, 17)');
    expect(ink('dark')).toBe('rgb(236, 233, 245)');
    expect(ink('set')).toBe('rgb(122, 59, 0)');
  });

  test('a diagram with no source shows no Copy button', async () => {
    const { document } = await page(`<div class="diagram">${DRAWN}</div>`);
    document.querySelector<HTMLButtonElement>('.dv-open')?.click();
    expect(document.querySelector<HTMLButtonElement>('.dv-bar button[aria-label="Copy Mermaid source"]')?.hidden).toBe(true);
  });
});
