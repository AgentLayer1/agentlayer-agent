/**
 * `text` single-quoted for a POSIX shell, so it is taken as written. Imports nothing, so the cmux sidebar's bundle can
 * include it.
 */
export const shellQuoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
