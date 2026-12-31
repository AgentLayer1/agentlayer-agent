/**
 * Every MCP tool the server registers, one import per domain. Each domain exports its `tools`
 * from `<domain>/tool.ts`; `src/contracts/tools.test.ts` fails when a `tool.ts` is missing here.
 */
import { tools as api } from '@/api/tool';
import { tools as appstore } from '@/appstore/tool';
import { tools as browser } from '@/browser/tool';
import { tools as calendar } from '@/calendar/tool';
import { tools as database } from '@/database/tool';
import { tools as github } from '@/github/tool';
import { tools as heartbeat } from '@/heartbeat/tool';
import { tools as helpdesk } from '@/helpdesk/tool';
import { tools as home } from '@/home/tool';
import { tools as knowledge } from '@/knowledge/tool';
import { tools as media } from '@/media/tool';
import { tools as movein } from '@/movein/tool';
import { tools as notes } from '@/notes/tool';
import { tools as packs } from '@/packs/tool';
import { tools as proposals } from '@/proposals/tool';
import { tools as reports } from '@/reports/tool';
import { tools as responsibilities } from '@/responsibilities/tool';
import { tools as seed } from '@/seed/tool';
import { tools as seo } from '@/seo/tool';
import type { ToolDef } from '@/shared/tool-def';
import { tools as slack } from '@/slack/tool';
import { tools as status } from '@/status/tool';
import { tools as tasks } from '@/tasks/tool';
import { tools as upgrade } from '@/upgrade/tool';
import { tools as video } from '@/video/tool';
import { tools as worktree } from '@/worktree/tool';

export const TOOLS: readonly ToolDef[] = [
  ...api,
  ...appstore,
  ...browser,
  ...calendar,
  ...database,
  ...github,
  ...heartbeat,
  ...helpdesk,
  ...home,
  ...knowledge,
  ...media,
  ...movein,
  ...notes,
  ...packs,
  ...proposals,
  ...reports,
  ...responsibilities,
  ...seed,
  ...seo,
  ...slack,
  ...status,
  ...tasks,
  ...upgrade,
  ...video,
  ...worktree
];
