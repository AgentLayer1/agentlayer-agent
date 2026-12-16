import { runGh } from './reads';

export interface EndedPr {
  readonly repo: string;
  readonly number: number;
  readonly merged: boolean;
  readonly at: string;
}

const FIELDS = '[.[] | {number, merged: (.merged_at != null), at: .closed_at}]';

/** The 100 merged or closed pull requests of `repo` updated most recently. */
export const endedPrs = async (repo: string): Promise<EndedPr[]> => {
  const stdout = await runGh(repo, [
    'api',
    `repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100`,
    '--jq',
    FIELDS
  ]);
  return (JSON.parse(stdout) as Omit<EndedPr, 'repo'>[]).map((pr) => ({ repo, ...pr }));
};
