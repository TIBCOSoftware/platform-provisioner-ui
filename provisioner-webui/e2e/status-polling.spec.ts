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
import { POLL_INTERVAL, submitPipeline, goToStatusAndFilter, expandAndOpenLog, getLogCode } from './helpers';

/**
 * Status page polling and log panes (PCP-27624).
 *
 * - Stopping one run used to reload the whole list and leave every other Running
 *   row frozen until Filter was clicked again.
 * - Collapsing a row whose log streamed left that row's polling paused for good.
 * - A chunk of any log stream scrolled the last log pane of the table, not its own.
 *
 * None of these tests clicks Filter once the scenario starts: rows must reach
 * their final state through polling alone.
 */

const LONG_SCRIPT = ['echo "=== status-polling e2e: long run ==="', 'sleep 600'].join('\n');
// Long enough to still be Running when Stop is clicked (the Filter retry below can
// take a minute), short enough to finish well within the test.
const SHORT_SCRIPT = [
  'echo "=== status-polling e2e: short run ==="',
  'sleep 120',
  'echo "=== status-polling e2e: short run done ==="',
].join('\n');
// Streams a line a second for a minute: still streaming when a status poll (every
// 20 s) sees it, and when the row is collapsed.
const COLLAPSE_SCRIPT = [
  'for i in $(seq 1 60); do',
  '  echo "collapse-counter: $i / 60"',
  '  sleep 1',
  'done',
].join('\n');
// Fills a log pane (max 680 px) within seconds, then keeps adding lines.
const SCROLL_SCRIPT = (label: string) =>
  [
    'for i in $(seq 1 240); do',
    `  echo "scroll-${label} line $i"`,
    `  echo "scroll-${label} line $i (continued)"`,
    '  sleep 0.5',
    'done',
  ].join('\n');

const TEST_TIMEOUT = 8 * 60 * 1000;

const dataRow = (page: Page, name: string) =>
  page.locator('.p-datatable-tbody tr:not(.p-datatable-row-expansion)').filter({ hasText: name });

test.describe('Status page polling', () => {
  test('Stop leaves the other Running rows updating without a Filter', async ({
    loggedInPage: page,
  }) => {
    test.setTimeout(TEST_TIMEOUT);

    const longRun = await submitPipeline(page, LONG_SCRIPT);
    console.log('Long run submitted:', longRun);
    const shortRun = await submitPipeline(page, SHORT_SCRIPT);
    console.log('Short run submitted:', shortRun);

    await goToStatusAndFilter(page);
    const longRow = dataRow(page, longRun);
    const shortRow = dataRow(page, shortRun);

    // Retry Filter until both rows are listed (the Name column may be empty on first load)
    const filterButton = page.getByRole('button', { name: 'Filter' });
    await expect(async () => {
      await filterButton.click();
      await expect(longRow).toBeVisible();
      await expect(shortRow).toBeVisible();
      await expect(longRow.getByRole('button', { name: 'Stop' })).toBeVisible();
    }).toPass({ timeout: 60_000, intervals: [POLL_INTERVAL] });
    // The other run must still be Running when Stop is clicked, or reaching
    // Succeeded later would prove nothing about the polling after Stop.
    await expect(shortRow.getByRole('button', { name: 'Stop' })).toBeVisible();

    // ── Stop the long run; from here on, never click Filter ────────
    await longRow.getByRole('button', { name: 'Stop' }).click();
    console.log('Long run stopped');

    // The stopped run reaches its final state by itself ...
    await expect(longRow.locator('td').nth(1)).toContainText('Cancelled', { timeout: 120_000 });
    await expect(longRow.getByRole('button', { name: 'Stop' })).toHaveCount(0);
    console.log('Stopped run shows Cancelled');

    // ... and the other Running row keeps being polled until it finishes.
    await expect(shortRow.locator('td').nth(1)).toContainText('Succeeded', { timeout: 4 * 60_000 });
    console.log('Other run reached Succeeded without a Filter');

    await page.screenshot({ path: 'e2e/screenshots/status-polling-after-stop.png', fullPage: true });
  });

  test('collapsing a row whose log streams keeps the row updating without a Filter', async ({
    loggedInPage: page,
  }) => {
    test.setTimeout(TEST_TIMEOUT);

    const run = await submitPipeline(page, COLLAPSE_SCRIPT);
    console.log('Run submitted:', run);
    await goToStatusAndFilter(page);
    await expandAndOpenLog(page, run);

    const logCode = getLogCode(page);
    await expect(async () => {
      expect(await logCode.textContent()).toContain('collapse-counter: 1 / 60');
    }).toPass({ timeout: 120_000, intervals: [POLL_INTERVAL] });
    // Let a status poll (every 20 s) see the stream: it then leaves the next
    // refresh to the stream, which the collapse below aborts.
    await page.waitForTimeout(25_000);
    expect(await logCode.textContent()).not.toContain('collapse-counter: 60 / 60');

    // ── Collapse while the log streams; from here on, never click Filter ──
    const row = dataRow(page, run);
    await row.locator('button.p-datatable-row-toggle-button').click();
    console.log('Row collapsed while its log streams');

    await expect(row.locator('td').nth(1)).toContainText('Succeeded', { timeout: 4 * 60_000 });
    console.log('Collapsed run reached Succeeded without a Filter');
  });

  test('each log pane follows its own stream, and only while its user is at the bottom', async ({
    loggedInPage: page,
  }) => {
    test.setTimeout(TEST_TIMEOUT);

    const runA = await submitPipeline(page, SCROLL_SCRIPT('a'));
    const runB = await submitPipeline(page, SCROLL_SCRIPT('b'));
    console.log('Runs submitted:', runA, runB);
    await goToStatusAndFilter(page);
    const rowA = dataRow(page, runA);
    const rowB = dataRow(page, runB);
    const filterButton = page.getByRole('button', { name: 'Filter' });
    await expect(async () => {
      await filterButton.click();
      await expect(rowA).toBeVisible();
      await expect(rowB).toBeVisible();
    }).toPass({ timeout: 60_000, intervals: [POLL_INTERVAL] });

    // Expand both rows and open the generic-runner step log of each
    const openLog = async (row: Locator) => {
      await row.locator('button.p-datatable-row-toggle-button').click();
      const expansion = row.locator('xpath=following-sibling::tr[1]');
      const step = expansion
        .locator('.pipeline-task-name')
        .filter({ hasText: /^generic-runner/ })
        .locator('xpath=following-sibling::div[contains(@class, "pipeline-task-step")][1]');
      await expect(step).toBeVisible({ timeout: 90_000 });
      await step.click();
      // The pane's scroll container is the code block's <pre> (max-height 680 px)
      return expansion.locator('.code-block-view pre:visible');
    };
    const paneA = await openLog(rowA);
    const paneB = await openLog(rowB);

    // Both panes stream and overflow
    const overflows = (pane: Locator) => pane.evaluate((el) => el.scrollHeight > el.clientHeight + 100);
    await expect.poll(() => overflows(paneA), { timeout: 120_000, intervals: [POLL_INTERVAL] }).toBe(true);
    await expect.poll(() => overflows(paneB), { timeout: 120_000, intervals: [POLL_INTERVAL] }).toBe(true);

    const scrollTo = (pane: Locator, where: 'top' | 'bottom') =>
      pane.evaluate((el, w) => {
        el.scrollTop = w === 'top' ? 0 : el.scrollHeight;
      }, where);
    const scrollTop = (pane: Locator) => pane.evaluate((el) => el.scrollTop);
    const distanceToBottom = (pane: Locator) => pane.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    const lines = (pane: Locator) => pane.evaluate((el) => (el.textContent || '').split('\n').length);

    // Each pane in turn: the reader scrolls up, the other stays at the bottom.
    // Before the fix, every chunk scrolled the last pane of the table only, so
    // one of the two rounds failed whichever row is last.
    for (const [reader, follower, label] of [
      [paneA, paneB, 'A reads, B follows'],
      [paneB, paneA, 'B reads, A follows'],
    ] as const) {
      await scrollTo(follower, 'bottom');
      await scrollTo(reader, 'top');
      const before = await lines(follower);
      await page.waitForTimeout(5_000); // new lines arrive in both panes
      expect(await lines(follower), `${label}: new lines arrived`).toBeGreaterThan(before);
      expect(await scrollTop(reader), `${label}: the reader keeps its position`).toBeLessThan(50);
      expect(await distanceToBottom(follower), `${label}: the follower shows the tail`).toBeLessThan(40);
      console.log(`${label}: ok`);
    }

    await page.screenshot({ path: 'e2e/screenshots/status-polling-log-panes.png', fullPage: true });
  });
});
