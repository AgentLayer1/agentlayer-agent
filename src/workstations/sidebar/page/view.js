'use strict';

const h = (tag, props, ...kids) => {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style') el.style.cssText = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'data') Object.assign(el.dataset, value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false || kid === '') continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
};

const icon = (name, cls) => {
  const span = document.createElement('span');
  span.className = 'ic' + (cls ? ' ' + cls : '');
  span.innerHTML = ICONS[name] || '';
  return span;
};
const tint = (color) => `--c:var(--${color})`;
const ink = (color, ...kids) => h('span', { class: 'ink-c', style: tint(color) }, kids);
const fact = (iconName, text) => (text ? h('div', { class: 'fact' }, icon(iconName), h('div', null, text)) : '');
const empty = (title, text) => h('div', { class: 'empty' }, h('b', null, title), text);

const actionButton = (ui, action, props, ...content) =>
  h('button', {
    type: 'button',
    class: 'btn' + (action.main ? ' main' : ''),
    disabled: action.disabled,
    ...props,
    onclick: (event) => {
      event.stopPropagation();
      ui.act(action);
    }
  }, content.length ? content : action.label);
const sourceButton = (ui, source) => /^https?:\/\//.test(source)
  ? actionButton(ui, link(source, source), { class: 'source' }, source.replace(/^https?:\/\//, ''))
  : source;
const actions = (ui, list) => h('div', { class: 'actions' }, list.map((action) => actionButton(ui, action)));

const beatLine = () => {
  const wrap = document.createElement('span');
  wrap.innerHTML = '<svg viewBox="0 0 48 18" aria-hidden="true"><path class="base" d="M1 10H11L14 7L17 10H20L23 2L26 16L29 8L31 10H47"/><path class="trace" pathLength="100" d="M1 10H11L14 7L17 10H20L23 2L26 16L29 8L31 10H47"/><circle cx="46" cy="10" r="2"/></svg>';
  return wrap.firstChild;
};
const identityView = (model) => {
  const { entry } = model.data;
  const { home } = model;
  return [
    h('span', { class: 'emoji' }, entry.emoji),
    h('strong', { title: entry.name }, entry.name),
    h('span', {
      class: 'beat ink-c' + (home.health === 'live' ? '' : ' still'),
      style: tint(home.look.c),
      title: home.checkedAt ? `Checked in ${ago(home.checkedAt)}` : 'Heartbeat'
    }, beatLine(), home.look.word)
  ];
};

const taskLine = (ui, task) => {
  const due = dueWord(task.due);
  const color = task.status === 'active' ? 'blue' : task.status === 'blocked' ? 'orange' : 'grey';
  return actionButton(ui, link(task.title, fileHref(task.path)), { class: 'task', 'aria-label': task.id + ' ' + task.title },
    ink(color, icon(task.status === 'active' ? 'active' : 'task')),
    h('span', { class: 't' }, task.title),
    h('span', { class: 'd' }, due ? ink(due.c, due.text) : task.priority)
  );
};
const trail = () => icon('chevron', 'trail');
const evidence = (ui, item) => {
  const facts = (item.facts || []).filter(([, text]) => text);
  const sources = item.sources || [];
  if (!facts.length && !sources.length) { return ''; }
  return h('div', { class: 'evidence' },
    facts.map(([symbol, text]) => fact(symbol, text)),
    sources.map((source) => fact('clip', sourceButton(ui, source)))
  );
};
