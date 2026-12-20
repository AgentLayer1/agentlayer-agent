import { activeWorkspace } from '../../mods/heartbeat/page';
import type { ActionResult } from '@/shared/activity';
import { cmuxJson } from './app';
import { opensSession, parseLine, runClick, type ClickLine } from './clicks';

/** A click that opens a session opens in the workspace the operator is in, asked only then, unless its line names one. */
export const placed = (click: ClickLine, workspace: () => string | null): ClickLine => {
  if (!opensSession(click) || click.workspace) {
    return click;
  }
  const id = workspace();
  return id ? { ...click, workspace: id } : click;
};

export const act = (line: string): Promise<ActionResult> =>
  runClick(placed(parseLine(line), () => activeWorkspace(cmuxJson(['--json', 'tree', '--all']))));
