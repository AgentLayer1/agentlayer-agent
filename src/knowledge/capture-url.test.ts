import { describe, expect, test } from 'bun:test';
import { capture } from './capture';

describe('capture with a url', () => {
  test.each([
    'https://www.youtube.com/watch?v=abc',
    'https://youtu.be/abc',
    'https://m.youtube.com/watch?v=abc',
    'https://www.youtube-nocookie.com/embed/abc'
  ])('refuses the YouTube link %s and names the media skill, before fetching anything', async (url) => {
    await expect(capture({ url })).rejects.toThrow("media skill's remember playbook");
  });
});
