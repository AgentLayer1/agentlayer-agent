import { system } from '@/keystore/adapters/system';
import type { KeystoreAdapter } from '@/keystore/contract';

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
