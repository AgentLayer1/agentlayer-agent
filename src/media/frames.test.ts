import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractFrames } from './frames';

const root = mkdtempSync(join(tmpdir(), 'media-frames-'));
const video = join(root, 'clip.mp4');

// A stand-in would accept any option, and a new ffmpeg dropping one is what broke this, so these run the real one.
describe.skipIf(!Bun.which('ffmpeg'))('extractFrames', () => {
  beforeAll(() => {
    const colors = ['red', 'blue', 'white'].flatMap((color) => ['-f', 'lavfi', '-i', `color=${color}:size=64x64:duration=1:rate=10`]);
    const made = Bun.spawnSync(['ffmpeg', '-hide_banner', ...colors, '-filter_complex', 'concat=n=3:v=1', video]);
    expect(made.stderr.toString()).not.toContain('Error');
    expect(made.exitCode).toBe(0);
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test('grabs the moments the picture changed', async () => {
    const { frames, note } = await extractFrames({ video, mode: 'scene' });

    expect(note).toBeUndefined();
    expect(frames.map(({ t }) => t)).toEqual([1, 2]);
  });

  test('samples at a fixed interval', async () => {
    const { frames } = await extractFrames({ video, mode: 'interval', everySeconds: 1 });

    expect(frames).toHaveLength(3);
  });
});
