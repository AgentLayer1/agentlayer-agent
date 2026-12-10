import type { ToolDef } from '@/shared/tool-def';
import { tools as reads } from './reads';
import { tools as reviewDraft } from './review-draft';
import { tools as sweep } from './sweep';
import { tools as writes } from './writes';

export const tools: ToolDef[] = [...reads, ...reviewDraft, ...sweep, ...writes];
