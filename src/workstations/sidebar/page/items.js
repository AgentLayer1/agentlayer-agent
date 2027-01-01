'use strict';

const collections = {
  needs: ['Needs you', 'alert'],
  questions: ['Questions', 'ask'],
  proposals: ['Proposals', 'sparkles'],
  notes: ['Notes', 'note'],
  later: ['Later', 'clock'],
  jobs: ['Responsibilities', 'cycle'],
  threads: ['Underway', 'active'],
  tasks: ['Tasks', 'checklist'],
  projects: ['Projects', 'folder'],
  goals: ['Goals', 'target'],
  reports: ['Reports', 'newspaper'],
  recent: ['Recent files', 'doc'],
  engineering: ['Engineering', 'branch'],
  planning: ['Planning', 'checklist'],
  briefings: ['Briefings', 'newspaper'],
  brain: ['Brain', 'sparkles'],
  sessions: ['From sessions', 'bolt']
};
// A job with no category has a stack of its own, under its name.
const stackLook = (id) => collections[id] || [titleCase(id), 'cycle'];

// The inbox by type: in each stack the same job's cards sit together, newest first. The stacks (notes last) and the jobs
// in them go by name, never by what is newest, so nothing changes place while the operator works through one.
const typeStacks = (cards) => {
  const byJob = [...cards].sort((left, right) => left.job.localeCompare(right.job));
  return [...new Set(byJob.map(({ stack }) => stack))]
    .sort((left, right) => (left === 'notes') - (right === 'notes') || left.localeCompare(right))
    .map((id) => ({ id, items: byJob.filter(({ stack }) => stack === id) }));
};

const soonestFirst = (left, right) => (left.dueOn || '9999').localeCompare(right.dueOn || '9999');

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
        ['check', job.line && job.owns], ['clock', !job.needsAi && (job.schedule || job.cadence)],
        ['cycle', job.lastRunAt && 'Last ran ' + ago(job.lastRunAt)],
        ['calendar', job.nextDueAt && 'Next run · ' + until(job.nextDueAt)]
      ],
      actions: jobActions(data, job).map((action) =>
        action.verb === 'run' && state ? { ...action, label: RUN_STATES[state], disabled: true } : action)
    };
  };
  // One card's own part of an item: its title, why now, its facts and its sources.
  const partOf = ({ kind, item }) => ({
    title: item.title, summary: kind === 'note' ? item.next || item.body : item.trigger || item.detail,
    facts: [
      ['clock', !isShown(item.laterUntil) && 'Back ' + when(item.laterUntil)],
      ['calendar', item.due],
      ['note', item.next && item.body], ['bolt', item.trigger && item.detail],
      ['quote', item.quote], ['lock', item.reach]
    ],
    sources: item.sources || []
  });
  // In an item that holds several, each part gives its estimate, since the row says how many it holds instead.
  const partOfSeveral = (message) => {
    const part = partOf(message);
    return { ...part, facts: [['hourglass', message.item.estimate && '~' + message.item.estimate], ...part.facts] };
  };
  const messageItem = (message) => {
    const { kind, item, maker, also = [] } = message;
    const size = also.length ? '+' + also.length + ' more' : item.estimate ? '~' + item.estimate : '';
    return {
      ...(also.length ? partOfSeveral : partOf)(message), riders: also.map(partOfSeveral),
      key: 'msg:' + item.id, keys: also.map((other) => 'msg:' + other.item.id), type: titleCase(kind), symbol: maker.icon,
      job: item.responsibility || '',
      stack: kind === 'note' ? 'notes' : item.responsibility ? data.categoryOf(item.responsibility) || item.responsibility : 'sessions',
      dueOn: entry.tasks.find(({ id }) => item.about && id.toLowerCase() === item.about)?.due || '', question: questionOf(data, item), draftText: item.draftText,
      ids: [item, ...also.map((other) => other.item)].map(({ id }) => id), canStart: kind === 'proposal' && !item.options && !item.closesTask,
      at: item.at, laterUntil: item.laterUntil, size, short: size || when(item.at),
      related: linkedJob(message) ? ['job:' + item.responsibility] : [],
      tags: [message, ...also].flatMap((each) =>
        [each.maker.key, each.item.due, each.item.responsibility && data.categoryOf(each.item.responsibility), each.item.about]),
      actions: messageActions(data, item, also.map((other) => other.item))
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
  // Its next step is what a glance is for, so the row says that; where it stands waits inside.
  const threadItem = (thread) => ({
    key: 'thread:' + thread.title, type: 'Thread', symbol: 'active', title: thread.title, short: '', line: thread.next || thread.state,
    summary: thread.next ? thread.state : '', tags: thread.tasks, actions: threadActions(data, thread)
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
    threads: (entry.threads || []).map(threadItem),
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
  const cards = inbox.shown.map(({ item }) => byKey.get('msg:' + item.id)).filter(unrelated);
  // The question whose task presses soonest comes first; those with no date keep the newest first.
  const questions = cards.filter(({ question }) => question).sort(soonestFirst);
  const needs = { id: 'needs', items: groups.needs };
  const filled = (stack) => stack.items.length;
  const lists = {
    ...groups,
    all: [...groups.needs, ...cards],
    priorities: prioritiesOf(groups.tasks),
    stacks: [
      needs,
      { id: 'questions', items: questions },
      { id: 'proposals', items: groups.proposals.filter((item) => unrelated(item) && !item.question) },
      { id: 'notes', items: groups.notes }
    ].filter(filled),
    types: [needs, ...typeStacks(cards)].filter(filled)
  };
  const home = homeOf(data, heartbeat);
  return { source: entry, data, groups, lists, byKey, home, goals, due: dueCountsOf(entry), queues: (items) => queuesOf(data, items) };
};

// Every agent's inbox as one. Each item keeps the agent it came from, and so does everything it can do, so a press goes
// back to that home and no other. An agent's work, reports and jobs stay on its own page.
const everyoneModel = (agents) => {
  const at = (home) => (action) => ({ ...action, home });
  const all = agents.map(({ home, entry, heartbeat }) => {
    const model = ideaModel(entry, heartbeat);
    const agent = entry.emoji + ' ' + entry.name;
    const own = (item) => ({
      ...item, home, agent, key: home + '/' + item.key, keys: (item.keys || []).map((key) => home + '/' + key), related: [],
      tags: [...item.tags, entry.name], actions: item.actions.map(at(home)),
      question: item.question && {
        id: home + '/' + item.question.id, options: item.question.options.map(at(home)), own: (words) => at(home)(item.question.own(words))
      }
    });
    return { home, agent, model, own };
  });
  const gather = (pick) => all.flatMap(({ model, own }) => pick(model).map(own));
  const newest = (left, right) => (Date.parse(right.at || '') || Infinity) - (Date.parse(left.at || '') || Infinity) || 0;
  // The stacks each agent has, in the order one agent shows them, each holding everyone's.
  const merged = (view, order) => order(all.flatMap(({ model }) => model.lists[view].map(({ id }) => id)).filter((id, index, ids) => ids.indexOf(id) === index))
    .map((id) => {
      const items = gather((model) => model.lists[view].find((stack) => stack.id === id)?.items || []);
      return { id, items: view === 'types' || id === 'needs' ? items : items.sort(newest).sort(id === 'questions' ? soonestFirst : () => 0) };
    });
  const latest = ['needs', 'questions', 'proposals', 'notes'];
  const groups = Object.fromEntries(searchAreas.map((area) => [area, ['proposals', 'notes', 'later'].includes(area) ? gather((model) => model.groups[area]) : []]));
  return {
    source: agents, isEveryone: true, groups, data: { entry: agents[0].entry, tasksByProject: new Map() },
    byKey: new Map(Object.values(groups).flat().flatMap((item) => [item.key, ...item.keys].map((key) => [key, item]))),
    lists: {
      all: gather((model) => model.lists.all),
      later: groups.later,
      stacks: merged('stacks', (ids) => latest.filter((id) => ids.includes(id))),
      types: merged('types', (ids) => ids.sort((left, right) => (right === 'needs') - (left === 'needs') || (left === 'notes') - (right === 'notes') || left.localeCompare(right)))
    },
    queues: (items) => all.flatMap(({ home, agent, model }) =>
      model.queues(items.filter((item) => item.home === home)).map((action) => at(home)({ ...action, label: action.label + ' · ' + agent })))
  };
};

const matchesQuery = (query) => {
  const match = matcher(query.trim());
  return (item) => match(item.type, item.project, item.short, ...(item.tags || []),
    ...[item, ...(item.riders || [])].flatMap(({ title, summary, facts = [] }) => [title, summary, ...facts.map(([, text]) => text)]));
};
const searchAreas = ['threads', 'tasks', 'projects', 'goals', 'proposals', 'notes', 'reports', 'recent', 'jobs', 'later'];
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
