import { describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { buildPage, checkPage } from './report';

const META = '<script type="application/json" id="research-meta">{"question":"q","depth":"standard","date":"2026-11-29","queries":["q"]}</script>';

const page = (body: string, { style = 'html[data-theme="light"] { --ink: #111; } html[data-theme="dark"] { --ink: #eee; }', head = '' } = {}): string =>
  `<!doctype html><html><head><title>t</title><style>${style}</style>${head}</head><body>${body}${META}</body></html>`;

const GOOD = page(
  '<h1>Answer</h1><nav class="toc"><a href="#summary">Summary</a></nav>' +
    '<section id="summary"><p>Burj Khalifa is tallest <a class="cite" href="#s1">1</a>.</p></section>' +
    '<ol class="sources"><li id="s1" data-date="2026-01-02" data-quote="828 metres"><a href="https://example.com/tower">Tower facts</a></li></ol>'
);

const errorsStartingWith = async (html: string, start: string): Promise<boolean> =>
  (await checkPage(html)).some((error) => error.startsWith(start));

describe('research page check', () => {
  test('a whole, cited, themed page with its meta passes', async () => {
    expect(await checkPage(GOOD)).toEqual([]);
  });

  test.each([
    ['a <script> that runs', GOOD.replace('</body>', '<script>alert(1)</script></body>')],
    ['an on… event attribute', GOOD.replace('<p>', '<p onclick="x()">')],
    ['a javascript: URL', GOOD.replace('<p>', '<a href="jav&#97;script:x">x</a><p>')],
    ['something loaded from the web', GOOD.replace('<p>', '<img src="https://tracker.example/p.gif"><p>')],
    ['something loaded from the web', GOOD.replace('--ink: #eee;', '--ink: #eee; } @import url(https://fonts.example/x.css); a {')],
    ['a <iframe> element', GOOD.replace('<p>', '<iframe></iframe><p>')],
    ['a <meta http-equiv>', GOOD.replace('<title>', '<meta http-equiv="refresh" content="0;url=https://x.example"><title>')]
  ])('refuses %s', async (expected, html) => {
    expect(await errorsStartingWith(html, expected)).toBe(true);
  });

  // Spellings a browser accepts that a pattern over the source text did not.
  test.each([
    ['a script whose first type runs', '<script type="module" type="application/json">x</script>', 'a <script> that runs'],
    ['a script with no type, the JSON type only quoted', `<script data-x='type="application/json"'>x</script>`, 'a <script> that runs'],
    ['a handler after a quoted >', '<img src="x.png" title=">" onerror="void 0">', 'an on… event attribute'],
    ['a javascript link after a quoted >', '<a title=">" href="javascript:void 0">x</a>', 'a javascript: URL'],
    ['an entity-quoted CSS url', '<p style="background:url(&quot;//x.example/p&quot;)">x</p>', 'something loaded from the web'],
    ['a remote second srcset candidate', '<img srcset="a.png 1x, //x.example/b.png 2x">', 'something loaded from the web'],
    ['a scheme without slashes', '<img src="https:x.example/p">', 'something loaded from the web'],
    ['an entity-encoded protocol-relative src', '<img src="&#47;&#47;x.example/p">', 'something loaded from the web']
  ])('refuses %s', async (_case, markup, expected) => {
    expect(await errorsStartingWith(GOOD.replace('<p>', `${markup}<p>`), expected)).toBe(true);
  });

  test('a data URL, a relative image and an in-page link load nothing from the web', async () => {
    const markup = '<img src="data:image/png;base64,AAAA"><img src="figure.png"><p style="background:url(data:image/png;base64,AAAA)">x</p>';
    expect(await checkPage(GOOD.replace('<p>', `${markup}<p>`))).toEqual([]);
  });

  test('a cite only inside a comment is no cite, and a source linked only over http has no https link', async () => {
    const commented = GOOD.replace('<a class="cite" href="#s1">1</a>', '<!-- <a href="#s1">1</a> -->');
    expect(await checkPage(commented)).toContain('source #s1 is never cited; cite it or drop it');
    expect(await checkPage(GOOD.replace('https://example.com/tower', 'http://example.com/tower'))).toContain('source #s1 has no https link');
  });

  test('a page with only a dark palette is refused for the light one', async () => {
    expect(await checkPage(GOOD.replace('html[data-theme="light"] { --ink: #111; }', ''))).toEqual([
      'no palette keyed on html[data-theme="light"]'
    ]);
  });

  test('a diagram whose class is spelled with spaces is parsed too', async () => {
    const spaced = GOOD.replace('<p>', '<pre class = "diagram">graph LR; A--&gt;</pre><p>');
    expect(await errorsStartingWith(spaced, "diagram 1: diagram doesn't parse")).toBe(true);
  });

  test('a link to a source is fine; a cite that leads nowhere and a source never cited are not', async () => {
    const html = page(
      '<h1>A</h1><p>x <a href="#s2">2</a></p><ol><li id="s1"><a href="https://a.example">a</a></li><li id="s3">no link</li></ol>'
    );
    expect(await checkPage(html)).toEqual([
      'a cite points at #s2, which no source has',
      'source #s1 is never cited; cite it or drop it',
      'source #s3 is never cited; cite it or drop it',
      'source #s3 has no https link'
    ]);
  });

  test('a data attribute that looks like an id or a cite is neither', async () => {
    expect(await checkPage(GOOD.replace('<p>', '<p data-id="s9" data-href="#s8">'))).toEqual([]);
  });

  test('a page with no dark or light palette, or no meta, is refused', async () => {
    expect(await checkPage(GOOD.replace('html[data-theme="dark"]', 'body'))).toContain('no palette keyed on html[data-theme="dark"]');
    expect(await errorsStartingWith(GOOD.replace(META, ''), 'no research-meta block')).toBe(true);
    expect(await checkPage(GOOD.replace('"queries":["q"]', '"x":1'))).toContain('research-meta lacks queries');
  });

  test('a diagram that won\'t parse, or holds raw markup, is refused; an inline SVG figure is not a diagram to parse', async () => {
    const broken = GOOD.replace('<p>', '<pre class="diagram">graph LR; A--&gt;</pre><p>');
    expect(await errorsStartingWith(broken, "diagram 1: diagram doesn't parse")).toBe(true);
    const raw = GOOD.replace('<p>', '<pre class="diagram">graph LR; A[a<br/>b]</pre><p>');
    expect(await errorsStartingWith(raw, 'diagram 1 holds raw markup')).toBe(true);
    const figure = GOOD.replace('<p>', '<figure class="diagram"><svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg></figure><p>');
    expect(await checkPage(figure)).toEqual([]);
  });
});

describe('research page build', () => {
  test('puts the kit before the real closing body tag, not one quoted in a trailing comment', () => {
    const built = buildPage(GOOD.replace('</html>', '</html><!-- footer: </body> -->'));
    expect(built.indexOf('<!-- research-kit:start -->')).toBeLessThan(built.indexOf('</html>'));
  });

  test('opens the head with a content policy that lets every script on the built page run, and only those', () => {
    const built = buildPage(GOOD.replace('<p>', '<pre class="diagram">graph LR; A--&gt;B</pre><p>'));
    const { document } = new JSDOM(built).window;
    const policy = document.head.firstElementChild?.getAttribute('content') ?? '';
    expect(document.head.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(policy).toContain("default-src 'none'");
    const scripts = [...document.querySelectorAll('script')].filter((script) => script.getAttribute('type') !== 'application/json');
    expect(scripts.length).toBe(3);
    scripts.forEach((script) => {
      const hash = new Bun.CryptoHasher('sha256').update(script.textContent ?? '').digest('base64');
      expect(policy).toContain(`'sha256-${hash}'`);
    });
  });

  test('adds the theme switch to the head and the kit before the body ends, and passes its own check', async () => {
    const built = buildPage(GOOD);
    expect(built.indexOf('<!-- theme:start -->')).toBeLessThan(built.indexOf('</head>'));
    expect(built.indexOf('<!-- research-kit:start -->')).toBeLessThan(built.indexOf('</body>'));
    expect(built).not.toContain('<!-- diagram-viewer:start -->');
    expect(await checkPage(built)).toEqual([]);
  });

  test('a source link shows its card on hover; a contents link to a section shows none', () => {
    const { document, MouseEvent } = new JSDOM(buildPage(GOOD), {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      // jsdom has neither; the theme switch and the contents tracker only need them to exist.
      beforeParse: (window) => {
        Object.assign(window, {
          IntersectionObserver: class { observe() {} },
          matchMedia: () => ({ matches: false, addEventListener: () => {} })
        });
      }
    }).window;
    const card = document.querySelector('.rk-card');
    document.querySelector('nav.toc a')?.dispatchEvent(new MouseEvent('mouseenter'));
    expect(card?.classList.contains('shown')).toBe(false);
    document.querySelector('a.cite')?.dispatchEvent(new MouseEvent('mouseenter'));
    expect(card?.classList.contains('shown')).toBe(true);
    expect(card?.textContent).toBe('Tower factsexample.com · 2026-01-02828 metres');
  });

  test('building twice leaves one of each block', () => {
    const twice = buildPage(buildPage(GOOD));
    expect(twice.split('<!-- theme:start -->').length - 1).toBe(1);
    expect(twice.split('<!-- research-kit:start -->').length - 1).toBe(1);
  });

  test('a page that draws a diagram gets the diagram viewer once, and still passes its check', async () => {
    const html = GOOD.replace('<p>', '<pre class="diagram">graph LR; A--&gt;B</pre><p>');
    const twice = buildPage(buildPage(html));
    expect(twice.split('<!-- diagram-viewer:start -->').length - 1).toBe(1);
    expect(await checkPage(twice)).toEqual([]);
  });
});
