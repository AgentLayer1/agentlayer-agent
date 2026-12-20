// Pure helpers only; the CLI runner, which takes `$`, is run-cli.ts.

const LOG_LINE = /^\d{4}-\d{2}-\d{2}T/;

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The plugin's CLI is `src/cli.ts`, the file its hooks run. */
export const cliArgv = (pluginRoot: string, args: readonly string[]): string[] => ['bun', `${pluginRoot}/src/cli.ts`, ...args];

/**
 * The CLI's first stderr line that isn't a timestamped log line, else a generic exit message.
 */
export const cliError = (stderr: string, args: readonly string[], exitCode: number): Error =>
  new Error(
    stderr.split('\n').find((line) => line.trim() && !LOG_LINE.test(line)) ?? `${args.join(' ')} exited ${exitCode}`
  );
