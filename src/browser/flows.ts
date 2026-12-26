/**
 * browser-flows MCP tool — runs any flow's `index.ts` from inside the MCP server process. The
 * server is spawned by Claude Code (not the Bash-tool seatbelt), so the headed browser a flow opens
 * isn't blocked by the sandbox that stops `bun run` from a Bash call. Generic + portable: it
 * discovers flows by listing folders and passes `params` through as `--key value`.
 *
 * Two tools, by who can write the flow. `browser_flows` runs what comes with a plugin: the `extensions/flows/` folder of
 * every other plugin enabled for this home (a team's, so its flows update with it), then this plugin's `flows/` (shipped, e.g.
 * `hacker-news`). `browser_home_flow` runs the home's own `extensions/flows/` (private, never shipped; a reviewed seed bundle
 * may carry one, never its `.env`), which the agent can write, so it asks every time. A home's flow is never run in place of
 * a plugin's of the same name, nor the other way round. HOME and plugin flows import the harness as a bare specifier (`import { runFlow } from 'lib/flow'`) — the plugin's
 * `browser-flows` dir is added to NODE_PATH so that resolves wherever the flow lives.
 *
 * Credentials: a flow that needs secrets (a card, a password, an API key) reads them from
 * `process.env`, never from `params`. The dispatcher loads `<HOME>/extensions/flows/<flow>/.env`
 * (always HOME, gitignored, deny-gated from the agent's own Read/Bash) and injects it into ONLY that
 * flow's child process — scoped, so one flow's secrets don't reach another, and never routed through
 * a tool param into the conversation. Flow secrets override inherited env; the harness vars
 * (NODE_PATH/AGENT_HOME/…) always win over both. The reader refuses the data-dir secret store by construction.
 */

import { BROWSER, FOLDERS } from '@/config';
import { otherPluginRoots } from '@/hosts/plugin-roots';
import { callSignal } from '@/shared/call-signal';
import { envWithoutSecrets, readEnvFile } from '@/shared/env';
import { runGroup } from '@/shared/process-group';
import { readTextIfExists } from '@/shared/text';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { untrusted } from '@/shared/untrusted';
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import { z } from 'zod';

const BROWSER_FLOWS_DIR = resolve(FOLDERS.ROOT, 'skills', 'browser-flows');
const BUILTIN_FLOWS_DIR = resolve(BROWSER_FLOWS_DIR, 'flows');
const MAX_OUTPUT_CHARS = 8_000;

const flowsIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(resolve(dir, entry.name, 'index.ts')))
        .map((entry) => entry.name)
    : [];

// Every host's plugins lend their flows, whichever host runs the session; a host that isn't installed lends none.
const pluginFlowDirs = async (): Promise<string[]> =>
  (await otherPluginRoots()).map((root) => resolve(root, 'extensions', 'flows'));

const sharedFlowRoots = async (): Promise<string[]> => [...(await pluginFlowDirs()), BUILTIN_FLOWS_DIR];

const listFlows = (roots: string[]): string[] => [...new Set(roots.flatMap(flowsIn))].sort();

// The first root holding the flow wins, so an earlier root shadows a later one. `flow` is `[a-z0-9-]+`, so no traversal.
const resolveFlowRoot = (flow: string, roots: string[]): string | null =>
  roots.find((dir) => existsSync(resolve(dir, flow, 'index.ts'))) ?? null;

const toFlags = (params: Record<string, string | number | boolean>): string[] =>
  Object.entries(params).flatMap(([key, value]) => {
    if (value === false) {
      return [];
    }
    return value === true ? [`--${key}`] : [`--${key}`, String(value)];
  });

const tail = (text: string, limit: number): string =>
  text.length <= limit ? text : `…(${text.length - limit} chars trimmed)\n${text.slice(-limit)}`;

// A flow's `index.md` is its guidance — injected into the result each run so the flow can give the
// agent direction (e.g. "read these source files to navigate the site").
const readGuidance = (flowDir: string): string => {
  const guidancePath = resolve(flowDir, 'index.md');
  return readTextIfExists(guidancePath).trim();
};

const FLOW_INPUT = {
  flow: z.string().regex(/^[a-z0-9-]+$/, 'lowercase letters, digits and hyphens').describe('The flow, by its folder name (e.g. "hacker-news").'),
  params: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .default({})
    .describe('Flow args, mapped to --key value (e.g. { env: "web", count: 10 })')
};

const runFlow = async (
  flowDir: string,
  flow: string,
  params: Record<string, string | number | boolean>,
  takes: (key: string) => boolean
) => {
  // browser-flows dir on NODE_PATH lets any flow (built-in or HOME) resolve the shared harness.
  const nodePath = [resolve(FOLDERS.ROOT, 'node_modules'), BROWSER_FLOWS_DIR].join(delimiter);
  // Flow secrets: always from HOME (never the distributed plugin repo), scoped to this flow's
  // child, which never sees the agent's own secret store. Flow env overrides inherited values;
  // the harness vars below win over the flow env.
  const secrets = readEnvFile(resolve(FOLDERS.HOME_FLOWS, flow, '.env'));
  const flowEnv = Object.fromEntries(Object.entries(secrets).filter(([key]) => takes(key)));
  const ignored = Object.keys(secrets).filter((key) => !takes(key));
  const { exitCode, stopped, stdout, stderr } = await runGroup(['bun', 'run', resolve(flowDir, 'index.ts'), ...toFlags(params)], {
    cwd: FOLDERS.ROOT,
    env: {
      ...envWithoutSecrets(),
      ...flowEnv,
      NODE_PATH: nodePath,
      PLAYWRIGHT_BROWSERS_PATH: '0',
      AGENT_HOME: FOLDERS.HOME
    },
    timeoutMs: BROWSER.FLOW_TIMEOUT_MS,
    signal: callSignal()
  });

  // The output is scraped from outside sites, so it comes back marked as data.
  return {
    flow,
    exitCode,
    ...(stopped && { stopped }),
    envKeys: Object.keys(flowEnv), // names only — the injected secret values never leave the child
    ...(ignored.length > 0 && { ignoredEnvKeys: ignored }),
    guidance: readGuidance(flowDir),
    output: untrusted(`flow:${flow}`, tail(`${stdout}${stderr}`.trim(), MAX_OUTPUT_CHARS))
  };
};

const listed = (flows: readonly string[]): string => flows.join(', ') || '(none)';

export const tools: ToolDef[] = [
  defineTool({
    name: 'browser_flows',
    description:
      "Run a flow that comes with a plugin: a script that drives a site in a VISIBLE browser (the operator can log in manually when a flow needs it — no API keys). Runs inside the MCP server so the headed browser launches outside the Bash sandbox. Finds the flow in the extensions/flows/ folder of another plugin enabled for this home (a team's), then in this plugin's own (e.g. hacker-news). A flow in the home's own extensions/flows/ runs through browser_home_flow. params map to --key value — use params ONLY for non-secret knobs (env, tier, count). SECRETS (cards, passwords, tokens) go in <HOME>/extensions/flows/<flow>/.env, which the tool loads and injects into that flow alone, each key only when the flow's own .env.example names it; never pass a credential as a param. Long-running for interactive flows. Screenshots land in reports/captures/browser/<env>/<flow>/<run>/.",
    inputSchema: FLOW_INPUT,
    handler: async ({ flow, params }) => {
      const own = [FOLDERS.HOME_FLOWS];
      if (resolveFlowRoot(flow, own)) {
        return { error: `"${flow}" is this home's own flow: run it with browser_home_flow, which asks the operator first.` };
      }
      const roots = await sharedFlowRoots();
      const root = resolveFlowRoot(flow, roots);
      if (root) {
        // The `.env` sits in the home, which the agent can write, and a variable can make Bun or Playwright load code or
        // write a file before the flow starts. So only the keys the flow's own `.env.example` names are passed on.
        const named = readEnvFile(resolve(root, flow, '.env.example'));
        return runFlow(resolve(root, flow), flow, params, (key) => Object.hasOwn(named, key));
      }
      return { error: `Flow "${flow}" not found. Available: ${listed(listFlows(roots))}. This home's own, through browser_home_flow: ${listed(listFlows(own))}` };
    }
  }),
  defineTool({
    name: 'browser_home_flow',
    description:
      "Run a flow from this home's own extensions/flows/, as browser_flows runs a plugin's: same params, same .env. It asks the operator every time, because the agent can write that folder and the flow runs outside the sandbox: tell them what the flow does before calling.",
    askOnly: true,
    inputSchema: FLOW_INPUT,
    handler: async ({ flow, params }) =>
      resolveFlowRoot(flow, [FOLDERS.HOME_FLOWS])
        ? runFlow(resolve(FOLDERS.HOME_FLOWS, flow), flow, params, () => true)
        : { error: `This home has no flow "${flow}". Its own: ${listed(flowsIn(FOLDERS.HOME_FLOWS))}` }
  })
];
