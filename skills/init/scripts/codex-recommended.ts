/**
 * The user-level Codex settings the plugin recommends: the note `codex-user-config.ts` prints from them, and the
 * footprint lists the ones a user file still carries with the recommended value.
 */
import { resolve } from 'node:path';
import { isRecord, valueAt } from '../../../src/shared/json-block';
import { CODEX_MODEL, RETIRED_CODEX_MODELS } from './codex-model';

export type Toml = Record<string, unknown>;

export interface Recommendation {
  path: string[];
  value: string | number | boolean;
  why: string;
}

interface CatalogModel {
  slug: string;
  visibility?: string;
  priority?: number;
  context_window?: number;
  max_context_window?: number;
}

/** The permission profile the note recommends when the user config has none, by name and description. */
export const PROFILE = {
  name: 'everyday',
  description: 'Everyday projects: write the workspace, commit, reach the network, never read credentials'
} as const;

/** How each recommended rule in `rules/default.rules` justifies itself, so a rule of ours can be told from the user's own. */
export const ruleJustification = (prefix: string): string => `${prefix} waits for me`;

/** The status line the Codex plugin ships, by the names its manifest and server use. */
const STATUS_LINE = { server: 'agentlayer-statusline', tool: 'statusline' } as const;

/** Every key the note recommends for this config, home and model catalog, whether or not it is set already. */
export const codexRecommendations = (home: string, config: Toml, catalog: unknown[]): Recommendation[] => {
  const models = catalog.filter((item): item is CatalogModel => isRecord(item) && typeof item.slug === 'string');
  const retiredModel =
    typeof config.model === 'string' && RETIRED_CODEX_MODELS.includes(config.model) ? config.model : undefined;
  const configuredModel = models.find((item) => item.slug === (retiredModel ? CODEX_MODEL : config.model));
  /** The model Codex runs: the configured one (or its recommended replacement), else the catalog's first listed. */
  const activeModel =
    configuredModel ??
    models
      .filter((item) => item.visibility === 'list' && typeof item.priority === 'number')
      .sort((left, right) => (left.priority ?? 0) - (right.priority ?? 0))[0];
  const chosenLine = valueAt(config, 'tui', 'status_line_provider');
  const maxWindow = activeModel?.max_context_window;
  const largerWindow =
    activeModel && typeof maxWindow === 'number' && maxWindow > (activeModel.context_window ?? maxWindow)
      ? { slug: activeModel.slug, max: maxWindow, base: activeModel.context_window ?? maxWindow }
      : undefined;
  return [
    ...(retiredModel
      ? [
          {
            path: ['model'],
            value: CODEX_MODEL,
            why: `${retiredModel} was an earlier agent-home default; homes now run ${CODEX_MODEL}, and this matches Codex everywhere else`
          }
        ]
      : []),
    ...(largerWindow
      ? [
          {
            path: ['model_context_window'],
            value: largerWindow.max,
            why: `the catalog cap for ${largerWindow.slug}; its default is ${largerWindow.base.toLocaleString('en-US')} and a larger request is clamped to this`
          },
          {
            path: ['model_auto_compact_token_limit'],
            value: Math.round(largerWindow.max * 0.9),
            why: '90% of the window, the headroom Codex itself leaves before compacting'
          }
        ]
      : []),
    { path: ['approval_policy'], value: 'on-request', why: 'prompts only when a rule or a boundary asks for one' },
    {
      path: ['approvals_reviewer'],
      value: 'user',
      why: 'a human answers the outbound prompts, as the Claude ask list does'
    },
    { path: ['check_for_update_on_startup'], value: true, why: 'a stale Codex is a stale plugin host' },
    {
      path: ['analytics', 'enabled'],
      value: false,
      why: 'usage analytics off, the Claude home turns telemetry off too'
    },
    { path: ['feedback', 'enabled'], value: false, why: 'no transcript submission through /feedback' },
    { path: ['otel', 'exporter'], value: 'none', why: 'no log export' },
    { path: ['otel', 'metrics_exporter'], value: 'none', why: 'no metrics export' },
    { path: ['otel', 'trace_exporter'], value: 'none', why: 'no trace export' },
    { path: ['otel', 'log_user_prompt'], value: false, why: 'prompts never leave the machine as telemetry' },
    {
      path: ['tui', 'alternate_screen'],
      value: 'never',
      why: 'keep the scrollback so earlier output stays selectable'
    },
    // Another status line the operator chose, Codex's default included, is theirs.
    ...(chosenLine === undefined || valueAt(chosenLine, 'server') === STATUS_LINE.server
      ? [
          {
            path: ['tui', 'status_line_provider', 'server'],
            value: STATUS_LINE.server,
            why: "the agent's status line in every Codex session; init and upgrade set it when they can, since Codex ignores this choice in a home's config"
          },
          {
            path: ['tui', 'status_line_provider', 'tool'],
            value: STATUS_LINE.tool,
            why: 'goes with the line above'
          }
        ]
      : []),
    {
      // The key Codex matches is the resolved path, as codex-setup writes it.
      path: ['projects', resolve(home), 'trust_level'],
      value: 'trusted',
      why: "Codex reads the home's .codex/ (hooks, MCP registration, profile) only for a trusted folder; this skips the first-launch prompt"
    }
  ];
};
