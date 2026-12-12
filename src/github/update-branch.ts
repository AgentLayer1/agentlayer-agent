/**
 * Bring a pull request's branch up to date with its base, on GitHub, the way its "Update branch" button does: a merge
 * commit of the base into the head. Ask-only, one PR per call, and only at the head the operator saw in the preview.
 */
import { isRecord } from '@/shared/json-block';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { z } from 'zod';
import { behindBy, repoField, resolveRepo, runGh } from './reads';

/** How an update went: done, accepted by GitHub and not yet visible, or not sent. */
export const UPDATE_OUTCOME = { updated: 'updated', pending: 'pending', refused: 'refused' } as const;
export type UpdateOutcome = (typeof UPDATE_OUTCOME)[keyof typeof UPDATE_OUTCOME];

/** The PR as GitHub reports it before the update. */
export interface BranchState {
  readonly state: string;
  readonly headRefName: string;
  readonly headRefOid: string;
  readonly baseRefName: string;
  readonly isCrossRepository: boolean;
  readonly mergeable: string;
}

const PR_FIELDS = 'state,headRefName,headRefOid,baseRefName,isCrossRepository,mergeable';

const short = (sha: string): string => sha.slice(0, 7);

/** Why this PR's branch won't be updated now, or null when it may be. `behindBy` counts the base's commits it lacks. */
export const refusalOf = (pr: BranchState, expectedHead: string, behindBy: number): string | null =>
  pr.state !== 'OPEN'
    ? `It is ${pr.state.toLowerCase()}, not open.`
    : pr.isCrossRepository
      ? 'Its branch is in a fork; only a branch in this repository is updated.'
      : pr.headRefOid !== expectedHead
        ? `Its head moved to ${short(pr.headRefOid)} since the preview showed ${short(expectedHead)}; look again first.`
        : pr.mergeable === 'CONFLICTING'
          ? `It conflicts with ${pr.baseRefName}, which needs resolving by hand.`
          : behindBy === 0
            ? `It already has everything on ${pr.baseRefName}.`
            : null;

const readPr = async (target: string, number: number): Promise<BranchState> => {
  const data: unknown = JSON.parse(
    await runGh(target, ['pr', 'view', String(number), '-R', target, '--json', PR_FIELDS])
  );
  const fields = isRecord(data) ? data : {};
  const text = (key: string): string => {
    const value = fields[key];
    return typeof value === 'string' ? value : '';
  };
  return {
    state: text('state'),
    headRefName: text('headRefName'),
    headRefOid: text('headRefOid'),
    baseRefName: text('baseRefName'),
    isCrossRepository: fields.isCrossRepository === true,
    mergeable: text('mergeable')
  };
};

export interface UpdateResult {
  readonly ok: boolean;
  readonly repo: string;
  readonly number: number;
  readonly outcome: UpdateOutcome;
  readonly line: string;
  readonly url: string;
}

export const tools: ToolDef[] = [
  defineTool({
    name: 'github_pr_update_branch',
    description:
      "Bring one pull request's branch up to date with its base on GitHub, as its Update branch button does: a merge commit of the base into the head (writes to GitHub). Only for a PR the operator picked from a preview of base, head, conflicts and the sessions on it; expected_head_sha is the head that preview showed. Refuses a closed PR, a fork's branch, a head that moved, a conflict or a branch already up to date. Never touches a local checkout. Returns updated, pending (GitHub accepted it and is still merging) or refused, with one line.",
    inputSchema: {
      ...repoField,
      number: z.number().int().positive().describe('Pull request number.'),
      expected_head_sha: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .describe("The PR's head commit as the preview showed it (headRefOid); the update is refused if it moved.")
    },
    askOnly: true,
    handler: async ({ repo, number, expected_head_sha }): Promise<UpdateResult> => {
      const target = await resolveRepo(repo);
      const url = `https://github.com/${target}/pull/${number}`;
      const pr = await readPr(target, number);
      const behind =
        pr.state === 'OPEN' && !pr.isCrossRepository ? await behindBy(target, pr.baseRefName, pr.headRefOid) : 0;
      const refused = refusalOf(pr, expected_head_sha, behind);
      if (refused) {
        return { ok: false, repo: target, number, outcome: UPDATE_OUTCOME.refused, line: refused, url };
      }
      try {
        await runGh(target, [
          'api',
          '-X',
          'PUT',
          `repos/${target}/pulls/${number}/update-branch`,
          '-f',
          `expected_head_sha=${expected_head_sha}`
        ]);
      } catch (error) {
        const line = `GitHub refused the update: ${error instanceof Error ? error.message : String(error)}`;
        return { ok: false, repo: target, number, outcome: UPDATE_OUTCOME.refused, line, url };
      }
      // GitHub answers 202 and merges in the background: one look, never a retry loop.
      const after = await behindBy(target, pr.baseRefName, pr.headRefName).catch(() => -1);
      return after === 0
        ? {
            ok: true,
            repo: target,
            number,
            outcome: UPDATE_OUTCOME.updated,
            line: `Updated with ${pr.baseRefName}.`,
            url
          }
        : {
            ok: true,
            repo: target,
            number,
            outcome: UPDATE_OUTCOME.pending,
            line: `GitHub accepted the update and is still merging ${pr.baseRefName}; check the PR in a minute.`,
            url
          };
    }
  })
];
