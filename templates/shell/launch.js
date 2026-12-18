// Written by AgentLayer at every session start, so edits here are replaced. The `agent` shell command runs it to choose
// the Claude account this agent starts with, and passes what it prints to `claude --settings`: nothing, the path of
// .env.claude.json beside it, or that file's settings with each "@secret:system" value read from the system secret store.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const file = join(import.meta.dir, '.env.claude.json');
const home = realpathSync(dirname(dirname(import.meta.dir)));

const stored = async (key) => {
  const value = (await Bun.secrets.get({ service: `AgentLayer: ${basename(home)}`, name: `${key} (${home})` }))?.trim();
  if (!value) {
    throw new Error(`${key} isn't in the system secret store for ${home}`);
  }
  return value;
};

const settingsArgument = async () => {
  if (!existsSync(file)) {
    return '';
  }
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  const env = Object.entries(settings.env ?? {});
  if (!env.some(([, value]) => value === '@secret:system')) {
    return file;
  }
  const resolved = await Promise.all(
    env.map(async ([key, value]) => [key, value === '@secret:system' ? await stored(key) : value])
  );
  return JSON.stringify({ ...settings, env: Object.fromEntries(resolved) });
};

await settingsArgument().then(
  (argument) => argument && console.log(argument),
  (err) => {
    console.error(`agent: ${err instanceof Error ? err.message : String(err)}. Nothing was started.`);
    process.exitCode = 1;
  }
);
