#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOLDERS } from '../../../src/config';
import { renderTemplate } from '../../../src/knowledge/utils';
import { agentColors, agentDisplayName, agentEmoji } from '../../../src/shared/agent-name';
import { todayDate } from '../../../src/shared/date';
import { writeFileSync } from '../../../src/shared/home-files';
import { HOUSE_CSS, sideBanner } from '../../../src/shared/house';
import { escapeHtml } from '../../../src/shared/html';
import { jsonBlock } from '../../../src/shared/json-block';
import { THEME_BLOCK } from '../../../src/shared/theme';
import { buildFinance, loadFinance } from './build';
import { argValue } from './calendar';
import { renderTax } from './dashboard';
import { updateRates } from './rates';

/**
 * The finances dashboard, a project page in the house style (src/shared/house.ts): the template with
 * this build's data in its `finance-data` block and the tax view on its Tax tab. Pure for a
 * given folder, `today` and the home's identity.
 *
 * Usage: bun page.ts [--today YYYY-MM-DD]   fetches any exchange rates missing (rates.ts), then
 *        writes <projects>/finances/dashboard.html and prints its path
 */

const TEMPLATE = join(import.meta.dir, '..', 'references', 'dashboard.html');

export const renderFinances = (dir: string, today: string): string => {
  const input = loadFinance(dir, today);
  const tax =
    input.entities.length === 0
      ? { css: '', html: '<p class="hint">No entity profiles yet: ask your agent to set up your taxes.</p>' }
      : renderTax(dir, today);
  const name = agentDisplayName();
  return renderTemplate(readFileSync(TEMPLATE, 'utf8'), {
    TITLE: escapeHtml(`Finances · ${name}`),
    HOUSE: HOUSE_CSS,
    THEME: THEME_BLOCK,
    BANNER: sideBanner({
      name,
      emoji: agentEmoji(),
      colors: agentColors(),
      dateline: 'projects/finances',
      home: '../../dashboard.html'
    }),
    GENERATED: today,
    TAX: tax.html,
    TAX_CSS: tax.css,
    DATA: jsonBlock('finance-data', buildFinance(input), 'finances')
  });
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  const dir = argValue(args, '--dir') ?? join(FOLDERS.PROJECTS, 'finances');
  if (!existsSync(dir)) {
    console.error(`no finances project at ${dir}`);
    process.exit(1);
  }
  const today = argValue(args, '--today') ?? todayDate();
  const rates = await updateRates(dir, today);
  rates.missing.forEach((line) => console.error(`no exchange rates for ${line}`));
  const path = join(dir, 'dashboard.html');
  writeFileSync(path, renderFinances(dir, today));
  console.log(path);
}
