import { expect, test } from 'bun:test';
import { judge, type Surroundings } from '../../../mods/heartbeat/policy';
import type { Run } from '../../../mods/types';

// A Windows disk: what is there, as Node names it, links followed.
const DISK: Readonly<Record<string, string>> = {
  'C:/': 'C:\\',
  'C:/work/Oppi/notes': 'C:\\work\\Oppi\\notes',
  'C:/work/Oppi/notes/out': 'C:\\elsewhere'
};
const look: Surroundings['look'] = async (path) => {
  const realPath = DISK[path];
  return realPath === undefined ? undefined : { realPath };
};
const run: Run = {
  id: 'tidy-1',
  job: 'tidy',
  kind: 'agent',
  deadlineAt: '',
  runner: 'r',
  agent: { type: 'agentlayer:resp-tidy' },
  policy: { tools: ['Write'], shell: 'none', commands: [], writes: ['C:\\work\\Oppi\\notes'], answersDialogs: true }
};

test('on Windows a job writes in its own folders and nowhere else, whichever slashes name them', async () => {
  const mayWrite = async (path: string): Promise<boolean> => {
    const ruling = await judge(run, { tool: 'Write', input: { file_path: path }, isReadOnly: false }, { plugin: 'agentlayer', home: 'C:\\work\\Oppi', look });
    return ruling !== 'engine' && ruling.decision === 'allow';
  };
  const asked = [
    'C:\\work\\Oppi\\notes\\new\\one.md',
    'C:/work/Oppi/notes/one.md',
    'C:\\work\\Oppi\\other.md',
    'C:\\work\\Oppi\\notes\\out\\one.md',
    'C:\\work\\Oppi\\notes\\..\\other.md',
    'C:\\work\\Oppi\\notes\\.GIT\\config',
    'D:\\one.md',
    'notes\\one.md'
  ];
  expect(await Promise.all(asked.map(mayWrite))).toEqual([true, true, false, false, false, false, false, false]);
});

test("no run writes the home's extensions, by any spelling or through a link, and none is refused for the word alone", async () => {
  const there: Readonly<Record<string, string>> = {
    '/': '/',
    '/Extensions/home': '/Extensions/home',
    '/Extensions/home/extensions': '/Extensions/home/extensions',
    '/Extensions/home/knowledge': '/Extensions/home/knowledge',
    '/Extensions/home/notes': '/Extensions/home/extensions'
  };
  const see: Surroundings['look'] = async (path) => {
    const realPath = there[path];
    return realPath === undefined ? undefined : { realPath };
  };
  const home = '/Extensions/home';
  const mayWrite = async (kind: Run['kind'], root: string, path: string): Promise<boolean> => {
    const ruling = await judge({ ...run, kind, policy: { ...run.policy, writes: [root] } }, { tool: 'Write', input: { file_path: path } }, { plugin: 'agentlayer', home, look: see });
    return ruling !== 'engine' && ruling.decision === 'allow';
  };
  const refused = [`${home}/extensions/delegation.md`, `${home}/EXTENSIONS/delegation.md`, `${home}/notes/delegation.md`];
  expect(await Promise.all(refused.map((path) => mayWrite('brain', home, path)))).toEqual([false, false, false]);
  expect(await mayWrite('agent', `${home}/notes`, `${home}/notes/delegation.md`), "a job's own folder, made a link").toBe(false);
  expect(await mayWrite('brain', home, `${home}/knowledge/extensions/index.md`)).toBe(true);
});
