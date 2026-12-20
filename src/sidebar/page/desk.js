'use strict';

const deskBar = (ui, model, agents) => {
  const [emoji, name, beat] = identityView(model);
  const agent = agents.length > 1
    ? agentPicker(ui, agents, model.data.entry)
    : h('button', { 'aria-label': 'Go to inbox', onclick: () => ui.jump('inbox') }, emoji, name);
  return [
    h('div', { class: 'identity' }, agent, beat),
    h('button', { class: 'tool', 'aria-label': 'Search', onclick: ui.search }, icon('search')),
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

const deskRow = (ui, model, item, area, preview) => {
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
  const badgeText = urgent ? item.summary : project && type !== 'Project' && titleCase(project);
  const linked = urgent && area === 'all' ? item.related.map((id) => model.byKey.get(id)) : [];
  const context = type === 'Project' || type === 'Task' ? model.groups.goals.filter((goal) => goal.project === project) : [];
  const tasks = type === 'Project' ? model.data.tasksByProject.get(project) || [] : [];
  const links = type === 'Task' ? model.byKey.get('project:' + project)?.links : [];
  const detail = (record) => {
    const buttons = record.links || record.actions;
    return [
      record.summary && record.standing !== 'needs' ? h('p', null, record.summary) : '',
      evidence(ui, record),
      buttons.length ? actions(ui, buttons) : '',
      record.pins?.map((pin) => pinnedLink(ui, pin))
    ];
  };
  return h('details', { class: 'mail-row', open: ui.open(name), data: { save: name, kind: urgent ? 'alert' : item.symbol } },
    h('summary', { data: { pick: name } }, preview || [
      icon(urgent ? 'alert' : item.symbol, 'kind'),
      h('span', { class: 'subject' }, h('b', null, title),
        badgeText || taskMeta ? h('small', null, badgeText, taskMeta && ' ', taskMeta) : ''),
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
  const { lists } = model;
  const older = model.data.entry.olderReports;
  const places = ui.places;
  return [
    ui.open('jobs') ? deskSection(ui, model, 'jobs', 'Responsibilities', lists.jobs, {
      intro: [
        h('p', { class: 'quiet' }, 'Next · ' + model.schedule),
        places.links.length ? h('div', { class: 'project-links surface-links' }, places.label,
          places.links.map((action) => h('button', { onclick: () => ui.act(action) }, action.label))) : ''
      ]
    }) : '',
    ...centerSections(ui, model, state),
    deskSection(ui, model, 'recent', [icon('clock'), 'Recent'], lists.recent, { limit: 5 }),
    deskSection(ui, model, 'reports', [icon('newspaper'), 'Reports'], lists.reports, { limit: 5 }),
    ui.open('reports') && older ? h('button', { class: 'more',
      onclick: () => ui.act(link('Older reports', model.data.entry.dashboard + '#reports')) }, older + ' older reports') : ''
  ];
};

const agentPicker = (ui, agents, selected) => {
  const options = agents.map(({ name, emoji }) =>
    h('option', { value: name, selected: name === selected?.name }, [emoji, name].filter(Boolean).join(' ')));
  return h('label', { class: 'agent-picker' },
    h('span', { class: 'emoji' }, selected?.emoji),
    h('strong', null, selected?.name || 'Select agent'),
    icon('chevron'),
    h('select', { 'aria-label': 'Switch agent', onchange: (event) => ui.selectAgent(event.target.value) },
      selected ? '' : h('option', { value: '', disabled: true, selected: true }, 'Select agent'), options));
};

const taskWidget = (ui, model, state) => {
  const today = new Date();
  const { overdue, week } = model.due;
  const dates = [overdue && overdue + ' overdue', week && week + ' due soon'].filter(Boolean);
  const group = state.work;
  const selected = model.lists[group];
  const filters = { priorities: 'Tasks', projects: 'Projects', goals: 'Goals' };
  const title = h('span', { class: 'widget-title' },
    h('span', { class: 'day-tile' }, h('small', null, DAYS[today.getDay()]), today.getDate()),
    h('span', null, h('b', null, 'Across projects'),
      h('small', null, dates.join(' · ') || 'Nothing due soon')));
  return deskSection(ui, model, 'work', title, selected, {
    group, filters, label: 'Across projects', limit: group === 'priorities' ? 3 : 5,
    intro: group === 'goals' && model.goals.theme ? h('p', { class: 'theme-line' }, model.goals.theme.text) : '',
    note: group === 'priorities' ? 'No priority tasks.' : 'Nothing here yet.'
  });
};

const notification = (ui, model, item, group, bundled = false) => {
  const deferred = group === 'later';
  const source = bundled ? collections[group][0] : item.standing ? 'Needs you' : titleCase(item.tags[0]);
  const stamp = item.standing ? item.short : deferred ? 'Back ' + when(item.laterUntil) : when(item.at);
  const preview = [
    icon(item.standing ? 'alert' : item.symbol, 'app-mark'),
    h('span', { class: 'notice-text' },
      h('span', { class: 'notice-meta' }, h('span', null, item.estimate ? source + ' · ~' + item.estimate : source), h('time', null, stamp)),
      h('b', null, item.title),
      item.summary ? h('span', { class: 'excerpt' }, item.summary) : ''
    )
  ];
  return deskRow(ui, model, item, deferred ? 'later' : 'all', preview);
};

const notificationStack = (ui, model, group, items) => {
  const [label, symbol] = collections[group];
  const later = group === 'later';
  const bundle = 'stack/' + group;
  const expanded = ui.open(bundle);
  const visible = expanded ? items : later ? [] : items.filter((item, index) => index === 0 || ui.open('all/' + item.key));
  const heading = later || expanded || visible.length > 1;
  return h('section', { id: 'bundle-' + group, class: 'bundle', 'aria-label': label },
    items.length > 1 || later ? h('button', {
      class: heading ? 'bundle-heading' : 'bundle-count',
      data: { control: bundle },
      'aria-expanded': String(expanded),
      'aria-label': (expanded ? 'Collapse ' : 'Show ') + items.length + ' ' + label,
      onclick: () => ui.fold(bundle)
    }, heading ? [icon(symbol), label] : '', h('span', null, expanded ? 'Show less' : items.length), trail()) : '',
    visible.length ? h('div', { class: 'notices' + (visible.length < items.length ? ' stacked' : '') },
      visible.map((item) => notification(ui, model, item, group, items.length > 1 && !heading))) : ''
  );
};

const centerSections = (ui, model, state) => [
  taskWidget(ui, model, state),
  h('section', { id: 'inbox' },
    h('h1', null, icon('tray'), 'Inbox', h('span', { class: 'total' }, model.lists.all.length)),
    model.lists.all.length ? model.lists.stacks.map(({ id, items }) => notificationStack(ui, model, id, items))
      : empty('All caught up', ''),
    model.lists.later.length ? notificationStack(ui, model, 'later', model.lists.later) : ''
  )
];
