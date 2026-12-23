import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOLDERS } from '@/config';
import { VideoKind, VideoStep, type VideoEngine, type VideoSpec } from './contract';
import { EXPLAINROO_VERSION, explainrooArgv, lookFile, stepArgs, withBriefSettings } from './adapters/explainroo';
import { durationOf } from '@/media/frames';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { encodeArgv, film, filmClock, filmSkeleton } from './film';
import { videoDir } from './files';
import { route, videoParts } from './registry';
import { NAME, TIME } from './tool';

const engine = (id: string, kinds: VideoKind[], ready: boolean): VideoEngine => ({
  ...film,
  id,
  kinds,
  parts: () => [{ label: 'a program', ok: ready }]
});

describe('routing', () => {
  const explainer = engine('roo', [VideoKind.Explainer, VideoKind.Demo], true);

  test('a kind goes to the first ready adapter made for it', () => {
    expect(route(VideoKind.Explainer, [explainer]).engine.id).toBe('roo');
    expect(route(VideoKind.Demo, [explainer]).engine.id).toBe('roo');
  });

  test('a kind no adapter serves goes to the built-in film', () => {
    expect(route(VideoKind.Slides, [explainer])).toEqual({ engine: film });
    expect(route(VideoKind.Promo, [explainer]).engine.id).toBe('film');
  });

  test('an adapter not set up yet falls back to the film and is named for setup', () => {
    const waiting = engine('roo', [VideoKind.Explainer], false);
    const picked = route(VideoKind.Explainer, [waiting]);
    expect(picked.engine.id).toBe('film');
    expect(picked.waiting?.id).toBe('roo');
  });

  test("the pack needs the film's parts; each adapter's come labelled and optional", () => {
    const parts = videoParts();
    expect(parts.slice(0, film.parts().length).every((part) => part.optional === undefined)).toBe(true);
    expect(parts.slice(film.parts().length).every((part) => part.optional === true && part.label.startsWith('explainroo: '))).toBe(true);
  });

  test('an optional part missing never holds an engine back', () => {
    const withOptional = { ...explainer, parts: () => [{ label: 'nice to have', ok: false, optional: true }] };
    expect(route(VideoKind.Explainer, [withOptional]).engine.id).toBe('roo');
  });
});

describe('explainroo', () => {
  test("every call runs the pinned release, never a copy or .npmrc from the video's folder, and asks for JSON", () => {
    expect(explainrooArgv(['check', '/v'])).toEqual([
      'npx',
      '--prefix',
      PLUGIN_SOURCE_ROOT,
      '--yes',
      `explainroo@${EXPLAINROO_VERSION}`,
      'check',
      '/v',
      '--json'
    ]);
  });

  test('each step maps to its command, and a step it lacks is refused', () => {
    expect(stepArgs('/v', VideoStep.Voice, {})).toEqual(['voice', '/v']);
    expect(stepArgs('/v', VideoStep.Render, { draft: true })).toEqual(['render', '/v', '--draft']);
    expect(stepArgs('/v', VideoStep.Sheet, { times: ['3', 'intro@2'] })).toEqual(['sheet', '/v', '--times', '3,intro@2']);
    expect(stepArgs('/v', VideoStep.Still, { times: ['12.5'] })).toEqual(['still', '/v', '12.5']);
    expect(() => stepArgs('/v', VideoStep.Frames, {})).toThrow('no "frames" step');
  });

  test('the watermark is always off, whatever init wrote', () => {
    const spec: VideoSpec = { title: 'Acme', size: '16:9', assets: [] };
    expect(withBriefSettings({ title: 'Acme', watermark: 'explainroo.com' }, spec).watermark).toBe(false);
    expect(withBriefSettings({}, { ...spec, brand: { dark: true, accent: '#b597ff' } })).toMatchObject({
      theme: './look.json',
      brand: { accent: '#b597ff' },
      watermark: false
    });
  });

  test("a brand becomes a look file over the matching built-in look, its accent in one of the look's colours", () => {
    expect(lookFile({ dark: true, background: '#090810', accent: '#b597ff' })).toEqual({
      extends: 'midnight',
      name: 'brand',
      dark: true,
      bg: '#090810',
      accent: 'purple',
      colors: { purple: '#b597ff' }
    });
    expect(lookFile({ dark: false })).toEqual({ extends: 'studio', name: 'brand', dark: false });
  });
});

describe('the built-in film', () => {
  test('its skeleton carries the frame, the length and the clock, and reads back the same', () => {
    const html = filmSkeleton({ title: 'Q4 <plan>', size: '9:16', seconds: 42, assets: [] });
    expect(html).toContain('width: 1080px; height: 1920px');
    expect(html).toContain('window.film');
    expect(html).toContain('Q4 &lt;plan&gt;');
    expect(filmClock(html)).toEqual({ width: 1080, height: 1920, seconds: 42 });
  });

  test('a page without its clock tags is refused, not filmed at a guessed size', () => {
    expect(() => filmClock('<html><body>slides</body></html>')).toThrow('film:size and film:duration');
  });

  test('frames are encoded as an H.264 MP4 players open', () => {
    const argv = encodeArgv('/v/build/frames', '/v/out/video.mp4', 30);
    expect(argv).toContain('/v/build/frames/%06d.jpg');
    expect(argv).toContain('libx264');
    expect(argv).toContain('yuv420p');
    expect(argv.at(-1)).toBe('/v/out/video.mp4');
  });

  test("verify reads the file's length from ffmpeg", () => {
    expect(durationOf('Input #0\n  Duration: 00:01:02.50, start: 0\n')).toBe(62.5);
    expect(durationOf('nothing')).toBeNull();
  });

  test('create writes the page and keeps renders out of git', async () => {
    const dir = join(mkdtempSync(join(FOLDERS.HOME, 'film-')), 'launch');
    const outcome = await film.create(dir, { title: 'Launch', size: '16:9', assets: [] });
    expect(outcome.ok).toBe(true);
    expect(existsSync(join(dir, 'film.html'))).toBe(true);
    expect(readFileSync(join(dir, '.gitignore'), 'utf-8')).toContain('out/');
    expect(film.owns(dir)).toBe(true);
  });
});

describe('the tools', () => {
  test("a video's folder stays inside the home", () => {
    expect(videoDir('projects/acme/videos/launch')).toBe(join(FOLDERS.HOME, 'projects', 'acme', 'videos', 'launch'));
    expect(() => videoDir('/tmp/elsewhere')).toThrow('inside the agent');
    expect(() => videoDir('../outside')).toThrow('inside the agent');
  });

  test('no value can reach a command line as a flag', () => {
    expect(['12.5', '3', 'intro', 'intro@2', 'intro@end'].every((time) => TIME.test(time))).toBe(true);
    expect(['--fetch', '-1', '', 'a b'].some((time) => TIME.test(time))).toBe(false);
    expect(NAME.test('scene-api')).toBe(true);
    expect(NAME.test('--list')).toBe(false);
  });
});
