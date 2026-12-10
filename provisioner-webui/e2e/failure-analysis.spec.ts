/*
 * Copyright © 2026. Cloud Software Group, Inc.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures/auth.fixture';
import { POLL_INTERVAL, submitPipeline, goToStatusAndFilter } from './helpers';

/**
 * Failure analysis on the Status page (PCP-27520).
 *
 * Each test runs a real pipeline whose script fails, so the row, the task
 * runs and the pod log are real.
 *   1. Against the real backend: a test server has no AI analysis (no reports
 *      bucket, or the analyzer did not run), so the dialog falls back to the
 *      last ERROR lines, and "Show in log" highlights that line in the log.
 *   2. The analysis endpoint is mocked with an analysis citing the real log
 *      line (the real response's failed step is kept): the row shows the
 *      category tag, the dialog renders the analysis, and the evidence jumps
 *      to the log line.
 */

const TEST_TIMEOUT = 4 * 60 * 1000;

const failingScript = (marker: string) =>
  [
    'echo "=== failure-analysis e2e start ==="',
    `echo "ERROR: ${marker} could not create the VM"`,
    // One very long unbroken ERROR line: it must wrap, never widen the dialog.
    `echo "ERROR: ${marker}-long-${'x'.repeat(400)}"`,
    'echo "=== failure-analysis e2e end ==="',
    'exit 1',
  ].join('\n');

const dataRow = (page: Page, pipelineName: string) =>
  page.locator('.p-datatable-tbody tr:not(.p-datatable-row-expansion)').filter({ hasText: pipelineName });

/** Filter until the run shows up as Failed with its Reason badge, then return its row. */
async function waitForFailedRow(page: Page, pipelineName: string) {
  await goToStatusAndFilter(page);
  const row = dataRow(page, pipelineName);
  const filterButton = page.getByRole('button', { name: 'Filter' });
  await expect(async () => {
    await filterButton.click();
    await expect(row.getByTestId('analysis-reason')).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 180_000, intervals: [POLL_INTERVAL] });
  return row;
}

/** The Failed tags (row and task) are plain status tags; only the Reason badge opens the dialog. */
async function expectFailedTagsNotClickable(row: Locator, expansion?: Locator) {
  await expect(row.locator('.failed-status button')).toHaveCount(1);
  await expect(row.locator('.failed-status button')).toHaveAttribute('data-testid', 'analysis-reason');
  if (expansion) await expect(expansion.locator('.pipeline-task-name button')).toHaveCount(0);
}

/**
 * Exactly the cited line is highlighted, inside the log and scrolled into view.
 * The highlight wraps the line's own text, so its text must be that line (a
 * positioned overlay could sit on a neighbouring line and still look "visible").
 */
async function expectHighlightOnLine(expansion: Locator, line: string) {
  const mark = expansion.locator('.code-block-view pre mark.log-line-highlight');
  await expect(mark).toHaveCount(1, { timeout: 15_000 });
  expect(await mark.textContent()).toBe(line);
  await expect(mark).toBeInViewport();
}

/** Neither the dialog content nor any log block in it is wider than its box. */
async function expectNoHorizontalScroll(dialog: Locator) {
  const overflowing = await dialog.evaluate((el) =>
    [el.querySelector('.p-dialog-content'), ...el.querySelectorAll('.evidence-log pre')]
      .filter((n): n is Element => !!n)
      .filter((n) => n.scrollWidth > n.clientWidth + 1)
      .map((n) => `${n.className}: ${n.scrollWidth} > ${n.clientWidth}`)
  );
  expect(overflowing).toEqual([]);
}

test.describe('Failure analysis', () => {
  test('falls back to the last ERROR lines and jumps to the log line', async ({ loggedInPage: page }) => {
    test.setTimeout(TEST_TIMEOUT);
    const marker = `e2e-fallback-${Date.now()}`;
    const pipelineName = await submitPipeline(page, failingScript(marker));

    const row = await waitForFailedRow(page, pipelineName);
    // A test server has no AI analysis: the badge reads "n/a" and is muted.
    const reason = row.getByTestId('analysis-reason');
    await expect(reason).toContainText('Reason:');
    await expect(row.getByTestId('analysis-category')).toHaveText('n/a');
    await expect(reason).toHaveClass(/tone-muted/);
    await expectFailedTagsNotClickable(row);
    await reason.click();

    const dialog = page.locator('.p-dialog').filter({ hasText: 'Failure analysis' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('analysis-fallback')).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toContainText(`ERROR: ${marker} could not create the VM`);
    // Long log lines wrap: neither the dialog nor its log block scrolls sideways.
    await expectNoHorizontalScroll(dialog);
    // "Show in log" jumps to the last of the listed ERROR lines.
    const errorLines = (await dialog.locator('pre').last().textContent() || '').split('\n').filter((l) => l.trim() !== '');
    const jumpLine = errorLines[errorLines.length - 1];

    await dialog.getByRole('button', { name: 'Show in log' }).click();
    await expect(dialog).toBeHidden();

    const expansion = row.locator('xpath=following-sibling::tr[1]');
    await expect(expansion.locator('.code-block-view pre').filter({ hasText: marker })).toBeVisible({ timeout: 60_000 });
    await expectHighlightOnLine(expansion, jumpLine);

    // The failed task's Failed tag in the expanded row is a plain tag too.
    await expectFailedTagsNotClickable(row, expansion);
  });

  test('renders a mocked AI analysis, the row category tag and the evidence jump', async ({ loggedInPage: page }) => {
    test.setTimeout(TEST_TIMEOUT);
    const marker = `e2e-analysis-${Date.now()}`;
    const citedLine = `ERROR: ${marker} could not create the VM`;

    // Only this test's run is mocked; other failed rows on the page hit the real backend.
    let pipelineName = '';
    await page.route('**/cic2-ws/v1/pipelineruns/*/analysis*', async (route) => {
      const url = new URL(route.request().url());
      if (!pipelineName || decodeURIComponent(url.pathname) !== `/cic2-ws/v1/pipelineruns/${pipelineName}/analysis`) {
        return route.continue();
      }
      if (url.searchParams.get('summary') === 'true') {
        return route.fulfill({
          json: { state: 'ready', category: 'capacity', transient: true, confidenceBand: 'high', summary: `The VM for ${marker} could not be created.` },
        });
      }
      // Keep the real failed step (pod + container) so the log jump hits the real log.
      const real = await (await route.fetch()).json();
      return route.fulfill({
        json: {
          state: 'ready',
          step: real.step,
          analysis: {
            category: 'capacity',
            transient: true,
            complete: true,
            confidence: 0.99,
            confidenceBand: 'high',
            error: `The VM for ${marker} could not be created.`,
            rootCause: `The VM for ${marker} could not be created. The zone has no capacity.`,
            recommendations: ['Retry in another zone.'],
            notInLog: [],
            bandReasons: [],
            causeEvidence: 0,
            model: 'e2e-model',
            analyzerVersion: 'e2e',
            evidence: [
              {
                file: 'pipeline.log',
                line: 2,
                text: citedLine,
                why: 'The script reports the failure.',
                logLine: citedLine,
                context: { start: 1, line: 2, lines: ['=== failure-analysis e2e start ===', citedLine, '=== failure-analysis e2e end ==='] },
              },
            ],
          },
        },
      });
    });

    pipelineName = await submitPipeline(page, failingScript(marker));

    const row = await waitForFailedRow(page, pipelineName);
    const reason = row.getByTestId('analysis-reason');
    await expect(row.getByTestId('analysis-category')).toHaveText('capacity', { timeout: 30_000 });
    await expect(reason).toContainText('Reason:');
    await expect(reason).toHaveAttribute('title', `The VM for ${marker} could not be created.`);
    // An environment cause reads as a warning, apart from the solid red Failed tag.
    await expect(reason).toHaveClass(/tone-warn/);
    // Screen readers hear the category too, not just the action.
    await expect(reason).toHaveAccessibleName(`Reason: capacity. Show failure analysis of ${pipelineName}`);

    // Expand and collapse the row by hand first: PrimeVue then holds the expanded
    // rows as an object keyed by run name, and the log jump must still expand it.
    const toggler = row.locator('button.p-datatable-row-toggle-button');
    await toggler.click();
    await expect(row.locator('xpath=following-sibling::tr[1]').locator('.pipeline-task-name').first()).toBeVisible({ timeout: 60_000 });
    await toggler.click();

    await reason.click();
    const dialog = page.locator('.p-dialog').filter({ hasText: 'Failure analysis' });
    await expect(dialog.getByTestId('analysis-root-cause')).toContainText('The zone has no capacity.');
    await expect(dialog.getByTestId('analysis-recommendations')).toContainText('Retry in another zone.');
    await expect(dialog).toContainText('AI-generated, unverified');

    await dialog.getByTestId('analysis-evidence').locator('summary').click();
    await dialog.getByTestId('show-in-log').click();
    await expect(dialog).toBeHidden();

    const expansion = row.locator('xpath=following-sibling::tr[1]');
    await expect(expansion.locator('.code-block-view pre').filter({ hasText: marker })).toBeVisible({ timeout: 60_000 });
    await expectHighlightOnLine(expansion, citedLine);
  });

  test('says so when the log cannot be loaded, without opening a new tab', async ({ loggedInPage: page }) => {
    test.setTimeout(TEST_TIMEOUT);
    const marker = `e2e-nolog-${Date.now()}`;
    const pipelineName = await submitPipeline(page, failingScript(marker));
    const row = await waitForFailedRow(page, pipelineName);

    await row.getByTestId('analysis-reason').click();
    const dialog = page.locator('.p-dialog').filter({ hasText: 'Failure analysis' });
    await expect(dialog.getByTestId('analysis-fallback')).toBeVisible({ timeout: 30_000 });

    // The step's log request now fails.
    await page.route('**/cic2-ws/v1/pod/*/*/log*', (route) => route.fulfill({ status: 500, body: 'log unavailable' }));
    const popups: unknown[] = [];
    page.context().on('page', (p) => popups.push(p));

    await dialog.getByRole('button', { name: 'Show in log' }).click();
    await expect(page.locator('.Toastify__toast').filter({ hasText: 'The log of this step could not be loaded.' })).toBeVisible({ timeout: 30_000 });
    expect(popups).toHaveLength(0);
    await expect(row.locator('xpath=following-sibling::tr[1]').locator('mark.log-line-highlight')).toHaveCount(0);
  });
});
