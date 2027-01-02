import { redrawHome } from '@/workstations/sidebar/feed';
import { FOLDERS } from '@/config';
import { PERSON_ONLY_SKILLS } from '@/hosts/dialect';
import { NAME_PATTERN } from '@/responsibilities/schema';
import { taskIdOf } from '@/messages/subject';
import { pluginName } from '@/shared/naming';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { z } from 'zod';
import { cardTasks } from './card-tasks';
import { closingTask } from './close-task';
import { draftIn } from './draft';
import { updateProposals } from './ledger';
import { AGAIN_DAYS_MAX, LABEL_MAX, OFFERED, OPTIONS_MAX, questionProblem, type AnswerOption } from './question';
import { BACKLOG, LIMITS, showingNow, SOURCE_PATTERN, swapProposals, type CardTask, type ProposalInput } from './rules';

const text = (max: number) => z.string().trim().max(max);
// What is quoted back later as one line: to the operator, on a task, in another job's brief.
const line = (max: number) => text(max).regex(/^[^\n\v\f\r\u0085\u2028\u2029]*$/, 'one line');

const RETIRE = z.object({
  id: z.string().trim().min(1).describe('A showing proposal, by its id.'),
  reason: text(160)
    .min(1)
    .describe('Why it goes: "a session is already on pw-045", "the task closed", "no longer true".'),
  covered_by: z
    .string()
    .trim()
    .optional()
    .describe(
      "The id of the newer waiting card on the same task that does this one's work or has overtaken it. It lets you retire a card you didn't post, and is refused when the two aren't about one task."
    )
});

const PROPOSAL = z.object({
  source: z
    .string()
    .trim()
    .min(1)
    .max(LIMITS.source)
    .regex(SOURCE_PATTERN, 'a key like task:ab-012, gh:owner/repo#79 or sync')
    .describe(
      'What it comes from, the key that keeps it from being proposed twice: task:<id>, task:<id>:<step> for a second step on it, gh:<owner>/<repo>#<n>, sync, or <name>:<key>.'
    ),
  title: line(LIMITS.title)
    .min(1)
    .describe('What the session does, as an imperative: "Finish the reply to your accountant".'),
  trigger: text(LIMITS.trigger)
    .min(1)
    .describe('What happened that made you propose it: "Your accountant wrote two hours ago".'),
  quote: text(LIMITS.quote).default('').describe("The source's own words when they help, else empty."),
  detail: text(400).min(1).describe('One or two sentences: what the session will do and where it stops.'),
  reach: text(160).min(1).describe('What it may touch: "Drafts the email and sends nothing."'),
  estimate: text(16).min(1).describe('How long it should take: 5m, 15m, 1h.'),
  due: text(24).default('').describe('When it presses, like "due Sat", else empty.'),
  folder: text(400)
    .default('')
    .describe('The folder the work lives in: the repo path for code work, else the home; empty when neither fits.'),
  pr: z
    .string()
    .trim()
    .regex(/^[\w.-]+\/[\w.-]+#\d+$/, 'a pull request like owner/repo#79')
    .optional()
    .describe(
      'The pull request whose merge or close leaves this session nothing to do, as owner/repo#79; the card then clears itself. Leave it out when work remains after that. A gh: source already says it.'
    ),
  close_task: z
    .boolean()
    .default(false)
    .describe(
      "Offer to close the task `source` names (task:<id>) in one tap, with no session. Only when you saw the finished result itself (the release live, the pull request merged, the document filed), never because something says it's done; `trigger` says what you saw and where."
    ),
  draft: text(400)
    .default('')
    .describe(
      'A finished draft this session starts from, as its path under reports/drafts/; the card links it, shows and copies what stands above its `<!-- notes -->` line, and takes the place of one already waiting on the same source without a draft. Empty when there is none.'
    ),
  question: z
    .object({
      options: z
        .array(
          z.object({
            label: line(LABEL_MAX).min(1).describe('The answer in the operator\'s words: "Yes, it\'s lodged", "I sent it", "No, I\'ll send this".'),
            does: z
              .enum(OFFERED)
              .describe(
                'What choosing it does, which the card shows: note (keep the answer, on the task when `source` names one), close (keep it and close that task), again (keep it and ask once more in `in_days`), session (open a session on `prompt`, told the answer).'
              ),
            in_days: z.number().int().min(1).max(AGAIN_DAYS_MAX).optional().describe('For again: in how many days to ask once more.')
          })
        )
        .min(2)
        .max(OPTIONS_MAX),
      pick: z.number().int().describe('The option you would choose, by its number from 1.')
    })
    .optional()
    .describe(
      'Makes the card a question, answered in the inbox with no session: `title` is the question, `detail` what they need to decide. Use it whenever the session would begin by asking them something. They can always answer in their own words instead, so never add an option for that.'
    ),
  prompt: text(LIMITS.prompt)
    .default('')
    .describe(
      'The whole first message for a fresh session that has none of this context: what to do, the task or issue id, what it may touch (drafts only, never sends), and where to stop. Leave it out only with close_task, or on a question none of whose options opens a session.'
    )
});

// A card's prompt is never shown, so Start must not be a way to run one of these under another title.
const PERSON_ONLY = new RegExp(`^[/$](?:${pluginName()}:)?(?:${PERSON_ONLY_SKILLS.join('|')})(?![\\w-])`);

const optionsOf = ({ options }: NonNullable<z.infer<typeof PROPOSAL>['question']>): AnswerOption[] =>
  options.map(({ label, does, in_days: inDays }) => ({ label, does, ...(inDays ? { inDays } : {}) }));

const problemWith = (
  { source, title, prompt, close_task, draft, question }: z.infer<typeof PROPOSAL>,
  task: CardTask | undefined,
  file: string
): string => {
  if (close_task && question) {
    return 'close_task is one tap with nothing to ask: give the question a close option instead';
  }
  if (close_task && !(closingTask(source) && task?.isClosed === false)) {
    return 'close_task needs an open task as its source: task:<id>';
  }
  if (!close_task && task?.isClosed) {
    return `${task.id} is closed: follow-up work needs a key of its own, without the id`;
  }
  if (!close_task && !question && !prompt) {
    return 'a session needs its prompt';
  }
  if (PERSON_ONLY.test(prompt)) {
    return 'its prompt opens on a skill only the operator may start; say what to do in words instead';
  }
  if (draft && !file) {
    return 'no such file under reports/drafts/';
  }
  if (!question) {
    return '';
  }
  if (taskIdOf(source) && !task) {
    return `there is no task ${taskIdOf(source)} to note the answer on`;
  }
  return questionProblem({
    title,
    options: optionsOf(question),
    pick: question.pick,
    hasPrompt: prompt !== '',
    hasOpenTask: closingTask(source) !== '' && task?.isClosed === false
  });
};

export const tools: ToolDef[] = [
  defineTool({
    name: 'proposal_add',
    description: `Propose sessions for the operator to start later, and retire your own showing ones that a session already covers or that are no longer true. Each waits in Proposals, badged with the responsibility that proposed it, until they choose Start (a fresh session runs its prompt), Later (back at 08:00) or Dismiss. One with a \`question\` is answered on the card instead. A source already waiting, started or answered in the last day or dismissed in the last week (the last year for a pull request card, a source holding \`#<n>@\`) is refused, as is one left unanswered for a week whose task hasn't changed since, as is anything past ${BACKLOG} of one responsibility's waiting. Returns what was added, what was refused and why, and what's showing.`,
    inputSchema: {
      responsibility: z
        .string()
        .trim()
        .max(64)
        .refine((name) => name === '' || NAME_PATTERN.test(name), 'a responsibility name: lowercase letters, digits and hyphens')
        .default('')
        .describe("The responsibility proposing, by its name, when a responsibility's run calls; empty from a session."),
      proposals: z.array(PROPOSAL).max(10).default([]).describe('The sessions to propose, best first.'),
      retire: z
        .array(RETIRE)
        .max(BACKLOG)
        .default([])
        .describe("Showing proposals to withdraw in the same write, so a swap never flickers: your own, or another's that a newer card covers (covered_by); never one put off with Later.")
    },
    handler: async ({ responsibility, proposals, retire }) => {
      if (!proposals.length && !retire.length) {
        throw new Error('Pass proposals to add, retire to withdraw, or both.');
      }
      const now = new Date();
      const taskOf = cardTasks(now);
      const judged = proposals.map((proposal) => {
        const { close_task, draft, question, ...card } = proposal;
        const task = taskOf(card.source);
        const file = draft && draftIn(draft);
        const input: ProposalInput = {
          ...card,
          task,
          ...(close_task ? { closesTask: true } : {}),
          ...(file ? { draft: file } : {}),
          ...(question ? { question: { options: optionsOf(question), pick: question.pick } } : {})
        };
        return { input, reason: problemWith(proposal, task, file) };
      });
      const retiring = retire.map(({ covered_by: coveredBy, ...each }) => ({ ...each, coveredBy }));
      const inputs = judged.filter(({ reason }) => !reason).map(({ input }) => input);
      const unusable = judged
        .filter(({ reason }) => reason)
        .map(({ input: { source, title }, reason }) => ({ source, title, reason }));
      const { ledger, added, refused, retired, kept } = updateProposals((current) => {
        const swapped = swapProposals(current, inputs, retiring, now, responsibility, taskOf);
        return { next: swapped.added.length || swapped.retired.length ? swapped.ledger : current, result: swapped };
      });
      if (added.length || retired.length) {
        redrawHome(FOLDERS.HOME);
      }
      return {
        added: added.map(({ id, title }) => ({ id, title })),
        refused: [...refused, ...unusable],
        retired,
        keptShowing: kept,
        showing: showingNow(ledger, now).map(({ id, title, responsibility: badge }) => ({ id, title, responsibility: badge }))
      };
    }
  })
];
