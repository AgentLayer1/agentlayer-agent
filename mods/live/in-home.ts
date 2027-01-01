import type { EngineInterface } from 'claude-code';

/** Whether this session runs in an agent's home. The look is in-process, so it costs no process. */
export async function isInHome($: EngineInterface): Promise<boolean> {
  const root = await $.session.root();
  return $.fs.stat(`${root}/.state/version.json`).then(
    () => true,
    () => false
  );
}
