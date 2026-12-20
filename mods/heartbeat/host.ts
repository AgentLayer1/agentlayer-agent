import type { EngineInterface } from 'claude-code';

import { expandHome } from '../manuals/repo';

/** Every folder the session can see: its root, and the directories the settings grant it, merged over every source. */
export async function foldersNow($: EngineInterface): Promise<string[]> {
  const [root, home, settings] = await Promise.all([
    $.session.root(),
    $.env.get('HOME'),
    $.settings.read().catch((): Readonly<Record<string, unknown>> => ({}))
  ]);
  const permissions: unknown = settings.permissions;
  const granted: unknown = typeof permissions === 'object' && permissions !== null ? Reflect.get(permissions, 'additionalDirectories') : undefined;
  const listed = Array.isArray(granted) ? granted.filter((entry): entry is string => typeof entry === 'string') : [];
  return [...new Set([root, ...listed.map((entry) => expandHome(entry, home))])];
}
