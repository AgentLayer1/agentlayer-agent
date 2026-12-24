import { defineTool, type ToolDef } from '@/shared/tool-def';
import { z } from 'zod';
import { IMPORT_MODES, importHistory } from './import';
import { scanHistory } from './scan';
import { readMoveIn } from './state';
import { BUDGET, LARGE_TOKENS } from './tiers';

export const tools: ToolDef[] = [
  defineTool({
    name: 'history_scan',
    description:
      "List the folders on this machine where Claude Code, Codex, Antigravity or Cursor (Grok Build since November 2026) ran, for the operator to pick which history the agent brings in (the move-in skill). Reads only the transcripts' names, sizes and opening records, so it takes about a second. Each folder folds in its worktrees and subfolders and carries its hosts, session count, first and last day, raw size, a rough token estimate for importing it, whether it is a git repository and still exists, and the Claude Code memory files kept for it. Also returns the hosts' global memory files about the operator, the folders left out (agent homes of any plugin, homes that were deleted from a folder that still holds homes, temporary folders, and Cursor chats that name no folder) with their session counts, any store that is there but couldn't be opened (unread), the picks saved at setup and not yet imported, and the folders imported before. Read-only.",
    inputSchema: {},
    handler: async () => {
      const state = readMoveIn();
      return {
        ...scanHistory(),
        pending: state.pending,
        imported: state.imported,
        largeTokens: LARGE_TOKENS
      };
    }
  }),
  defineTool({
    name: 'history_import',
    description: `Bring picked folders' local agent history, and picked global memory files, into the inbox for the compile. Folders and memory files must come from history_scan. mode=save records the picks as pending (setup uses it; an empty pick clears them); mode=estimate writes nothing and returns per folder how many sessions go in at each depth, their bytes, and a token estimate, with large=true over ${LARGE_TOKENS} tokens; mode=run writes them. Depth: a folder whose text fits ${BUDGET.FULL / 1000} KB goes in whole; otherwise the last 30 days in full up to that budget, sessions up to six months old to a summary (up to ${BUDGET.SUMMARY / 1000} KB of input), older ones as the operator's messages and each session's last reply (up to ${BUDGET.MESSAGES / 1000} KB), and the rest dropped and counted. Run writes knowledge/raw/inbox/history/<folder>/{full,messages,memory}-<date>.md with secrets scrubbed, and returns summarize: [{input, output}], where input is outside the inbox and the summary you write goes to output. Each folder remembers its newest imported session, so a later run adds only newer ones, and a run settles the picks saved at setup.`,
    inputSchema: {
      folders: z
        .array(z.string().trim().min(1))
        .max(100)
        .default([])
        .describe("Folders to import, exactly as history_scan's folders[].folder gives them."),
      memory: z
        .array(z.string().trim().min(1))
        .max(100)
        .default([])
        .describe("Global memory files to copy, exactly as history_scan's memory[].path gives them."),
      mode: z.enum(IMPORT_MODES).describe('save the picks for later, estimate without writing, or run the import.')
    },
    handler: async ({ folders, memory, mode }) => importHistory({ folders, memory, mode })
  })
];
