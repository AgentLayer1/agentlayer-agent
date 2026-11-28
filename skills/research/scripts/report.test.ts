import { describe, expect, test } from 'bun:test';
import { CITE_HREF, buildPage, checkPage } from './report';

const META = '<script type="application/json" id="research-meta">{"question":"q","depth":"standard","date":"2026-11-29","queries":["q"]}</script>';

const page = (body: string, { style = 'html[data-theme="dark"] { --ink: #eee; }', head = '' } = {}): string =>
  `<!doctype html><html><head><title>t</title><style>${style}</style>${head}</head><body>${body}${META}</body></html>`;

const GOOD = page(
  '<h1>Answer</h1><p>Burj Khalifa is tallest <a class="cite" href="#s1">1</a>.</p>' +
    '<ol class="sources"><li id="s1" data-date="2026-01-02"><a href="https://example.com/tower">Tower facts</a></li></ol>'
);

describe('research page check', () => {
  test('a whole, cited, themed page with its meta passes', () => {
    expect(checkPage(GOOD)).toEqual([]);
  });

  test('anything that runs or loads from the web is refused', () => {
    const cases: [string, string][] = [
      [GOOD.replace('</body>', '<script>alert(1)</script></body>'), 'a <script> that runs'],
      [GOOD.replace('<p>', '<p onclick="x()">'), 'an on… event attribute'],
      [GOOD.replace('<p>', '<a href="jav&#97;script:x">x</a><p>'), 'a javascript: URL'],
      [GOOD.replace('<p>', '<img src="https://tracker.example/p.gif"><p>'), 'something loaded from the web'],
      [GOOD.replace('--ink: #eee;', '--ink: #eee; } @import url(https://fonts.example/x.css); a {'), 'something loaded from the web'],
      [GOOD.replace('<p>', '<iframe></iframe><p>'), 'a <iframe> tag'],
      [GOOD.replace('<title>', '<meta http-equiv="refresh" content="0;url=https://x.example"><title>'), 'a <meta http-equiv>']
    ];
    cases.forEach(([html, expected]) => {
      expect(checkPage(html).some((error) => error.startsWith(expected)), expected).toBe(true);
    });
  });

  test('a link to a source is fine; a cite that leads nowhere and a source never cited are not', () => {
    const html = page(
      '<h1>A</h1><p>x <a href="#s2">2</a></p><ol><li id="s1"><a href="https://a.example">a</a></li><li id="s3">no link</li></ol>'
    );
    expect(checkPage(html)).toEqual([
      'a cite points at #s2, which no source has',
      'source #s1 is never cited; cite it or drop it',
      'source #s3 is never cited; cite it or drop it',
      'source #s3 has no https link'
    ]);
  });

  test('a data attribute that looks like an id or a cite is neither', () => {
    expect(checkPage(GOOD.replace('<p>', '<p data-id="s9" data-href="#s8">'))).toEqual([]);
  });

  test('a page with no dark or light palette, or no meta, is refused', () => {
    expect(checkPage(GOOD.replace('html[data-theme="dark"]', 'body'))).toContain(
      'no palette keyed on html[data-theme="light"] / [data-theme="dark"]'
    );
    expect(checkPage(GOOD.replace(META, '')).some((error) => error.startsWith('no research-meta block'))).toBe(true);
    expect(checkPage(GOOD.replace('"queries":["q"]', '"x":1'))).toContain('research-meta lacks queries');
  });
});

describe('research page build', () => {
  test('adds the theme switch to the head and the kit before the body ends, and passes its own check', () => {
    const built = buildPage(GOOD);
    expect(built.indexOf('<!-- theme:start -->')).toBeLessThan(built.indexOf('</head>'));
    expect(built.indexOf('<!-- research-kit:start -->')).toBeLessThan(built.indexOf('</body>'));
    expect(built).not.toContain('<!-- diagram-viewer:start -->');
    expect(checkPage(built)).toEqual([]);
  });

  test("the kit's script parses and gives hover cards to source links only, not section links", () => {
    const kit = /<!-- research-kit:start -->[\s\S]*?<script>([\s\S]*?)<\/script>/.exec(buildPage(GOOD))?.[1] ?? '';
    expect(() => new Function(kit)).not.toThrow();
    expect(kit).toContain(`${CITE_HREF}.test(`);
    expect(['#s1', '#s12', '#summary', '#sources'].filter((href) => CITE_HREF.test(href))).toEqual(['#s1', '#s12']);
  });

  test('building twice leaves one of each block', () => {
    const twice = buildPage(buildPage(GOOD));
    expect(twice.split('<!-- theme:start -->').length - 1).toBe(1);
    expect(twice.split('<!-- research-kit:start -->').length - 1).toBe(1);
  });

  test('a page that draws a diagram gets the diagram viewer once, and still passes its check', () => {
    const html = GOOD.replace('<p>', '<pre class="diagram">graph LR; A--&gt;B</pre><p>');
    const twice = buildPage(buildPage(html));
    expect(twice.split('<!-- diagram-viewer:start -->').length - 1).toBe(1);
    expect(checkPage(twice)).toEqual([]);
  });
});
