/**
 * A store a `secrets/.env` line can keep its value in instead of the file: `KEY=@secret:<adapter>`. The adapter finds
 * the value by the home and the key, both passed by the caller and never written in the line: one item per key per
 * home, so a line can't point at another key's item or another home's.
 */
export interface KeystoreAdapter {
  get: (home: string, key: string) => Promise<string | undefined>;
  set: (home: string, key: string, value: string) => Promise<void>;
  /** True when there was an entry to remove. */
  delete: (home: string, key: string) => Promise<boolean>;
}
