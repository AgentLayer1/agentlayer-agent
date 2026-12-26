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
// `#view=jobs&host=cmux`, or the short form `#jobs`.
const readLocation = (url = new URL(location.href)) => {
  const hash = new URLSearchParams(url.hash.slice(1).replace('?', '&'));
  const get = (name) => hash.get(name) || url.searchParams.get(name) || '';
  const token = hash.keys().next().value || '';
  const isView = token === OPEN_FIRST || VIEWS.some((view) => view.route === token);
  return { view: get('view') || (isView ? token : ''), host: get('host'), folder: get('folder') };
};

const placesFor = (entry, host) => {
  const places = entry.places && Object.hasOwn(entry.places, host) ? entry.places[host] : null;
  return { label: places?.label || '', links: (places?.links || []).map((place) => link(place.label, place.href)) };
};

// A helper beside the page (in cmux, the home's heartbeat runner) takes the clicks the page can't act on: it waits on
// pending(), then takes them one at a time and answers each. While none has taken lately, those clicks are copied instead.
const BRIDGE_FRESH_MS = 45_000;
// A click left untaken this long is dropped, so a helper that comes back never runs an old Start.
const BRIDGE_EXPIRES_MS = 30_000;
const pagePath = (url) => {
  const address = String(url).split(/[?#]/)[0];
  try { return decodeURIComponent(address); } catch (error) { return address; }
};
const agentlayerBridge = (() => {
  // One id per page load: a surface that reloaded or moved to another page never settles this one's click.
  const doc = Math.random().toString(36).slice(2);
  const state = { seenAt: 0, next: 1 };
  const outbox = [];
  const waiting = new Map();
  const settle = (n, ok, line) => {
    waiting.get(n)?.(ok, line);
    waiting.delete(n);
  };
  return {
    live: () => Date.now() - state.seenAt < BRIDGE_FRESH_MS,
    // `fallback` runs instead when the helper goes before it takes the click.
    send: (item, onAnswer, fallback) => {
      const n = state.next++;
      outbox.push({ ...item, n, at: Date.now(), fallback });
      waiting.set(n, onAnswer);
    },
    // The helper is gone: it no longer counts as here, and every click it never took falls back.
    abandon: () => {
      state.seenAt = 0;
      outbox.splice(0).forEach((item) => { waiting.delete(item.n); item.fallback?.(); });
    },
    pending: () => outbox.length > 0,
    // The helper's check-in: the oldest fresh click, and only for the page it serves, so a helper whose surface now
    // shows another agent's page takes nothing and isn't counted as here.
    take: (page) => {
      if (pagePath(location.href) !== pagePath(page)) { return JSON.stringify({ doc: null }); }
      state.seenAt = Date.now();
      const stale = outbox.filter((item) => state.seenAt - item.at >= BRIDGE_EXPIRES_MS);
      stale.forEach((item) => { outbox.splice(outbox.indexOf(item), 1); settle(item.n, false, 'Too old to run; click again.'); });
      const click = outbox.shift();
      return JSON.stringify({ doc, click: click ? { n: click.n, line: click.line } : null });
    },
    answer: ({ doc: to, n, ok, line }) => {
      if (to === doc) { settle(n, ok, line); }
    }
  };
})();
window.agentlayerBridge = agentlayerBridge;

// A button's line in the click grammar (src/workstations/sidebar/clicks.ts); the bridge builds a session's prompt itself from its topic.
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
  if (placesFor(entry, options.host).links.some((target) => target.href === url.href)) {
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
  // A file of the home opens where the workstation's helper puts it (a tab of the workspace, not the sidebar's own
  // pane); in a plain browser, in a new tab.
  if (!folder) {
    return path.startsWith(home)
      ? { kind: 'browser', href: url.href, label: path.split('/').pop(), bridge: `open ${url.href}` }
      : { kind: 'copy', text: path, label: 'Path', hint: 'Outside the agent’s folder, so it isn’t opened here' };
  }
  if (options.folder === 'vscode') {
    return { kind: 'app', href: 'vscode://file' + url.pathname.replace(/\/?$/, '/') };
  }
  if (/mac/i.test(platform)) {
    if (options.folder === 'shortcut') {
      return { kind: 'app', href: 'shortcuts://run-shortcut?name=Open%20Folder%20in%20Finder&input=text&text=' + encodeURIComponent(path) };
    }
    return { kind: 'copy', text: path, label: 'Folder path', hint: 'Finder · ⇧⌘G, paste, then Return', bridge: `open ${url.href}` };
  }
  if (/^win/i.test(platform)) {
    path = path.replace(/^\/(?=[A-Za-z]:)/, '').replaceAll('/', '\\');
  }
  return { kind: 'copy', text: path, label: 'Folder path', hint: 'Paste into your file manager’s address bar' };
};

// The Mac app showing this page: it takes a click's line and answers how it went, with no runner needed.
const macApp = window.webkit?.messageHandlers?.oppi;

// `runnerLive` says whether the heartbeat view shows a live runner: a click hands over only then, since a runner that
// just stopped still looks attached for a while.
const sidebarActions = (getEntry, runnerLive) => {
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
  const progress = (title) => {
    clearTimeout(timer);
    const mark = h('span', { class: 'toast-mark busy', 'aria-hidden': 'true' });
    const hint = h('small', null, 'Sending to the agent…');
    toast.replaceChildren(h('span', { class: 'toast-title' }, mark, title), hint);
    toast.classList.add('show', 'status');
    const settle = (ok, line) => {
      // A newer toast took its place: only a failure is worth taking it back for.
      if (!mark.isConnected) {
        if (!ok) { notify(title, line); }
        return;
      }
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
  // What a click does in the page itself: with no helper beside it, or when the helper never answers.
  const here = (route) => {
    if (route.kind === 'run' || route.kind === 'copy') { copy(route); }
    else if (route.kind === 'browser') { window.open(route.href, '_blank', 'noopener'); }
    else if (route.kind === 'app') { location.assign(route.href); }
    else { notify('Can’t open this link', 'Unsupported destination'); }
  };
  // The lines the app hasn't answered yet, so a second press never runs one twice.
  const inFlight = new Set();
  // `onDone` runs once a click that was handed over did what it says.
  return (action, onDone) => {
    const entry = getEntry();
    if (!entry) { return; }
    const options = readLocation();
    const route = routeAction(action, entry, options, navigator.platform);
    if (route.bridge && (macApp || (agentlayerBridge.live() && runnerLive()))) {
      if (inFlight.has(route.bridge)) { return; }
      const settle = progress(route.kind === 'copy' ? 'Folder' : route.label);
      const answered = (ok, line) => {
        settle(ok, line);
        if (ok) { onDone?.(); }
      };
      if (macApp) {
        inFlight.add(route.bridge);
        macApp.postMessage(route.bridge)
          .then(({ status, line }) => answered(status !== 'failed', line), (error) => answered(false, String(error?.message || error)))
          .finally(() => inFlight.delete(route.bridge));
      } else {
        agentlayerBridge.send({ line: route.bridge }, answered, () => here(route));
      }
      return;
    }
    here(route);
  };
};
