import { join } from 'node:path';

/** Where the Mac app can be: Applications, or the operator's own Applications folder. */
export const macApps = (user: string): string[] => ['/Applications/Oppi.app', join(user, 'Applications', 'Oppi.app')];
