'use strict';

const VIEWS = [
  { route: 'inbox', section: 'inbox', key: '1' },
  { route: 'jobs', section: 'jobs', key: '2' },
  { route: 'work:projects', section: 'projects', key: '3' },
  { route: 'work:goals', section: 'goals' },
  { route: 'reports', section: 'reports', key: '4' },
  { route: 'recent', section: 'recent', key: '5' }
];
const OPEN_FIRST = 'inbox:open';

// One read of the page's address. The hash wins over the query, so a host can pass options either way:
// `#agent=Ada&view=jobs&host=cmux`, or the short forms `#jobs` and `#Ada`.
const readLocation = (url = new URL(location.href)) => {
  const hash = new URLSearchParams(url.hash.slice(1).replace('?', '&'));
  const get = (name) => hash.get(name) || url.searchParams.get(name) || '';
  const token = hash.keys().next().value || '';
  const isView = token === OPEN_FIRST || VIEWS.some((view) => view.route === token);
  const bare = token && !isView && !url.hash.includes('=') ? token : '';
  return { agent: get('agent') || bare, view: get('view') || (isView ? token : ''), host: get('host'), folder: get('folder') };
};
// Another agent's own page, with this page's host and folder options carried over.
const agentPageHref = (page, view) => {
  const { host, folder } = readLocation();
  const hash = new URLSearchParams(Object.entries({ view, host, folder }).filter(([, value]) => value)).toString();
  return hash ? page + '#' + hash : page;
};

// What the page can do depends on where it is shown. The links to a host's own places come from the feed, where each
// workstation puts its own under its name; every other host-specific rule lives here.
const hostOf = (name) => ({
  name: name || 'browser',
  places: (entry) => {
    const places = entry.places && Object.hasOwn(entry.places, name) ? entry.places[name] : null;
    return { label: places?.label || '', links: (places?.links || []).map((place) => link(place.label, place.href)) };
  }
});

// A helper beside the page (in cmux, the home's heartbeat runner) takes the clicks the page can't act on: it waits on
// pending(), takes the outbox and answers each. While none has attached lately, those clicks are copied instead.
const BRIDGE_FRESH_MS = 45_000;
// A click left untaken this long is dropped, so a helper that comes back never runs an old Start.
const BRIDGE_EXPIRES_MS = 30_000;
const agentlayerBridge = (() => {
  const state = { seenAt: 0, next: 1 };
  const outbox = [];
  const waiting = new Map();
  const answer = ({ n, ok, line }) => {
    waiting.get(n)?.(ok, line);
    waiting.delete(n);
  };
  return {
    live: () => Date.now() - state.seenAt < BRIDGE_FRESH_MS,
    send: (item, onAnswer) => {
      const n = state.next++;
      outbox.push({ ...item, n, at: Date.now() });
      waiting.set(n, onAnswer);
    },
    attach: () => { state.seenAt = Date.now(); return 'attached'; },
    pending: () => outbox.length > 0,
    take: () => {
      state.seenAt = Date.now();
      const taken = outbox.splice(0);
      const fresh = taken.filter((item) => state.seenAt - item.at < BRIDGE_EXPIRES_MS);
      taken.filter((item) => !fresh.includes(item)).forEach(({ n }) => answer({ n, ok: false, line: 'Too old to run; click again.' }));
      return JSON.stringify(fresh.map(({ n, line, open }) => ({ n, line, open })));
    },
    answer
  };
})();
window.agentlayerBridge = agentlayerBridge;

// The console's line for a button, which a bridge runs; the bridge builds a session's prompt itself from its topic.
const BRIDGE_GROUPS = [
  { verbs: ['start', 'later', 'dismiss'], line: (verb, id) => `messages decide ${verb} ${id}` },
  { verbs: ['run', 'pause', 'resume', 'clear'], line: (verb, id) => `responsibility ${verb} ${id}` },
  { verbs: ['look', 'turn-on', 'discuss'], line: (verb, id) => `session ${verb} ${id}` }
];
const bridgeLine = ({ verb, id }) => BRIDGE_GROUPS.find((group) => group.verbs.includes(verb))?.line(verb, id) || '';

const routeAction = (action, entry, options, platform) => {
  if (action.line) {
    return { kind: 'run', text: action.line, label: action.label, hint: 'Paste in the terminal to run', bridge: bridgeLine(action) };
  }
  const url = URL.parse(action.href);
  if (!url) { return { kind: 'blocked' }; }
  if (hostOf(options.host).places(entry).links.some((target) => target.href === url.href)) {
    return { kind: 'app', href: url.href };
  }
  if (url.protocol === 'https:' || url.protocol === 'http:') {
    return { kind: 'browser', href: url.href };
  }
  if (url.protocol !== 'file:' || url.hostname) { return { kind: 'blocked' }; }

  let path;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return { kind: 'blocked' };
  }
  const home = entry.home.replace(/\/?$/, '/');
  const folder = entry.folder === action.href || entry.projects.some((project) => project.folder === action.href);
  if (!folder) {
    return path.startsWith(home)
      ? { kind: 'browser', href: url.href }
      : { kind: 'copy', text: path, label: 'Path', hint: 'Outside the agent’s folder, so it isn’t opened here' };
  }
  if (options.folder === 'vscode') {
    return { kind: 'app', href: 'vscode://file' + url.pathname.replace(/\/?$/, '/') };
  }
  if (/mac/i.test(platform)) {
    if (options.folder === 'shortcut') {
      return { kind: 'app', href: 'shortcuts://run-shortcut?name=Open%20Folder%20in%20Finder&input=text&text=' + encodeURIComponent(path) };
    }
    return { kind: 'copy', text: path, label: 'Folder path', hint: 'Finder · ⇧⌘G, paste, then Return', folder: url.href };
  }
  if (/^win/i.test(platform)) {
    path = path.replace(/^\/(?=[A-Za-z]:)/, '').replaceAll('/', '\\');
  }
  return { kind: 'copy', text: path, label: 'Folder path', hint: 'Paste into your file manager’s address bar' };
};

const sidebarActions = (getEntry) => {
  const toast = document.getElementById('toast');
  let timer;
  const hide = () => toast.classList.remove('show');
  const notify = (title, hint) => {
    clearTimeout(timer);
    toast.classList.remove('status');
    toast.replaceChildren(title, h('small', null, hint));
    toast.classList.add('show');
    timer = setTimeout(hide, 3500);
  };
  // One toast for a handed-over click: its mark spins until the answer, then the same toast says how it went.
  const progress = (title) => {
    clearTimeout(timer);
    const mark = h('span', { class: 'toast-mark busy', 'aria-hidden': 'true' });
    const hint = h('small', null, 'Sending to the agent…');
    toast.replaceChildren(h('span', { class: 'toast-title' }, mark, title), hint);
    toast.classList.add('show', 'status');
    const settle = (ok, line) => {
      // A newer toast took its place: this answer has nowhere to show.
      if (!mark.isConnected) { return; }
      clearTimeout(timer);
      mark.className = 'toast-mark ' + (ok ? 'ok' : 'failed');
      mark.textContent = ok ? '✓' : '!';
      hint.textContent = line;
      timer = setTimeout(hide, 3500);
    };
    timer = setTimeout(() => settle(false, 'No answer from the heartbeat.'), BRIDGE_EXPIRES_MS + 5000);
    return settle;
  };
  const copy = async ({ text, label, hint }) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(label + ' copied', hint);
    } catch {
      clearTimeout(timer);
      const area = h('textarea', { readonly: true, 'aria-label': 'Copy manually' });
      area.value = text;
      toast.replaceChildren('Copy manually', area, h('small', null, hint),
        h('button', { class: 'btn', onclick: () => toast.classList.remove('show') }, 'Done'));
      toast.classList.add('show');
      area.select();
    }
  };
  return (action) => {
    const entry = getEntry();
    if (!entry) { return; }
    const options = readLocation();
    const route = routeAction(action, entry, options, navigator.platform);
    const handOver = route.kind === 'run' ? route.bridge && { line: route.bridge } : route.folder && { open: route.folder };
    if (handOver && agentlayerBridge.live()) {
      agentlayerBridge.send(handOver, progress(route.kind === 'run' ? route.label : 'Folder'));
      return;
    }
    if (route.kind === 'run' || route.kind === 'copy') { return copy(route); }
    if (route.kind === 'browser') { window.open(route.href, '_blank', 'noopener'); return; }
    if (route.kind === 'app') { location.assign(route.href); return; }
    notify('Can’t open this link', 'Unsupported destination');
  };
};
