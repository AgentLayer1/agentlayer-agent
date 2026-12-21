import { antigravityHost } from '@/hosts/adapters/antigravity/host';
import { claudeHost } from '@/hosts/adapters/claude/host';
import { codexHost } from '@/hosts/adapters/codex/host';
import { isHostName, type HostAdapter, type HostName } from '@/hosts/contract';

const BY_NAME: Record<HostName, HostAdapter> = { claude: claudeHost, codex: codexHost, antigravity: antigravityHost };

export const HOSTS: readonly HostAdapter[] = Object.values(BY_NAME);

/**
 * The host a hook verb serves when none is named.
 */
export const DEFAULT_HOST: HostAdapter = claudeHost;

export const host = (name: HostName): HostAdapter => BY_NAME[name];

export const hostNamed = (name: string): HostAdapter | undefined => (isHostName(name) ? BY_NAME[name] : undefined);
