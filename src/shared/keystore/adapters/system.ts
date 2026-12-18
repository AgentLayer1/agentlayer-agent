import type { KeystoreAdapter } from '@/shared/keystore/adapter';
import { existingTarget } from '@/shared/paths';
import { basename, resolve } from 'node:path';

/**
 * The system secret store through `Bun.secrets`: Keychain on macOS, Credential Manager on Windows, the Secret Service on
 * Linux. An item's service is `AgentLayer: <folder>`, which Keychain Access shows as both Name and Where (Bun sets no
 * separate label), and its account is `<KEY> (<home path>)`, so two homes with one folder name stay apart. The home is
 * canonical (absolute, symlinks resolved), so one home has one item per key however it was named, and it comes from the
 * caller, never a line, so no line can reach another home's item or another app's. The only module that may call
 * `Bun.secrets` (`contracts/secret-store-access.test.ts`), besides the `agent` launcher, which names its items alike
 * (`templates/shell/launch.js`, held to this by its test).
 */
const item = (home: string, key: string): { service: string; name: string } => {
  const canonical = existingTarget(resolve(home));
  return { service: `AgentLayer: ${basename(canonical)}`, name: `${key} (${canonical})` };
};

export const system: KeystoreAdapter = {
  get: async (home, key) => (await Bun.secrets.get(item(home, key))) ?? undefined,
  set: (home, key, value) => {
    // `persist: 'local'` keeps a Windows credential on this PC rather than roaming with a domain profile. Bun's types
    // predate the option, so it travels in a variable instead of a literal.
    const options = { ...item(home, key), value, persist: 'local' };
    return Bun.secrets.set(options);
  },
  delete: (home, key) => Bun.secrets.delete(item(home, key))
};
