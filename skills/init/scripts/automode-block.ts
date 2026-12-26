#!/usr/bin/env bun
/**
 * The recommended user-global auto-mode block, generated from the init skill's
 * printed JSON (the source of truth) with `<HOME_DIR>` substituted — so no skill
 * has to transcribe a two-kilobyte rule by hand. `--check` compares the operator's
 * `~/.claude/settings.json` rule by rule (matched by the rule's name, judged by
 * exact text) and lists what needs replacing, down to the sentences that changed.
 * `--out` writes a readable note the operator can open after the session.
 * Print-only: this never writes the operator's settings.
 *
 * Usage: automode-block.ts --home <dir> [--check] [--out <file>] [--settings <file>]
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readUserSettings, userSettingsPath } from '../../../src/home/settings-scope';
import { mkdirSync, writeFileSync } from '../../../src/shared/home-files';
import { pluginName } from '../../../src/shared/naming';
import { expandTilde } from '../../../src/shared/paths';
import { fencedJsonAfter } from './fenced-json';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};
const home = flag('home');
if (!home) {
  process.stderr.write('usage: automode-block.ts --home <dir> [--check] [--out <file>] [--settings <file>]\n');
  process.exit(2);
}

interface AutoModeBlock {
  bashEditDiffEnabled: boolean;
  skipWorkflowUsageWarning: boolean;
  permissions?: { defaultMode?: string };
  autoMode: { environment: string[]; allow: string[]; soft_deny: string[] };
}
const canonical = fencedJsonAfter<AutoModeBlock>(
  readFileSync(resolve(import.meta.dir, '..', 'references', 'playbooks', 'settings.md'), 'utf-8')
    .split('<HOME_DIR>')
    .join(home),
  '### Offer the auto-mode knowledge-base exception'
);

const settingsPath = flag('settings') ?? userSettingsPath();
const userFile = readUserSettings(settingsPath);
const settings = userFile.settings as {
  bashEditDiffEnabled?: boolean;
  skipWorkflowUsageWarning?: boolean;
  permissions?: { defaultMode?: string };
  autoMode?: Partial<Record<'allow' | 'soft_deny' | 'environment', string[]>>;
};
const mine = settings.autoMode ?? {};

// A rule is identified by its leading name ("Agent Knowledge Base: …", "Identity File
// Replacement [named+specifics — …]: …") and judged by its full text. `environment` is
// left alone on purpose: operators extend it per home, so it has no canonical text.
const ruleName = (rule: string): string => rule.split(/[:[]/)[0].trim();
const sentences = (text: string): string[] => text.split(/(?<=[.;])\s+/);
const changedSentences = (before: string, after: string): { old: string; new: string }[] => {
  const a = sentences(before);
  const b = sentences(after);
  return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => i)
    .filter((i) => a[i] !== b[i])
    .map((i) => ({ old: a[i] ?? '', new: b[i] ?? '' }));
};

const LISTS = ['allow', 'soft_deny'] as const;
const rules = LISTS.flatMap((list) =>
  canonical.autoMode[list]
    .filter((text) => text !== '$defaults')
    .map((text) => {
      const current = (mine[list] ?? []).find((rule) => ruleName(rule) === ruleName(text));
      const state = current === undefined ? 'missing' : current === text ? 'current' : 'stale';
      return { list, name: ruleName(text), state, text, changes: current ? changedSentences(current, text) : [] };
    })
);
const adopted = LISTS.some((list) => (mine[list] ?? []).some((rule) => rule !== '$defaults'));
// The entries themselves are the operator's, but the rules only see this home once that list names it.
// Compared as paths, so `…/Oppi` isn't listed by `…/Oppi-old`, and a `~/…` spelling still counts.
const listedHomes = (entry: string): string[] =>
  (entry.slice('Agent homes:'.length).split(' — ')[0] ?? '')
    .split(/,|\s+and\s+/)
    .map((path) => path.trim())
    .filter(Boolean)
    .map((path) => resolve(expandTilde(path)));
const homePath = resolve(expandTilde(home));
const homeListed = (mine.environment ?? []).some((entry) => entry.startsWith('Agent homes:') && listedHomes(entry).includes(homePath));
const status = userFile.problem
  ? 'unreadable'
  : !adopted
    ? 'absent'
    : !homeListed || rules.some((rule) => rule.state !== 'current')
      ? 'stale'
      : 'current';
const replacements = rules.filter((rule) => rule.state !== 'current');

const SWITCHES = ['bashEditDiffEnabled', 'skipWorkflowUsageWarning'] as const;
const unset = userFile.problem ? [] : SWITCHES.filter((key) => settings[key] === undefined);
/** The instruction and the lines, ready to show; null when the operator has set every switch, either way. */
const switchesToPaste =
  unset.length === 0
    ? null
    : [
        `Copy ${unset.length === 1 ? 'this line' : 'these lines'} into \`${settingsPath}\`, right after its first \`{\`. ${unset.length === 1 ? 'It belongs' : 'They belong'} in your own settings, which the plugin never edits:`,
        '',
        '```json',
        ...unset.map((key) => `  "${key}": ${canonical[key]},`),
        '```'
      ].join('\n');

const report = {
  status,
  switchesToPaste,
  defaultMode: settings.permissions?.defaultMode ?? null,
  homeListed,
  settingsPath,
  rules: rules.map(({ list, name, state }) => ({ list, name, state })),
  replacements: replacements.map(({ list, name, state, text, changes }) => ({ list, name, state, text, changes })),
  block: canonical
};

const note = (): string => {
  const lines = [
    `# Auto-mode block for ${home}`,
    '',
    `Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC by the ${pluginName()} plugin. The plugin never`,
    `edits \`${settingsPath}\`; every change below is yours to paste.`,
    ''
  ];
  if (status === 'current') {
    lines.push(
      `**Status: current.** Your auto-mode block matches the recommended text.${switchesToPaste ? '' : ' Nothing to do.'}`
    );
  } else if (status === 'unreadable') {
    lines.push(`**Status: unreadable.** ${userFile.problem}. Fix it first, then rerun: whether you have the block can't be told.`);
  } else if (status === 'absent') {
    lines.push(
      '**Status: absent.** You have not adopted the recommended block. Paste the full block at the end of this',
      `note into \`${settingsPath}\` (merge each key at the top level, \`defaultMode\` inside \`permissions\`).`
    );
  } else {
    lines.push(
      `**Status: stale.** ${replacements.length} of ${rules.length} rules need replacing in \`${settingsPath}\`${homeListed ? '' : ', and the list of agent homes needs this one'}.`,
      'Each rule is one long string inside the `autoMode` arrays; replace the whole string.',
      '',
      '## What to change'
    );
    if (!homeListed) {
      lines.push(
        '',
        '### `autoMode.environment` → the string starting `"Agent homes:`',
        '',
        `It doesn't name this home yet. Add \`${home}\` to its list of paths and keep the others: the rules key off`,
        'that entry, so until it names this folder, a session here is not treated as an agent-home session.'
      );
    }
    for (const rule of replacements) {
      lines.push('', `### \`autoMode.${rule.list}\` → the string starting \`"${rule.name}\``, '');
      if (rule.state === 'missing') {
        lines.push('Not in your settings yet — add the string below to that array.', '');
      } else {
        lines.push('Sentences that change:', '');
        for (const change of rule.changes) lines.push(`- OLD: ${change.old}`, `- NEW: ${change.new}`, '');
      }
      lines.push(
        'Full replacement string (paste over the whole entry):',
        '',
        '```json',
        JSON.stringify(rule.text),
        '```'
      );
    }
  }
  if (switchesToPaste && status !== 'absent') {
    lines.push('', '## Switches to add', '', switchesToPaste);
  }
  // The full block is the single-home template. An operator who already has a block has
  // extended its `environment` (more homes, more repos); offering the template whole would
  // invite them to paste over that, so it appears only when there is nothing to lose.
  if (status === 'absent') {
    lines.push('', '## Full recommended block', '', '```json', JSON.stringify(canonical, null, 2), '```');
  } else {
    lines.push(
      '',
      'Your `environment` entries are yours (homes, repos, trust) and are never compared or replaced;',
      'only the named rules are ever checked.'
    );
  }
  lines.push('');
  return lines.join('\n');
};

const out = flag('out');
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, note());
}
const check = args.includes('--check');
if (userFile.problem && !check) {
  // The whole block is only for someone who has none, and that can't be told here.
  process.stderr.write(`${userFile.problem}\n`);
  process.exit(1);
}
process.stdout.write(JSON.stringify(check ? report : canonical, null, 2) + '\n');
