/** One `.env` line as `KEY=value`: `export` and surrounding quotes dropped; undefined for a blank line, a comment or no key. */
export const parseEnvLine = (line: string): { key: string; value: string } | undefined => {
  const trimmed = line.trim().replace(/^export\s+/, '');
  if (!trimmed || trimmed.startsWith('#')) {
    return undefined;
  }
  const eq = trimmed.indexOf('=');
  const key = eq > 0 ? trimmed.slice(0, eq).trim() : '';
  if (!key) {
    return undefined;
  }
  const value = trimmed.slice(eq + 1).trim();
  const quoted =
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")));
  return { key, value: quoted ? value.slice(1, -1) : value };
};

/** Every key's value, the last line for a key winning. */
export const parseEnvLines = (lines: readonly string[]): Record<string, string> =>
  Object.fromEntries(
    lines
      .map(parseEnvLine)
      .filter((entry) => entry !== undefined)
      .map(({ key, value }) => [key, value])
  );

/** A whole `.env` file's keys and values. */
export const parseEnv = (raw: string): Record<string, string> => parseEnvLines(raw.split('\n'));
