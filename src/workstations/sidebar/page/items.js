'use strict';

const collections = {
  needs: ['Needs you', 'alert'],
  proposals: ['Proposals', 'sparkles'],
  notes: ['Notes', 'note'],
  later: ['Later', 'clock'],
  jobs: ['Responsibilities', 'cycle'],
  tasks: ['Tasks', 'checklist'],
  projects: ['Projects', 'folder'],
  goals: ['Goals', 'target'],
  reports: ['Reports', 'newspaper'],
  recent: ['Recent files', 'doc']
};

const priorityRank = (task) => {
  if (task.priority === 'P0') { return 0; }
  if (task.due && daysUntil(task.due) <= SOON_DAYS) { return 1; }
  if (task.priority === 'P1') { return 2; }
  return 3;
};

// The priority list leads with each project's most pressing task, so one busy project can't fill the card.
const prioritiesOf = (tasks) => {
  const important = tasks.filter((task) => priorityRank(task) < 3 || task.status === 'active')
    .sort((left, right) => priorityRank(left) - priorityRank(right) || (left.due || '9999').localeCompare(right.due || '9999'));
  const leaders = important.filter((task, index) => task.priority === 'P0'
    || important.findIndex((other) => other.project === task.project) === index);
  return [...leaders, ...important.filter((task) => !leaders.includes(task))];
};

// What a queued job waits behind, from the view: the brain refresh (no responsibility, so no title in the data) holds
// every other model job, so it is named first; one held by nothing the view lists starts on the next tick.
const waitsBehind = (heartbeat, jobs, name) => {
  const running = (heartbeat?.running || []).map((run) => run.job).filter((job) => job !== name);
  const titleOf = (job) => jobs.find((each) => each.name === job)?.title || titleCase(job);
  const ahead = running.includes('brain') ? 'the brain refresh' : running[0] && titleOf(running[0]);
  return ahead ? 'After ' + ahead : 'Starts on the next tick';
};

// How long the page vouches for a Run now it handed over before a tick has shown it: a tick takes it within a minute.
const REQUEST_SHOWN_MS = 3 * 60_000;
const RUN_STATES = { running: 'Running', queued: 'Queued', requested: 'Requested' };

// Where a job's Run now stands: running or queued as the heartbeat's view says, or requested from this page and not yet
// seen by a tick, so a press that looked like nothing happened can't be pressed again.
const runStateOf = (heartbeat, requested, name, now = Date.now()) => {
  if ((heartbeat?.running || []).some((run) => run.job === name)) { return 'running'; }
  if (heartbeat?.waiting?.includes(name)) { return 'queued'; }
  const at = requested[name];
  const unseen = at && (!heartbeat || Date.parse(heartbeat.tickedAt) < at) && now - at < REQUEST_SHOWN_MS;
  return unseen ? 'requested' : null;
};

const ideaModel = (entry, heartbeat, requested = {}) => {
  const data = dataOf(entry);
  const jobs = jobsOf(data);
  const inbox = inboxOf(data);
  const proposals = inbox.shown.filter((message) => message.kind === 'proposal');
  // An item goes with a job only when all it holds is that job's, so a failed job never takes another's card with it.
  const isAllOf = ({ item, also = [] }, name) => [item, ...also.map((other) => other.item)].every((each) => each.responsibility === name);
  const linkedJob = (message) => jobs.needs.find((job) => isAllOf(message, job.name));
  const jobItem = (job) => {
    const state = runStateOf(heartbeat, requested, job.name);
    return {
      key: 'job:' + job.name, type: 'Job', symbol: 'cycle', title: job.title, short: RUN_STATES[state] || laneOf(job).word,
      summary: job.line || job.owns, tags: [job.category], standing: laneOf(job).standing,
      related: proposals.filter((message) => isAllOf(message, job.name)).map(({ item }) => 'msg:' + item.id),
      facts: [
        ['hourglass', state === 'queued' && waitsBehind(heartbeat, data.entry.responsibilities || [], job.name)],
        ['check', job.line && job.owns], ['clock', job.schedule || job.cadence],
        ['cycle', job.lastRunAt && 'Last ran ' + ago(job.lastRunAt)],
        ['calendar', job.nextDueAt && 'Next run · ' + until(job.nextDueAt)]
      ],
      actions: jobActions(data, job).map((action) =>
        action.verb === 'run' && state ? { ...action, label: RUN_STATES[state], disabled: true } : action)
    };
  };
  const factsOf = (item) => [
    ['clock', !isShown(item.laterUntil) && 'Back ' + when(item.laterUntil)],
    ['calendar', item.due],
    ['note', item.next && item.body], ['bolt', item.trigger && item.detail],
    ['quote', item.quote], ['lock', item.reach]
  ];
  const messageItem = ({ kind, item, maker, also = [] }) => {
    const others = also.map((other) => other.item);
    // Beside its source: how many more it holds, else how long it takes.
    const estimate = ({ estimate }) => ['hourglass', estimate && '~' + estimate];
    const size = others.length ? '+' + others.length + ' more' : item.estimate ? '~' + item.estimate : '';
    return {
      key: 'msg:' + item.id, keys: others.map(({ id }) => 'msg:' + id), type: titleCase(kind), symbol: maker.icon, title: item.title,
      at: item.at, laterUntil: item.laterUntil, size, short: size || when(item.at),
      summary: kind === 'note' ? item.next || item.body : item.trigger || item.detail,
      related: linkedJob({ item, also }) ? ['job:' + item.responsibility] : [],
      tags: [{ item, maker }, ...also].flatMap((each) =>
        [each.maker.key, each.item.due, each.item.responsibility && data.categoryOf(each.item.responsibility), each.item.about]),
      facts: [
        ...(others.length ? [estimate(item)] : []),
        ...factsOf(item),
        ...also.flatMap((other) => [
          [other.maker.icon, 'Also: ' + other.item.title + ' · ' + (other.item.trigger || other.item.next)],
          estimate(other.item),
          ...factsOf(other.item)
        ])
      ],
      sources: [item, ...others].flatMap(({ sources }) => sources || []),
      actions: messageActions(data, item, others)
    };
  };
  const projectItem = (project) => ({
    key: 'project:' + project.slug, type: 'Project', symbol: 'folder', title: titleCase(project.slug),
    project: project.slug, short: pctDone(project) + '% done',
    summary: [project.active + ' active', project.open + ' open', project.blocked + ' blocked'].join(' · '),
    links: projectActions(project),
    pins: (project.pins || []).map((pin) => ({ title: pin.title, href: targetHref(pin.target) }))
  });
  const taskItem = (task) => ({
    key: 'task:' + task.id, type: 'Task', symbol: task.status === 'active' ? 'active' : 'task',
    title: task.title, project: task.project, status: task.status, priority: task.priority, due: task.due,
    short: dueWord(task.due)?.text || task.priority,
    summary: [titleCase(task.project), task.id, task.priority, task.status].join(' · '),
    actions: taskActions(data, task)
  });
  const fileItem = (item) => ({
    key: 'file:' + targetHref(item.target), type: titleCase(item.kind || 'Pinned'), symbol: item.kind ? 'doc' : 'pin',
    title: item.title, project: item.project, short: item.date ? dayWord(item.date) + ' · ' + item.time : 'Pinned',
    tags: [item.status], href: targetHref(item.target)
  });
  const goals = goalsOf(data);
  const groups = {
    jobs: [...jobs.needs, ...jobs.on, ...jobs.off].map(jobItem),
    needs: jobs.needs.map(jobItem),
    proposals: [...proposals.filter((message) => !linkedJob(message)), ...proposals.filter(linkedJob)].map(messageItem),
    notes: inbox.shown.filter((message) => message.kind === 'note').map(messageItem),
    later: inbox.later.map(messageItem),
    projects: entry.projects.map(projectItem),
    tasks: entry.tasks.map(taskItem),
    goals: goals.horizons.flatMap(({ horizon, goals, title, note }) => goals.map((goal) => ({
      key: 'goal:' + horizon + ':' + goal.number, type: 'Goal', symbol: 'target', title: goal.title,
      short: goal.label || title, horizon, project: goal.project, summary: goal.check,
      facts: [['calendar', [title, note, goal.mark].filter(Boolean).join(' · ')], ['turn', goal.detail]],
      actions: goalActions(data, horizon, goal)
    }))),
    reports: [...(entry.pins || []), ...entry.reports].map(fileItem),
    recent: (entry.recent || []).map(fileItem)
  };
  // A message that rides on another is found at the item that shows it.
  const byKey = new Map(Object.values(groups).flat().flatMap((item) => [item.key, ...(item.keys || [])].map((key) => [key, item])));
  const unrelated = (item) => !item.related.length;
  const lists = {
    ...groups,
    all: [...groups.needs, ...inbox.shown.map(({ item }) => byKey.get('msg:' + item.id)).filter(unrelated)],
    priorities: prioritiesOf(groups.tasks),
    stacks: [
      { id: 'needs', items: groups.needs },
      { id: 'proposals', items: groups.proposals.filter(unrelated) },
      { id: 'notes', items: groups.notes }
    ].filter((stack) => stack.items.length)
  };
  const home = homeOf(data, heartbeat);
  return { data, groups, lists, byKey, home, goals, due: dueCountsOf(entry) };
};

const matchesQuery = (query) => {
  const match = matcher(query.trim());
  return (item) => match(item.title, item.type, item.project, item.short, item.summary, ...(item.tags || []),
    ...(item.facts || []).map(([, text]) => text));
};
const searchAreas = ['tasks', 'projects', 'goals', 'proposals', 'notes', 'reports', 'recent', 'jobs', 'later'];
const searchGroups = (model, query) => {
  const matches = matchesQuery(query);
  const seen = new Set();
  return searchAreas.map((area) => {
    const items = model.groups[area].filter((item) => {
      if (!matches(item)) { return false; }
      const key = item.href || (area === 'tasks' && item.actions.find((action) => action.href)?.href) || item.key;
      if (seen.has(key)) { return false; }
      seen.add(key);
      return true;
    });
    return { area, items };
  }).filter(({ items }) => items.length);
};
