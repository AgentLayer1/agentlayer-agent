'use strict';

// Where the page's files live, set in the HTML when the plugin writes the page, so packaging changes no code.
const metaOf = (name) => document.querySelector(`meta[name="agentlayer:${name}"]`)?.content || '';
const FEED = metaOf('feed') || 'data/';
const HEARTBEAT = metaOf('heartbeat');
const ROSTER = metaOf('roster');

// A page opened from disk can't fetch() its data, but it can load a script: each of these files is a script that
// calls back into window.agentPanel (or, for the heartbeat, sets a global). A host that pushes data itself can call
// the same functions.
const loadScript = (src, onload, onerror) => {
  const script = document.createElement('script');
  script.src = src + (src.includes('?') ? '&' : '?') + 't=' + Date.now();
  script.onload = () => { script.remove(); onload?.(); };
  script.onerror = () => { script.remove(); onerror?.(); };
  document.head.append(script);
};

const watchFeed = (mount, { onEntry, onRoster, onHeartbeat }) => {
  let revision;
  let current;
  const load = (name) => loadScript(FEED + name, null, () => {
    revision = undefined;
    if (!current) { mount.dataset.error = 'Waiting for the sidebar’s data…'; }
  });
  window.agentPanel = {
    rev: (hash) => {
      if (hash === revision) { return; }
      revision = hash;
      load('data.js');
    },
    apply: (entry) => {
      const first = !current;
      current = entry;
      delete mount.dataset.error;
      onEntry(entry, first);
    },
    roster: (agents) => onRoster(Array.isArray(agents) ? agents : [])
  };
  const poll = () => { if (!document.hidden) { load('rev.js'); } };
  const beat = () => {
    if (HEARTBEAT && !document.hidden) { loadScript(HEARTBEAT, () => onHeartbeat(window.agentlayerHeartbeat || null)); }
  };
  const roster = () => { if (ROSTER && !document.hidden) { loadScript(ROSTER); } };
  setInterval(poll, 1000);
  setInterval(beat, 30_000);
  setInterval(() => {
    roster();
    if (current && !document.hidden) { onEntry(current, false); }
  }, 60_000);
  document.addEventListener('visibilitychange', () => { poll(); beat(); });
  poll();
  beat();
  roster();
};
