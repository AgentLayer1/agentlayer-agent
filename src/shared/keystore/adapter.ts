import { system } from '@/shared/keystore/adapters/system';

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

export const ADAPTERS = { system } as const satisfies Record<string, KeystoreAdapter>;

export type AdapterName = keyof typeof ADAPTERS;

/** Where a key's value lives: in `secrets/.env` itself, or in an adapter's store. */
export type Location = 'file' | AdapterName;

export const isAdapterName = (name: string): name is AdapterName => Object.hasOwn(ADAPTERS, name);

const PREFIX = '@secret:';

export type SecretValue =
  | { kind: 'plain' }
  | { kind: 'ref'; adapter: AdapterName }
  | { kind: 'invalid'; reason: string };

/** Only a value starting `@secret:` is a reference, and one that isn't exactly `@secret:<known adapter>` is never a value. */
export const parseSecretValue = (value: string): SecretValue => {
  if (!value.startsWith(PREFIX)) {
    return { kind: 'plain' };
  }
  const adapter = value.slice(PREFIX.length);
  return isAdapterName(adapter)
    ? { kind: 'ref', adapter }
    : {
        kind: 'invalid',
        reason: `its line isn't ${PREFIX}<adapter> for a known adapter (${Object.keys(ADAPTERS).join(', ')})`
      };
};

export type SecretRef = Extract<SecretValue, { kind: 'ref' }>;

export const secretRef = (adapter: AdapterName): string => `${PREFIX}${adapter}`;
