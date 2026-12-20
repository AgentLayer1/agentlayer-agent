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

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// What the page can do depends on where it is shown. Every host-specific rule lives here.
const hostOf = (name) => {
  const cmuxSurfaces = (entry) => [['Runner', entry.heartbeat], ['Console', entry.console]]
    .filter(([, place]) => place && UUID.test(place.workspaceId) && UUID.test(place.surfaceId))
    .map(([label, place]) => link(label, `cmux://workspace/${place.workspaceId}/surface/${place.surfaceId}`));
  const cmux = name === 'cmux';
  return {
    name: name || 'browser',
    surfacesLabel: cmux ? 'Open in cmux' : '',
    surfaces: (entry) => (cmux ? cmuxSurfaces(entry) : []),
    // A host that can run commands supplies this; until one does, commands are copied for a terminal.
    run: null
  };
};

const routeAction = (action, entry, options, platform) => {
  if (action.line) {
    return { kind: 'run', text: action.line, label: action.label, hint: 'Paste in the terminal to run' };
  }
  const url = URL.parse(action.href);
  if (!url) { return { kind: 'blocked' }; }
  if (url.protocol === 'cmux:' && hostOf(options.host).surfaces(entry).some((target) => target.href === url.href)) {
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
    return { kind: 'copy', text: path, label: 'Folder path', hint: 'Finder · ⇧⌘G, paste, then Return' };
  }
  if (/^win/i.test(platform)) {
    path = path.replace(/^\/(?=[A-Za-z]:)/, '').replaceAll('/', '\\');
  }
  return { kind: 'copy', text: path, label: 'Folder path', hint: 'Paste into your file manager’s address bar' };
};

const sidebarActions = (getEntry) => {
  const toast = document.getElementById('toast');
  let timer;
  const notify = (title, hint) => {
    clearTimeout(timer);
    toast.replaceChildren(title, h('small', null, hint));
    toast.classList.add('show');
    timer = setTimeout(() => toast.classList.remove('show'), 3500);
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
    const host = hostOf(options.host);
    if (route.kind === 'run') { return host.run ? host.run(route) : copy(route); }
    if (route.kind === 'copy') { return copy(route); }
    if (route.kind === 'browser') { window.open(route.href, '_blank', 'noopener'); return; }
    if (route.kind === 'app') { location.assign(route.href); return; }
    notify('Can’t open this link', 'Unsupported destination');
  };
};
