'use strict';

const deskBar = (ui, model) => {
  const search = h('button', { class: 'tool', 'aria-label': 'Search', onclick: ui.search }, icon('search'));
  if (model.isEveryone) {
    return [h('div', { class: 'identity' }, h('button', { onclick: () => ui.jump('inbox') },
      icon('agents', 'every'), h('strong', null, 'All agents'))), search];
  }
  const [emoji, name, beat] = identityView(model);
  return [
    h('div', { class: 'identity' }, h('button', { 'aria-label': 'Go to inbox', onclick: () => ui.jump('inbox') }, emoji, name), beat),
    search,
    h('button', { class: 'tool', 'aria-label': 'Responsibilities',
      'aria-expanded': String(ui.open('jobs')), onclick: ui.settings }, icon('settings'))
  ];
};

const deskShortcuts = (ui, { entry }) => {
  const shortcut = (label, symbol, href) => href
    ? h('button', { onclick: () => ui.act(link(label, href)) }, icon(symbol), label) : '';
  return [
    shortcut('Dashboard', 'grid', entry.dashboard + '#today'),
    shortcut('Roadmap', 'map', entry.roadmap),
    shortcut('Folder', 'folder', entry.folder)
  ];
};

const pinnedLink = (ui, { title, href }, pick) =>
  actionButton(ui, link(title, href), { class: 'pin-link', data: pick ? { pick } : null },
    icon('pin'), h('span', null, title));

const deskRow = (page, model, item, area, preview) => {
  // On the page of every agent, whatever this row's buttons do, they do in the home the item came from.
  const ui = item.home ? { ...page, act: (action) => page.act({ ...action, home: item.home }) } : page;
  const { key, title, short, type, project, standing } = item;
  const urgent = standing === 'needs';
  const name = area + '/' + key;
  if (item.href) {
    if (item.symbol === 'pin') {
      return pinnedLink(ui, item, name);
    }
    return actionButton(ui, link(title, item.href), { class: 'file', data: { pick: name } },
      icon(item.symbol, 'kind'), h('span', { class: 'subject' }, h('b', null, title),
        h('small', null, [item.type, item.tags[0], project && titleCase(project)].filter(Boolean).join(' · '))),
      h('small', { class: 'stamp' }, short));
  }
  const taskMeta = type === 'Task' ? h('span', { class: 'task-meta' }, short) : '';
  const badgeText = [item.agent, item.line || (urgent ? item.summary : project && type !== 'Project' && titleCase(project))].filter(Boolean).join(' · ');
  const linked = urgent && area === 'all' ? item.related.map((id) => model.byKey.get(id)) : [];
  const context = type === 'Project' || type === 'Task' ? model.groups.goals.filter((goal) => goal.project === project) : [];
  const tasks = type === 'Project' ? model.data.tasksByProject.get(project) || [] : [];
  const links = type === 'Task' ? model.byKey.get('project:' + project)?.links : [];
  const detail = (record) => {
    const buttons = record.links || record.actions;
    return [
      record.summary && record.standing !== 'needs' ? h('p', null, record.summary) : '',
      evidence(ui, record),
      record.draftText ? draftView(ui, record.draftText) : '',
      record.question ? questionView(ui, record.question) : '',
      record.riders?.map((rider) => h('div', { class: 'related' },
        h('strong', null, rider.title), rider.summary ? h('p', null, rider.summary) : '', evidence(ui, rider))),
      buttons.length ? actions(ui, buttons) : '',
      record.pins?.map((pin) => pinnedLink(ui, pin))
    ];
  };
  return h('details', { class: 'mail-row', open: ui.open(name), data: { save: name, kind: urgent ? 'alert' : item.symbol } },
    h('summary', { data: { pick: name } }, preview || [
      icon(urgent ? 'alert' : item.symbol, 'kind'),
      h('span', { class: 'subject' }, h('b', null, title),
        badgeText || taskMeta ? h('small', item.line ? { class: 'line' } : null, badgeText, taskMeta && ' ', taskMeta) : ''),
      taskMeta ? '' : h('small', { class: 'stamp' }, short), trail()]),
    h('div', { class: 'inside' },
      detail(item),
      linked.map((record) => h('div', { class: 'related' },
        h('strong', null, record.title === title ? 'Related proposal' : record.title), detail(record))),
      links?.length ? h('div', { class: 'project-links' }, links.map((action) =>
        h('button', { onclick: () => ui.act(action) }, action.label))) : '',
      context.map((goal) => h('button', { class: 'goal-link', onclick: () => ui.jump('goals', goal.key) },
        icon('target'), goal.title)),
      tasks.length ? h('div', { class: 'task-list' }, tasks.map((task) => taskLine(ui, task))) : ''
    ));
};

const deskSection = (ui, model, id, title, items, options = {}) => {
  const { filters, group = id, limit, intro, note, search } = options;
  const expanded = ui.open(id);
  const more = ui.open('more/' + group);
  const shown = limit && !more
    ? items.filter((item, index) => index < limit || ui.open(group + '/' + item.key)) : items;
  const count = search ? items.length : '';
  return h('section', { class: search ? 'block results' : 'block', id },
    h('div', { class: 'heading' },
      h('button', { class: 'fold', data: { control: id }, 'aria-expanded': String(expanded), onclick: () => ui.fold(id) },
        trail(), title, count !== '' ? h('span', { class: 'total' }, count) : ''),
      expanded && filters ? h('div', { class: 'choices', role: 'group', 'aria-label': options.label || title },
        Object.entries(filters).map(([key, label]) => h('button', {
          data: { control: id + '/' + key }, 'aria-pressed': String(group === key), onclick: () => ui.choose(id, key)
        }, label))) : ''
    ),
    expanded ? h('div', { class: 'entries' },
      intro,
      items.length ? shown.map((item) => deskRow(ui, model, item, group)) : h('p', { class: 'quiet' }, note || 'Nothing here yet.'),
      items.length > limit && (more || shown.length < items.length) ? h('button', { class: 'reveal', data: { control: 'more/' + group }, 'aria-expanded': String(more), onclick: () => ui.fold('more/' + group) },
        more ? 'Show less' : 'Show ' + (items.length - shown.length) + ' more', icon('chevron')) : ''
    ) : '');
};

const deskView = (ui, model, state) => {
  if (state.query) {
    const results = searchGroups(model, state.query);
    if (!results.length) { return [h('p', { class: 'quiet' }, 'No matches')]; }
    return results.map(({ area, items }) => {
      const [label, symbol] = collections[area];
      return deskSection(ui, model, 'search-' + area, [icon(symbol), label], items, {
        search: true, limit: results.length > 1 ? 3 : undefined
      });
    });
  }
  if (model.isEveryone) { return centerSections(ui, model, state); }
  const { lists } = model;
  const older = model.data.entry.olderReports;
  return [
    ui.open('jobs') ? deskSection(ui, model, 'jobs', 'Responsibilities', lists.jobs) : '',
    ...centerSections(ui, model, state),
    deskSection(ui, model, 'recent', [icon('clock'), 'Recent'], lists.recent, { limit: 5 }),
    deskSection(ui, model, 'reports', [icon('newspaper'), 'Reports'], lists.reports, { limit: 5 }),
    ui.open('reports') && older ? h('button', { class: 'more',
      onclick: () => ui.act(link('Older reports', model.data.entry.dashboard + '#reports')) }, older + ' older reports') : ''
  ];
};

const taskWidget = (ui, model, state) => {
  const today = new Date();
  const { overdue, week } = model.due;
  const dates = [overdue && overdue + ' overdue', week && week + ' due soon'].filter(Boolean);
  const threads = model.lists.threads?.length;
  // Every agent's page has one list, so nothing to choose between: the rest of an agent's work is on its own page.
  const group = model.isEveryone ? 'priorities' : state.work || (threads ? 'threads' : 'priorities');
  const selected = model.lists[group];
  const filters = model.isEveryone ? null : { ...(threads ? { threads: 'Underway' } : {}), priorities: 'Tasks', projects: 'Projects', goals: 'Goals' };
  const name = model.isEveryone ? 'Across agents' : 'Across projects';
  const title = h('span', { class: 'widget-title' },
    h('span', { class: 'day-tile' }, h('small', null, DAYS[today.getDay()]), today.getDate()),
    h('span', null, h('b', null, name),
      h('small', null, dates.join(' · ') || 'Nothing due soon')));
  return deskSection(ui, model, 'work', title, selected, {
    group, filters, label: name, limit: group === 'priorities' || group === 'threads' ? 3 : 5,
    intro: group === 'goals' && model.goals.theme ? h('p', { class: 'theme-line' }, model.goals.theme.text) : '',
    note: group === 'priorities' ? 'No priority tasks.' : 'Nothing here yet.'
  });
};

// `front` is what the top card of a closed stack says for the whole of it.
const notification = (ui, model, item, group, front) => {
  const deferred = group === 'later';
  const from = front ? front.label : item.standing ? 'Needs you' : titleCase(item.tags[0]);
  const source = item.agent ? item.agent + ' · ' + from : from;
  const stamp = item.standing ? item.short : deferred ? 'Back ' + when(item.laterUntil) : when(item.at);
  const preview = [
    icon(item.standing ? 'alert' : front?.symbol || item.symbol, 'app-mark'),
    h('span', { class: 'notice-text' },
      h('span', { class: 'notice-meta' }, h('span', null, item.size ? source + ' · ' + item.size : source), h('time', null, stamp)),
      h('b', null, item.title),
      item.summary ? h('span', { class: 'excerpt' }, item.summary) : ''
    )
  ];
  return deskRow(ui, model, item, deferred ? 'later' : 'all', preview);
};

const notificationStack = (ui, model, group, items, byType = false) => {
  const [label, symbol] = stackLook(group);
  const later = group === 'later';
  const bundle = 'stack/' + group;
  const expanded = ui.open(bundle);
  const visible = expanded ? items : later ? [] : items.filter((item, index) => index === 0 || ui.open('all/' + item.key));
  const heading = later || expanded || visible.length > 1;
  const front = !heading && (byType || items.length > 1) ? { label, symbol: byType && symbol } : null;
  return h('section', { id: 'bundle-' + group, class: 'bundle', 'aria-label': label },
    items.length > 1 || later ? h('button', {
      class: heading ? 'bundle-heading' : 'bundle-count',
      data: { control: bundle },
      'aria-expanded': String(expanded),
      'aria-label': (expanded ? 'Collapse ' : 'Show ') + items.length + ' ' + label,
      onclick: () => ui.fold(bundle)
    }, heading ? [icon(symbol), label] : '', h('span', null, expanded ? 'Show less' : items.length), trail()) : '',
    byType && expanded ? h('div', { class: 'actions queue' }, model.queues(items).map((action) => actionButton(ui, action))) : '',
    visible.length ? h('div', { class: 'notices' + (visible.length < items.length ? ' stacked' : '') },
      visible.map((item) => notification(ui, model, item, group, front))) : ''
  );
};

const inboxViews = { stacks: ['Latest', 'list'], types: ['By type', 'layers'] };

const centerSections = (ui, model, state) => [
  taskWidget(ui, model, state),
  h('section', { id: 'inbox' },
    h('div', { class: 'title' },
      h('h1', null, icon('tray'), 'Inbox', h('span', { class: 'total' }, model.lists.all.length)),
      model.lists.all.length ? h('div', { class: 'choices', role: 'group', 'aria-label': 'Inbox view' },
        Object.entries(inboxViews).map(([key, [label, symbol]]) => h('button', {
          title: label, 'aria-label': label, data: { control: 'inbox/' + key }, 'aria-pressed': String(state.inbox === key),
          onclick: () => ui.choose('inbox', key)
        }, icon(symbol)))) : ''),
    model.lists.all.length ? model.lists[state.inbox].map(({ id, items }) => notificationStack(ui, model, id, items, state.inbox === 'types'))
      : empty('All caught up', ''),
    model.lists.later.length ? notificationStack(ui, model, 'later', model.lists.later) : ''
  )
];
