'use strict';

const desk = document.getElementById('desk');
const bar = document.getElementById('bar');
const shortcuts = document.getElementById('shortcuts');
const find = document.getElementById('find');
const input = find.querySelector('input');
// The work card opens on what is underway, when the brain has any.
const state = { work: '', inbox: 'stacks', query: '', open: new Set(['inbox', 'work']), searchOpen: new Set() };
let entry;
let heartbeat = null;
let model;
// Each Run now the heartbeat took, by job, until a tick shows it.
// Each job's Run now this page handed over, by home and job; '' is the home of an agent's own page.
const requested = {};
const requestsOf = (home = '') => (requested[home] ||= {});

const header = document.getElementById('center-header');
const updateHeader = () => header.classList.toggle('scrolled', desk.scrollTop > 6);
desk.addEventListener('scroll', updateHeader, { passive: true });
updateHeader();

const disclosures = () => state.query ? state.searchOpen : state.open;
const remember = () => {
  const open = disclosures();
  desk.querySelectorAll('[data-save]').forEach((el) => {
    if (el.open) { open.add(el.dataset.save); }
    else { open.delete(el.dataset.save); }
  });
};
const picks = () => [...desk.querySelectorAll('[data-pick]')];
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
const canAnimate = () => !document.hidden && !reducedMotion?.matches && typeof desk.animate === 'function';

// The heartbeat's line sweeps twice for a beat, and when the page comes into view, then rests. A page out of view keeps
// no animation at all: it can stay open for days, and WebKit runs a screen timer for each one even while it is hidden.
const pulse = () => {
  const trace = bar.querySelector('.beat:not(.still) .trace');
  if (!trace || !canAnimate() || trace.getAnimations().length) { return; }
  trace.animate([{ strokeDashoffset: 32 }, { strokeDashoffset: -100, offset: .46 }, { strokeDashoffset: -100 }],
    { duration: 3600, iterations: 2 });
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { document.getAnimations?.().forEach((animation) => animation.cancel()); }
  else { pulse(); }
});

desk.addEventListener('click', (event) => {
  const summary = event.target.closest('.mail-row > summary');
  if (!summary || summary.parentElement.open || !canAnimate()) { return; }
  const body = summary.nextElementSibling;
  requestAnimationFrame(() => {
    if (body.isConnected && body.parentElement.open && canAnimate()) {
      body.animate([{ opacity: .35, transform: 'translateY(-3px)' }, { opacity: 1, transform: 'none' }],
        { duration: 200, easing: 'ease-out' });
    }
  });
});

const layout = () => {
  const rows = new Map();
  desk.querySelectorAll('.block, .bundle, #inbox h1, [data-pick], .reveal').forEach((part) => {
    const el = part.closest('.mail-row') || part;
    const section = el.parentElement.closest('section');
    const key = part.dataset.pick || part.dataset.control || part.id || 'inbox-title';
    rows.set(key, { el, pick: part.dataset.pick, section: section?.id, rect: el.getBoundingClientRect() });
  });
  return rows;
};

const animateUpdate = (before, previous) => {
  const after = layout();
  const viewport = desk.getBoundingClientRect();
  const visible = (rect) => rect.bottom > viewport.top && rect.top < viewport.bottom;
  const shifts = new Map();
  const ease = 'cubic-bezier(.2,.85,.25,1)';
  after.forEach(({ el, pick, section, rect }, key) => {
    const old = before.get(key);
    if (!visible(rect) && (!old || !visible(old.rect))) { return; }
    if (!old) {
      if (after.has(section) && !before.has(section)) { return; }
      const fresh = pick && !previous.byKey.has(pick.slice(pick.indexOf('/') + 1));
      el.animate(fresh
        ? [{ opacity: 0, transform: 'translateY(-6px) scale(.99)' }, { opacity: 1, transform: 'none' }]
        : [{ opacity: 0 }, { opacity: 1 }], { duration: fresh ? 280 : 180, easing: ease });
      return;
    }
    const travel = old.rect.top - rect.top;
    const offset = travel - (shifts.get(section) || 0);
    if (Math.abs(offset) > .5 && Math.abs(offset) < viewport.height) {
      shifts.set(key, travel);
      el.animate([{ transform: `translateY(${offset}px)` }, { transform: 'none' }],
        { duration: 320, easing: 'cubic-bezier(.22,1,.36,1)' });
    }
    if (pick) {
      const text = el.querySelector('summary, .subject');
      if (text && text.textContent !== old.el.querySelector('summary, .subject')?.textContent) {
        text.animate([{ opacity: .65 }, { opacity: 1 }], { duration: 200, easing: ease });
      }
    } else {
      const count = el.querySelector('.total, .bundle-count > span');
      if (count && count.textContent !== old.el.querySelector('.total, .bundle-count > span')?.textContent) {
        count.animate([{ opacity: .45, transform: 'translateY(2px)' }, { opacity: 1, transform: 'none' }],
          { duration: 220, easing: ease });
      }
    }
  });

  before.forEach(({ el, pick, rect }, key) => {
    if (!pick || after.has(key) || !visible(rect)) { return; }
    const notice = el.parentElement.matches('.notices');
    const layer = h('div', { class: notice ? 'departing notices' : 'departing', inert: true, 'aria-hidden': 'true' }, el);
    Object.assign(layer.style, { top: rect.top + 'px', left: rect.left + 'px', width: rect.width + 'px', height: rect.height + 'px' });
    desk.after(layer);
    const exit = layer.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-3px) scale(.99)' }],
      { duration: 120, easing: 'ease-out' });
    exit.onfinish = exit.oncancel = () => layer.remove();
  });
};

const sameChildren = (parent, children) => parent.childNodes.length === children.length
  && children.every((child, i) => parent.childNodes[i].isEqualNode(child));

const holdReadingPosition = (before, focused, scroll) => {
  const top = header.getBoundingClientRect().bottom;
  const bottom = shortcuts.getBoundingClientRect().top;
  const visible = [...before.values()].filter(({ rect, pick }) => pick && rect.bottom > top && rect.top < bottom);
  const anchor = visible.find((row) => row.pick === focused)
    || visible.find((row) => row.el.open)
    || (scroll > 0 && visible[0]);
  if (!anchor) { return; }
  const next = picks().find((row) => row.dataset.pick === anchor.pick);
  if (next) { desk.scrollTop += (next.closest('.mail-row') || next).getBoundingClientRect().top - anchor.rect.top; }
};

const clearDepartures = () => desk.parentElement.querySelectorAll('.departing').forEach((el) => el.remove());

const draw = (previous) => {
  const header = deskBar(ui, model);
  const beat = bar.querySelector('.beat');
  if (beat) { beat.title = header[0].querySelector('.beat').title; }
  if (!sameChildren(bar, header)) { bar.replaceChildren(...header); }
  const prior = previous?.source;
  shortcuts.hidden = Boolean(model.isEveryone);
  if (!model.isEveryone && (!prior || prior.folder !== entry.folder || prior.dashboard !== entry.dashboard || prior.roadmap !== entry.roadmap)) {
    shortcuts.replaceChildren(...deskShortcuts(ui, model.data));
  }
  const children = deskView(ui, model, state).filter(Boolean);
  if (prior && sameChildren(desk, children) && (prior === model.source || JSON.stringify(prior) === JSON.stringify(model.source))) { return; }

  clearDepartures();
  const focus = document.activeElement;
  const caret = focus.matches('.words') ? focus.selectionStart : null;
  const focusedRow = focus.closest('.mail-row');
  const pick = focus.dataset.pick || focusedRow?.dataset.save;
  const before = previous ? layout() : null;
  const scroll = desk.scrollTop;
  const anchor = previous ? null : focus.closest('section');
  const anchorTop = anchor?.getBoundingClientRect().top;
  desk.replaceChildren(...children);
  desk.scrollTop = scroll;

  if (before) { holdReadingPosition(before, pick, scroll); }
  const nextAnchor = anchor?.id && document.getElementById(anchor.id);
  if (nextAnchor) { desk.scrollTop += nextAnchor.getBoundingClientRect().top - anchorTop; }
  const nextRow = pick && picks().find((row) => row.dataset.pick === pick);
  let replacement = nextRow;
  if (focusedRow && focus.matches('button')) {
    const index = [...focusedRow.querySelectorAll('button')].indexOf(focus);
    const button = nextRow?.closest('.mail-row')?.querySelectorAll('button')[index];
    if (button?.textContent === focus.textContent) { replacement = button; }
  } else if (focus.dataset.control) {
    replacement = [...desk.querySelectorAll('[data-control]')].find((button) => button.dataset.control === focus.dataset.control);
  }
  replacement?.focus({ preventScroll: true });
  if (caret !== null && replacement?.matches('.words')) { replacement.setSelectionRange(caret, caret); }
  if (before && canAnimate()) { animateUpdate(before, previous); }
};

const openFind = () => {
  find.hidden = false;
  input.focus();
  input.select();
};
const clearSearch = () => {
  input.value = '';
  state.query = '';
  find.hidden = true;
};
// On the page of every agent, each one's entry by its home; on an agent's own, empty.
let everyone = [];
const sidebarAct = sidebarActions((home) => (home ? everyone.find((agent) => agent.home === home)?.entry : entry));
const ui = {
  // What the operator has typed as an answer so far, by card, so new data redraws the field with it.
  words: {},
  act: (action) => {
    sidebarAct(action, () => {
      if (action.verb === 'run') {
        requestsOf(action.home)[action.id] = Date.now();
        if (model.isEveryone) { renderEveryone(false); }
        else { render(false); }
      }
    });
  },
  open: (id) => disclosures().has(id),
  fold: (id) => {
    remember();
    const open = disclosures();
    if (open.has(id)) { open.delete(id); }
    else { open.add(id); }
    draw();
  },
  choose: (id, group) => {
    remember();
    state[id] = group;
    draw();
  },
  jump: (id, key) => {
    remember();
    clearSearch();
    const section = ['goals', 'projects'].includes(id) ? 'work' : id;
    if (section === 'work') { state.work = id === 'work' ? 'priorities' : id; }
    if (id !== 'jobs') { state.open.delete('jobs'); }
    state.open.add(section);
    if (key) { state.open.add(id + '/' + key); }
    draw();
    const row = key && picks().find((item) => item.dataset.pick === id + '/' + key);
    const target = row || document.getElementById(section);
    const visibleTop = desk.getBoundingClientRect().top + parseFloat(getComputedStyle(desk).paddingTop);
    desk.scrollTop += target.getBoundingClientRect().top - visibleTop - (row ? 50 : 0);
    if (row) { row.focus({ preventScroll: true }); }
  },
  settings: () => {
    if (ui.open('jobs')) { ui.fold('jobs'); }
    else { ui.jump('jobs'); }
  },
  search: () => {
    if (!find.hidden && !input.value) { find.hidden = true; return; }
    openFind();
  }
};
input.addEventListener('input', () => {
  remember();
  state.query = input.value.trim();
  state.searchOpen = new Set(searchAreas.map((area) => 'search-' + area));
  draw();
  desk.scrollTop = 0;
});
document.addEventListener('keydown', (event) => {
  if (!model || event.target.matches('textarea')) { return; }
  const { key, target } = event;
  // A number in an open question answers it; typed into the operator's own answer, it is only text.
  if (target.matches('.words') && key !== 'Escape') { return; }
  // The number is for the question of the card in focus: never for one that only stands in the same row.
  const card = target.closest('.related, .inside') || target.closest('.mail-row[open]')?.querySelector('.inside');
  const choice = /^[1-9]$/.test(key) && card?.querySelector(`:scope > .answers [data-answer="${key}"]`);
  if (choice && !event.metaKey && !event.ctrlKey && !event.altKey) {
    choice.click();
    event.preventDefault();
    return;
  }
  if (key === 'Escape') {
    if (!find.hidden) {
      remember();
      clearSearch();
      draw();
    } else if (target.closest('details[open]')) {
      const row = target.closest('details[open]');
      row.open = false;
      row.querySelector('summary').focus();
    } else if (ui.open('jobs')) { ui.settings(); }
    else { return; }
  } else if ((key === '/' && target !== input) || ((event.metaKey || event.ctrlKey) && key.toLowerCase() === 'f')) {
    openFind();
  } else if (key === 'ArrowDown' || key === 'ArrowUp') {
    const rows = picks();
    const index = rows.indexOf(target);
    rows[Math.max(0, Math.min(rows.length - 1, index + (key === 'ArrowDown' ? 1 : -1)))]?.focus();
  } else if (target === input && key === 'Enter') {
    const first = picks()[0];
    first?.focus();
    first?.click();
  } else if (target !== input && !model.isEveryone && VIEWS.some((view) => view.key === key)) {
    ui.jump(VIEWS.find((view) => view.key === key).section);
  } else { return; }
  event.preventDefault();
});

// `fromAddress` applies the address's view, as on first load or a hash change.
const render = (fromAddress) => {
  if (!entry) { return; }
  const { view } = readLocation();
  remember();
  const previous = fromAddress ? null : model;
  model = ideaModel(entry, heartbeat, requestsOf());
  // The agent's name alone, so a workstation's tabs stay narrow enough to show every agent.
  document.title = entry.name;
  const target = fromAddress && VIEWS.find((candidate) => candidate.route === view);
  if (target) {
    ui.jump(target.section);
    return;
  }
  if (fromAddress && view === OPEN_FIRST) {
    clearSearch();
    const item = model.lists.stacks[0]?.items[0];
    if (item) { state.open.add('all/' + item.key); }
  }
  draw(previous);
};

const renderEveryone = (first) => {
  remember();
  const previous = first ? null : model;
  model = everyoneModel(everyone, requestsOf);
  draw(previous);
};

window.addEventListener('hashchange', () => render(true));
watchFeed(desk, {
  onEntry: (next, first) => {
    entry = next;
    render(first);
    if (first) { pulse(); }
  },
  onEveryone: (agents, first) => {
    everyone = agents;
    renderEveryone(first);
  },
  onHeartbeat: (view) => {
    const changed = JSON.stringify(view) !== JSON.stringify(heartbeat);
    heartbeat = view;
    if (entry && changed) {
      render(false);
      pulse();
    }
  },
  waiting: (data, view) => ideaModel(data, view).lists.all.length
});
