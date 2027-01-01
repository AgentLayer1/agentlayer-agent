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
    const ruling = await judge(run, { tool: 'Write', input: { file_path: path }, isReadOnly: false }, { plugin: 'agentlayer', look });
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
