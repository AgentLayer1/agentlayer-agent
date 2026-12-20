/**
 * `text` single-quoted for a POSIX shell, so it is taken as written.
 */
export const shellQuoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
