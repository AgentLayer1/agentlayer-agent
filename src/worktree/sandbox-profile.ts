import { homedir } from 'node:os';
import { join } from 'node:path';

interface ProfileInput {
  /** Real paths (symlinks resolved): Seatbelt matches the resolved path, so `/var/...` never matches `/private/var/...`. */
  checkout: string;
  scratch: string;
  /** The package manager's store and caches, outside the checkout. */
  extraWritable?: string[];
  home?: string;
}

/**
 * The Seatbelt profile a dependency install runs under. It starts from nothing allowed, then opens the system services
 * a toolchain needs, reads except secrets, writes to the checkout, a scratch dir and `extraWritable` only, and any host
 * on port 443 with DNS, which a registry needs and nothing narrows to the registry.
 */
export const installProfile = ({ checkout, scratch, extraWritable = [], home = homedir() }: ProfileInput): string =>
  [
    '(version 1)',
    // Tagged so a refusal can be found in the system log (the full path, since zsh has a `log` of its own):
    // /usr/bin/log show --last 30m --style compact --predicate 'eventMessage CONTAINS "agent-install"'
    '(deny default (with message "agent-install"))',
    ...BASE_RULES,
    ...TOOLCHAIN_RULES,
    '',
    '(allow file-read*)',
    `(deny file-read* ${SECRET_DIRS.map((dir) => subpath(join(home, dir))).join(' ')} ${SECRET_FILES.map((file) => literal(join(home, file))).join(' ')} ${SECRET_PATTERNS.map(regex).join(' ')})`,
    `(allow file-write* ${[checkout, scratch, ...extraWritable].map(subpath).join(' ')} ${DEVICE_WRITES})`,
    // Untracked and run outside any sandbox later (git hooks, git config, editor and agent settings).
    `(deny file-write* ${[join(checkout, '.git'), ...EXECUTED_LATER.map((name) => join(checkout, name))].map(subpath).join(' ')})`,
    // Renamed or hard-linked, a secret would read under a name no rule matches.
    `(deny file-write* ${SECRET_PATTERNS.map(regex).join(' ')})`,
    '(allow file-read* (regex #"/\\.env\\.example$"))',
    // A package can ship a .env (dotenv-cli does): installing it is no secret. Seatbelt matches the real path, so the
    // checkout's own .env linked in here is still refused.
    `(allow file-read* file-write* (require-all (require-any ${[checkout, ...extraWritable].map(subpath).join(' ')}) ${regex(PACKAGE_ENV)}))`,
    '',
    '(allow system-socket (socket-domain AF_UNIX))',
    ...[checkout, scratch].flatMap((path) => [
      `(allow network-bind (local unix-socket ${subpath(path)}))`,
      `(allow network-outbound (remote unix-socket ${subpath(path)}))`
    ]),
    '(allow network-outbound (remote ip "*:443") (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))',
    // Go's TLS verifies certificates through trustd.
    '(allow mach-lookup (global-name "com.apple.trustd.agent"))',
    ''
  ].join('\n');

const quote = (path: string): string => `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const subpath = (path: string): string => `(subpath ${quote(path)})`;
const literal = (path: string): string => `(literal ${quote(path)})`;
const regex = (pattern: string): string => `(regex #"${pattern}")`;

/**
 * What any toolchain needs from macOS under a deny-by-default profile. Ported from the base profile of Anthropic's
 * sandbox-runtime (github.com/anthropic-experimental/sandbox-runtime, Apache-2.0, Copyright 2025 Anthropic), itself
 * based on Chrome's sandbox policy, without Launch Services: an install never opens an app or a URL.
 */
const BASE_RULES = [
  '(allow process-exec)',
  '(allow process-fork)',
  '(allow process-info* (target same-sandbox))',
  '(allow signal (target same-sandbox))',
  '(allow mach-priv-task-port (target same-sandbox))',
  '(allow user-preference-read)',
  `(allow mach-lookup ${[
    'com.apple.audio.systemsoundserver',
    'com.apple.distributed_notifications@Uv3',
    'com.apple.FontObjectsServer',
    'com.apple.fonts',
    'com.apple.logd',
    'com.apple.lsd.mapdb',
    'com.apple.PowerManagement.control',
    'com.apple.system.logger',
    'com.apple.system.notification_center',
    'com.apple.system.opendirectoryd.libinfo',
    'com.apple.system.opendirectoryd.membership',
    'com.apple.bsd.dirhelper',
    'com.apple.securityd.xpc',
    'com.apple.SecurityServer'
  ]
    .map((name) => `(global-name "${name}")`)
    .join(' ')})`,
  '(allow ipc-posix-shm)',
  '(allow ipc-posix-sem)',
  '(allow iokit-open (iokit-registry-entry-class "IOSurfaceRootUserClient") (iokit-registry-entry-class "RootDomainUserClient") (iokit-user-client-class "IOSurfaceSendRight"))',
  '(allow iokit-get-properties)',
  '(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))',
  `(allow sysctl-read ${[
    ...[
      'hw.activecpu',
      'hw.busfrequency_compat',
      'hw.byteorder',
      'hw.cacheconfig',
      'hw.cachelinesize_compat',
      'hw.cpufamily',
      'hw.cpufrequency',
      'hw.cpufrequency_compat',
      'hw.cputype',
      'hw.l1dcachesize_compat',
      'hw.l1icachesize_compat',
      'hw.l2cachesize_compat',
      'hw.l3cachesize_compat',
      'hw.logicalcpu',
      'hw.logicalcpu_max',
      'hw.machine',
      'hw.memsize',
      'hw.ncpu',
      'hw.nperflevels',
      'hw.packages',
      'hw.pagesize_compat',
      'hw.pagesize',
      'hw.physicalcpu',
      'hw.physicalcpu_max',
      'hw.tbfrequency_compat',
      'hw.vectorunit',
      'kern.argmax',
      'kern.bootargs',
      'kern.hostname',
      'kern.maxfiles',
      'kern.maxfilesperproc',
      'kern.maxproc',
      'kern.ngroups',
      'kern.osproductversion',
      'kern.osrelease',
      'kern.ostype',
      'kern.osvariant_status',
      'kern.osversion',
      'kern.secure_kernel',
      'kern.tcsm_available',
      'kern.tcsm_enable',
      'kern.usrstack64',
      'kern.version',
      'kern.willshutdown',
      'machdep.cpu.brand_string',
      'machdep.ptrauth_enabled',
      'security.mac.lockdown_mode_state',
      'sysctl.proc_cputype',
      'vm.loadavg'
    ].map((name) => `(sysctl-name "${name}")`),
    ...[
      'hw.optional.arm',
      'hw.optional.arm.',
      'hw.optional.armv8_',
      'hw.perflevel',
      'kern.proc.all',
      'kern.proc.pgrp.',
      'kern.proc.pid.',
      'machdep.cpu.',
      'net.routetable.'
    ].map((prefix) => `(sysctl-name-prefix "${prefix}")`)
  ].join(' ')})`,
  // V8 sizes its thread pool with it.
  '(allow sysctl-write (sysctl-name "kern.tcsm_enable"))',
  '(allow distributed-notification-post)',
  `(allow file-ioctl ${['/dev/null', '/dev/zero', '/dev/random', '/dev/urandom', '/dev/dtracehelper', '/dev/tty'].map(literal).join(' ')})`,
  '(allow file-ioctl file-read-data file-write-data (require-all (literal "/dev/null") (vnode-type CHARACTER-DEVICE)))'
];

/** What real installs and builds needed beyond that base: read-only lookups. */
const TOOLCHAIN_RULES = [
  '(allow system-sched (target self))',
  // Every process reads it at startup.
  '(allow sysctl-read (sysctl-name "kern.iossupportversion"))',
  // git, node and turbo check free space before they write.
  '(allow system-info (info-type "vfs.disk-space"))',
  // Node reads the DNS settings even to resolve localhost.
  '(allow mach-lookup (global-name "com.apple.SystemConfiguration.DNSConfiguration"))'
];

/** Claude Code's own sandbox read denials, and a few more, so an install reads nothing a Bash call couldn't. */
const SECRET_DIRS = [
  '.ssh',
  '.aws',
  '.azure',
  '.gnupg',
  '.kube',
  '.okta',
  join('.config', 'gh'),
  join('.config', 'gcloud'),
  join('Library', 'Keychains'),
  '.claude'
];
const SECRET_FILES = [
  '.git-credentials',
  '.npmrc',
  '.pypirc',
  '.vault-token',
  '.terraformrc',
  join('.terraform.d', 'credentials.tfrc.json'),
  join('.docker', 'config.json'),
  '.netrc',
  join('.gem', 'credentials')
];
/** Anywhere on disk: keys and certificates, secrets and credentials folders, wallets, Codex sign-ins, and .env files. */
const SECRET_PATTERNS = [
  '\\.pem$',
  '\\.key$',
  '/secrets(/|$)',
  '/credentials(/|$)',
  '/\\.state/secrets(/|$)',
  '/\\.codex/(account/)?(auth|\\.credentials)\\.json$',
  '/Library/Application Support/.*/(metamask|electrum|exodus|phantom|solflare)[^/]*(/|$)',
  '/\\.env(\\.[^/]+)?$'
];
const PACKAGE_ENV = '/node_modules/(.+/)?\\.env(\\.[^/]+)?$';
const EXECUTED_LATER = ['.vscode', '.idea', '.claude', '.mcp.json', '.husky', '.gitmodules'];

// The install's own terminal only: /dev/ttys* are other sessions' terminals.
const DEVICE_WRITES = [
  literal('/dev/null'),
  literal('/dev/zero'),
  literal('/dev/dtracehelper'),
  literal('/dev/tty'),
  '(regex #"^/dev/fd/")'
].join(' ');
