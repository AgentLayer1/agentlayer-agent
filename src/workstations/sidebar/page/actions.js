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

// The view the page's address asks for: `#view=jobs`, or the short form `#jobs`; the hash wins over the query.
const readLocation = (url = new URL(location.href)) => {
  const hash = new URLSearchParams(url.hash.slice(1).replace('?', '&'));
  const get = (name) => hash.get(name) || url.searchParams.get(name) || '';
  const token = hash.keys().next().value || '';
  const isView = token === OPEN_FIRST || VIEWS.some((view) => view.route === token);
  return { view: get('view') || (isView ? token : '') };
};

// A button's line in the click grammar (src/workstations/sidebar/clicks.ts); the plugin builds a session's prompt itself
// from its topic.
const CLICK_GROUPS = [
  { verbs: ['start', 'later', 'dismiss'], line: (verb, id) => `messages decide ${verb} ${id}` },
  { verbs: ['answer'], line: (verb, id) => `messages answer ${id}` },
  { verbs: ['run', 'pause', 'resume', 'clear'], line: (verb, id) => `responsibility ${verb} ${id}` },
  { verbs: ['look', 'turn-on', 'discuss'], line: (verb, id) => `session ${verb} ${id}` }
];
const clickLine = ({ verb, id }) => CLICK_GROUPS.find((group) => group.verbs.includes(verb))?.line(verb, id) || '';

const routeAction = (action, entry, platform) => {
  if (action.copy) { return { kind: 'copy', text: action.copy, label: action.label, hint: 'Paste it where you send it' }; }
  if (action.line) {
    return { kind: 'run', text: action.line, label: action.label, hint: 'Paste in the terminal to run', click: clickLine(action) };
  }
  const url = URL.parse(action.href);
  if (!url) { return { kind: 'blocked' }; }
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
  // The app opens a file of the home in the operator's app for it; a plain browser, in a new tab.
  if (!folder) {
    return path.startsWith(home)
      ? { kind: 'browser', href: url.href, label: path.split('/').pop(), click: `open ${url.href}` }
      : { kind: 'copy', text: path, label: 'Path', hint: 'Outside the agent’s folder, so it isn’t opened here' };
  }
  if (/mac/i.test(platform)) {
    return { kind: 'copy', text: path, label: 'Folder path', hint: 'Finder · ⇧⌘G, paste, then Return', click: `open ${url.href}` };
  }
  if (/^win/i.test(platform)) {
    path = path.replace(/^\/(?=[A-Za-z]:)/, '').replaceAll('/', '\\');
  }
  return { kind: 'copy', text: path, label: 'Folder path', hint: 'Paste into your file manager’s address bar' };
};

// The Mac app showing this page: it takes a click's line and answers how it went.
const macApp = window.webkit?.messageHandlers?.oppi;
// Longer than the app waits for the plugin, so its own answer always comes first.
const ANSWER_MS = 35_000;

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
  const progress = (title) => {
    clearTimeout(timer);
    const mark = h('span', { class: 'toast-mark busy', 'aria-hidden': 'true' });
    const hint = h('small', null, 'Working on it…');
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
    timer = setTimeout(() => settle(false, 'No answer yet.'), ANSWER_MS);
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
      // The app's page has no clipboard of its own to write, but a press may still copy what is selected.
      document.body.append(area);
      area.select();
      const isCopied = document.execCommand?.('copy');
      area.remove();
      if (isCopied) {
        notify(label + ' copied', hint);
        return;
      }
      toast.replaceChildren('Copy manually', area, h('small', null, hint),
        h('button', { class: 'btn', onclick: () => toast.classList.remove('show') }, 'Done'));
      toast.classList.add('show');
      area.select();
    }
  };
  // What a click does in the page itself, outside the app.
  const here = (route) => {
    if (route.kind === 'run' || route.kind === 'copy') { copy(route); }
    else if (route.kind === 'browser') { window.open(route.href, '_blank', 'noopener'); }
    else { notify('Can’t open this link', 'Unsupported destination'); }
  };
  // The lines the app hasn't answered yet, so a second press never runs one twice.
  const inFlight = new Set();
  // `onRequested` runs once the plugin took a click on for later, not when it said there was nothing to do.
  return (action, onRequested) => {
    const entry = getEntry(action.home);
    if (!entry) { return; }
    const route = routeAction(action, entry, navigator.platform);
    if (!macApp || !route.click) {
      here(route);
      return;
    }
    // On the page of every agent a click also says whose it is; the app runs it in that home.
    const message = action.home ? { line: route.click, home: action.home } : route.click;
    const sent = JSON.stringify(message);
    if (inFlight.has(sent)) { return; }
    inFlight.add(sent);
    const settle = progress(route.kind === 'copy' ? 'Folder' : route.label);
    const answered = (status, line) => {
      inFlight.delete(sent);
      settle(status !== 'failed', line);
      if (status === 'requested') { onRequested?.(); }
    };
    macApp.postMessage(message)
      .then(({ status, line }) => answered(status, line), (error) => answered('failed', String(error?.message || error)));
  };
};
