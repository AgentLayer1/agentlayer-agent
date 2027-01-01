'use strict';

// Where the page's files live, set in the HTML when the plugin writes the page, so packaging changes no code.
const metaOf = (name) => document.querySelector(`meta[name="agentlayer:${name}"]`)?.content || '';
const FEED = metaOf('feed') || 'data/';
const HEARTBEAT = metaOf('heartbeat');

// A page opened from disk can't fetch() its data, but it can load a script: each of these files is a script that
// calls back into window.agentPanel (or, for the heartbeat, sets a global).
const loadScript = (src, onload, onerror) => {
  const script = document.createElement('script');
  script.src = src + (src.includes('?') ? '&' : '?') + 't=' + Date.now();
  script.onload = () => { script.remove(); onload?.(); };
  script.onerror = () => { script.remove(); onerror?.(); };
  document.head.append(script);
};

const watchFeed = (mount, { onEntry, onEveryone, onHeartbeat, waiting }) => {
  // The Mac app hands the data in as values and gets back how many items wait, so no file of the home runs as code in it.
  // A page out of view only counts, and draws once it is seen: changing one WebKit has never shown leaves a screen timer
  // running for as long as it stays hidden, and the app keeps one page per agent open for days.
  if (macApp) {
    let latest;
    let drawn = false;
    const draw = () => {
      if (document.hidden || !latest) { return; }
      if (latest.agents) { onEveryone(latest.agents, !drawn); }
      else {
        onHeartbeat(latest.heartbeat);
        onEntry(latest.entry, !drawn);
      }
      drawn = true;
    };
    window.agentPanel = {
      show: (entry, heartbeat) => {
        latest = { entry, heartbeat };
        draw();
        return waiting(entry, heartbeat);
      },
      // Each agent's id in the app, its entry and its heartbeat.
      showAll: (agents) => {
        latest = { agents };
        draw();
        return agents.reduce((sum, agent) => sum + waiting(agent.entry, agent.heartbeat), 0);
      }
    };
    document.addEventListener('visibilitychange', draw);
    return;
  }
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
    }
  };
  // The heartbeat is read as often as the data, so a stopped one shows within a second.
  const poll = () => {
    if (document.hidden) { return; }
    load('rev.js');
    if (HEARTBEAT) { loadScript(HEARTBEAT, () => onHeartbeat(window.agentlayerHeartbeat || null)); }
  };
  setInterval(poll, 1000);
  setInterval(() => {
    if (current && !document.hidden) { onEntry(current, false); }
  }, 60_000);
  document.addEventListener('visibilitychange', poll);
  poll();
};
