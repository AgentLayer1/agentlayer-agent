import { openPeer, type Peer } from '@/shared/json-lines';
import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';

// A helper that echoes, asks a question of its own, prints a stray line, refuses, stays silent, or quits.
const HELPER = `
  const say = (message) => console.log(JSON.stringify(message));
  console.log('starting up');
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params, result, error } = JSON.parse(line);
    if (method === 'echo') say({ id, result: params });
    if (method === 'refuse') say({ id, error: { code: 1, message: 'not today' } });
    if (method === 'quit') process.exit(0);
    if (method === 'ask-back') say({ id: 'theirs', method: params.method, params: { of: id } });
    if (id === 'theirs') say({ method: 'heard', params: { result, error: error?.message } });
  });
`;

const withHelper = async <Result>(
  use: (peer: Peer, heard: { method: string; params: unknown }[]) => Promise<Result>
): Promise<Result> => {
  const heard: { method: string; params: unknown }[] = [];
  const peer = openPeer({
    command: [process.execPath, '-e', HELPER],
    cwd: tmpdir(),
    env: { PATH: process.env.PATH },
    answer: async (method) => {
      if (method === 'allowed') {
        return 'yes';
      }
      throw new Error(`no ${method} here`);
    },
    hear: (method, params) => heard.push({ method, params })
  });
  try {
    return await use(peer, heard);
  } finally {
    await peer.close();
  }
};

describe('openPeer', () => {
  test('matches each answer to its question, whatever order they come in', async () => {
    const answers = await withHelper((peer) => Promise.all([1, 2, 3].map((n) => peer.ask('echo', { n }))));
    expect(answers).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  test("passes on the helper's own refusal, and gives up on silence", async () => {
    await withHelper(async (peer) => {
      await expect(peer.ask('refuse')).rejects.toThrow('not today');
      await expect(peer.ask('silence', {}, 50)).rejects.toThrow('no answer in 0.05 seconds');
      expect(await peer.ask('echo', { still: 'here' })).toEqual({ still: 'here' });
    });
  });

  test('answers what the helper asks, and sends a throw back as an error', async () => {
    const heard = await withHelper(async (peer, all) => {
      peer.ask('ask-back', { method: 'allowed' }, 500).catch(() => undefined);
      peer.ask('ask-back', { method: 'forbidden' }, 500).catch(() => undefined);
      await Bun.sleep(300);
      return all.map(({ params }) => params);
    });
    expect(heard).toContainEqual({ result: 'yes' });
    expect(heard).toContainEqual({ error: 'no forbidden here' });
  });

  test('a helper that goes away fails what waits on it and what comes after, and closing it again is safe', async () => {
    await withHelper(async (peer) => {
      const waiting = peer.ask('silence');
      peer.tell('quit');
      await expect(waiting).rejects.toThrow('has exited');
      await peer.exited;
      await expect(peer.ask('echo')).rejects.toThrow('has exited');
      await peer.close();
    });
  });

  test('a program that is not there says so', async () => {
    const peer = openPeer({ command: ['no-such-program-here'], cwd: tmpdir(), env: {}, answer: async () => null });
    await expect(peer.ask('echo')).rejects.toThrow("couldn't start");
    await peer.exited;
  });
});
