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

// The heartbeat's own brain refresh is no responsibility, so it has no title in the data.
const jobTitle = (jobs, name) => (name === 'brain' ? 'Brain refresh' : jobs.find((job) => job.name === name)?.title || titleCase(name));

// A job the heartbeat holds for another run says which, from the view: the brain refresh holds every other model job, so
// it is named first; one held by nothing the view lists starts on the next tick.
const queuedLine = (heartbeat, jobs, name) => {
  if (!heartbeat?.waiting?.includes(name)) { return null; }
  const running = (heartbeat.running || []).map((run) => run.job).filter((job) => job !== name);
  const ahead = running.includes('brain') ? 'the brain refresh' : running[0] && jobTitle(jobs, running[0]);
  return ahead ? 'Queued · after ' + ahead : 'Queued · starts on the next tick';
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

// One line of what the heartbeat is doing now, or none while it does nothing.
const activityLine = (heartbeat, jobs) => {
  const titles = (names) => names.map((name) => jobTitle(jobs, name)).join(', ');
  const running = (heartbeat?.running || []).map((run) => run.job);
  const waiting = heartbeat?.waiting || [];
  return [running.length && titles(running) + ' running', waiting.length && titles(waiting) + ' queued'].filter(Boolean).join(' · ');
};

const ideaModel = (entry, heartbeat, requested = {}) => {
  const data = dataOf(entry);
  const jobs = jobsOf(data);
  const inbox = inboxOf(data);
  const proposals = inbox.shown.filter((message) => message.kind === 'proposal');
  const linkedJob = ({ item }) => jobs.needs.find((job) => job.name === item.responsibility);
  const queuedBehind = (job) => queuedLine(heartbeat, data.entry.responsibilities || [], job.name);
  const runState = (job) => runStateOf(heartbeat, requested, job.name);
  const runActions = (job) => jobActions(data, job).map((action) =>
    action.verb === 'run' && runState(job) ? { ...action, label: RUN_STATES[runState(job)], disabled: true } : action);
  const jobItem = (job) => ({
    key: 'job:' + job.name, type: 'Job', symbol: 'cycle', title: job.title, short: RUN_STATES[runState(job)] || laneOf(job).word,
    summary: job.line || job.owns, tags: [job.category], standing: laneOf(job).standing,
    related: proposals.filter(({ item }) => item.responsibility === job.name).map(({ item }) => 'msg:' + item.id),
    facts: [
      ['hourglass', queuedBehind(job)],
      ['check', job.line && job.owns], ['clock', job.schedule || job.cadence],
      ['cycle', job.lastRunAt && 'Last ran ' + ago(job.lastRunAt)],
      ['calendar', job.nextDueAt && 'Next run · ' + until(job.nextDueAt)]
    ],
    actions: runActions(job)
  });
  const messageItem = ({ kind, item, maker }) => ({
    key: 'msg:' + item.id, type: titleCase(kind), symbol: maker.icon, title: item.title,
    at: item.at, laterUntil: item.laterUntil, estimate: item.estimate,
    short: item.estimate ? '~' + item.estimate : when(item.at),
    summary: kind === 'note' ? item.next || item.body : item.trigger || item.detail,
    related: linkedJob({ item }) ? ['job:' + item.responsibility] : [],
    tags: [maker.key, item.due, item.responsibility && data.categoryOf(item.responsibility)],
    facts: [
      ['clock', !isShown(item.laterUntil) && 'Back ' + when(item.laterUntil)],
      ['calendar', item.due],
      ['note', item.next && item.body], ['bolt', item.trigger && item.detail],
      ['quote', item.quote], ['lock', item.reach]
    ],
    sources: item.sources, actions: messageActions(data, item)
  });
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
  const byKey = new Map(Object.values(groups).flat().map((item) => [item.key, item]));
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
  const next = home.next && (groups.jobs.find((job) => job.key === 'job:' + home.next.job)?.title || titleCase(home.next.job));
  const schedule = next ? next + ' · ' + until(home.next.at) : 'Nothing scheduled';
  const activity = activityLine(heartbeat, entry.responsibilities || []);
  return { data, groups, lists, byKey, home, schedule, activity, goals, due: dueCountsOf(entry) };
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
