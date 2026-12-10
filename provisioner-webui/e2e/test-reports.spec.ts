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

import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/auth.fixture';
import { POLL_INTERVAL, submitPipeline, goToStatusAndFilter } from './helpers';

/**
 * Post-install test reports on the Status page (PCP-27522, PCP-27736).
 *
 * Each test runs a real pipeline that succeeds, so the row and its expansion are real.
 *   1. Against the real backend: a test server's runs uploaded no test report (or there is no
 *      reports bucket), so the expanded row asks for them and shows no "Test reports" box.
 *   2. The list endpoint is mocked with two reports (one from an older console without
 *      report.html), and report.html is mocked: the box shows each package's outcome and counts,
 *      "Open report" opens report.html through the webui in a new tab, and the download link
 *      points at the bundle.
 *   3. The run is created with an instance and the post-install tests selected (added to the
 *      recipe's guiEnv on its way to the real server, which writes the labels): the Instance /
 *      Tests cell shows the instance, the Tests label appears only once the run has ended, and
 *      clicking it expands the row onto its Test reports box.
 */

const TEST_TIMEOUT = 4 * 60 * 1000;
const SCRIPT = ['echo "=== test-reports e2e ==="', 'exit 0'].join('\n');
// Long enough to see the row while it is still running.
const SLOW_SCRIPT = ['echo "=== test-reports e2e (labels) ==="', 'sleep 90', 'exit 0'].join('\n');

const dataRow = (page: Page, pipelineName: string) =>
  page.locator('.p-datatable-tbody tr:not(.p-datatable-row-expansion)').filter({ hasText: pipelineName });

/** Filter until the run shows up as Succeeded, then return its row. */
async function waitForSucceededRow(page: Page, pipelineName: string) {
  await goToStatusAndFilter(page);
  const row = dataRow(page, pipelineName);
  const filterButton = page.getByRole('button', { name: 'Filter' });
  await expect(async () => {
    await filterButton.click();
    await expect(row.getByText('Succeeded', { exact: true }).first()).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 180_000, intervals: [POLL_INTERVAL] });
  return row;
}

test.describe('Test reports', () => {
  test('a run without test reports shows no Test reports box', async ({ loggedInPage: page }) => {
    test.setTimeout(TEST_TIMEOUT);
    const pipelineName = await submitPipeline(page, SCRIPT);
    const row = await waitForSucceededRow(page, pipelineName);

    const listed = page.waitForResponse((r) => decodeURIComponent(new URL(r.url()).pathname) === `/cic2-ws/v1/pipelineruns/${pipelineName}/test-reports`);
    await row.locator('button.p-datatable-row-toggle-button').click();
    const response = await listed;
    expect(response.status()).toBe(200);
    expect(['none', 'disabled']).toContain((await response.json()).state);

    const expansion = row.locator('xpath=following-sibling::tr[1]');
    await expect(expansion.locator('.pipeline-task-name').first()).toBeVisible({ timeout: 60_000 });
    await expect(expansion.getByTestId('test-reports')).toHaveCount(0);
  });

  test('lists the reports and opens report.html through the webui', async ({ loggedInPage: page }) => {
    test.setTimeout(TEST_TIMEOUT);
    let pipelineName = '';
    await page.route('**/cic2-ws/v1/pipelineruns/*/test-reports', async (route) => {
      if (!pipelineName || decodeURIComponent(new URL(route.request().url()).pathname) !== `/cic2-ws/v1/pipelineruns/${pipelineName}/test-reports`) {
        return route.continue();
      }
      return route.fulfill({
        json: {
          state: 'ready',
          reports: [
            {
              package: 'tp-mcp-hub', runId: 'e2e-hub-run', hasReport: true, hasBundle: true, href: '/cic2-ws/v1/test-report-files/e2e.token/report.html', title: 'Full regression', outcome: 'failed',
              counts: { passed: 934, failed: 2, flaky: 1, skipped: 39, notRun: 0, total: 976 }, durationMs: 24345917,
            },
            { package: 'tp-o11y-service', runId: 'e2e-o11y-run', hasReport: false, hasBundle: true, outcome: 'incomplete', counts: { passed: 370, notRun: 26 }, durationMs: 5880000 },
          ],
        },
      });
    });
    await page.context().route('**/cic2-ws/v1/test-report-files/e2e.token/report.html', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><html><head><title>e2e report</title></head><body><h1 data-testid="e2e-report">Read-only report</h1></body></html>' })
    );

    pipelineName = await submitPipeline(page, SCRIPT);
    const row = await waitForSucceededRow(page, pipelineName);
    await row.locator('button.p-datatable-row-toggle-button').click();
    const box = row.locator('xpath=following-sibling::tr[1]').getByTestId('test-reports');
    await expect(box).toBeVisible({ timeout: 60_000 });

    // The summary row, expanded by default.
    await expect(box.getByTestId('test-reports-overall')).toHaveText('2 failed');
    await expect(box.getByTestId('test-reports-summary')).toHaveText('2 packages');
    await expect(box.getByTestId('test-reports-counts').locator('.count-badge')).toHaveText(['1,304 passed', '2 failed', '1 flaky', '39 skipped', '26 not run']);
    await expect(box.getByTestId('test-reports-toggle')).toHaveAttribute('aria-expanded', 'true');

    // PCP-27736: the summary bar and the package bars sit in the same column.
    const barLeft = (locator: ReturnType<typeof box.locator>) => locator.locator('.test-reports-bar').first().evaluate((el) => Math.round(el.getBoundingClientRect().left));
    const summaryLeft = await barLeft(box.locator('.test-reports-head'));
    expect(await barLeft(box.getByTestId('test-report').nth(0))).toBe(summaryLeft);
    expect(await barLeft(box.getByTestId('test-report').nth(1))).toBe(summaryLeft);

    const reports = box.getByTestId('test-report');
    await expect(reports).toHaveCount(2);
    const hub = reports.nth(0);
    await expect(hub).toContainText('MCP Hub');
    await expect(hub).toContainText('tp-mcp-hub');
    await expect(hub.getByTestId('test-report-outcome')).toHaveText('failed');
    await expect(hub.locator('.count-badge')).toHaveText(['934 passed', '2 failed', '1 flaky', '39 skipped']);
    await expect(hub).toContainText('6h 45m');
    await expect(hub.getByTestId('test-report-download')).toHaveText('Download');
    await expect(hub.getByTestId('test-report-download')).toHaveAttribute('href', `/cic2-ws/v1/pipelineruns/${pipelineName}/test-report-bundles/tp-mcp-hub/e2e-hub-run`);
    await expect(hub.getByTestId('test-report-download')).toHaveAttribute('download', 'tp-mcp-hub-e2e-hub-run.tar.gz');

    // An older console's report (no report.html): outcome and download, no "Open report".
    const o11y = reports.nth(1);
    await expect(o11y.getByTestId('test-report-outcome')).toHaveText('incomplete');
    await expect(o11y.getByTestId('test-report-open')).toHaveCount(0);
    await expect(o11y.getByTestId('test-report-download')).toBeVisible();

    // Hide / Show folds the per-package lines.
    await box.getByTestId('test-reports-toggle').click();
    await expect(reports.first()).toBeHidden();
    await box.getByTestId('test-reports-toggle').click();
    await expect(reports.first()).toBeVisible();

    const [popup] = await Promise.all([page.waitForEvent('popup'), hub.getByTestId('test-report-open').click()]);
    // The signed link from the list: the report's files need no session cookie under it.
    await expect(popup).toHaveURL(/\/cic2-ws\/v1\/test-report-files\/e2e\.token\/report\.html$/);
    await expect(popup.getByTestId('e2e-report')).toHaveText('Read-only report');
    await popup.close();
  });

  test('shows the instance, and once the run has ended a Tests label that opens its reports', async ({ loggedInPage: page }) => {
    test.setTimeout(TEST_TIMEOUT);
    const instance = 'ins-e2e-27736';
    // The run selects the tests (as a gcp-k3s deploy would); the real server writes the labels.
    await page.route('**/*', async (route) => {
      const request = route.request();
      const body = request.method() === 'POST' ? request.postDataJSON?.() : null;
      if (!body?.content || typeof body.content !== 'object') {
        return route.fallback();
      }
      body.content.meta = body.content.meta || {};
      body.content.meta.guiEnv = {
        ...body.content.meta.guiEnv,
        GUI_GCP_INSTANCE_NAME: instance,
        GUI_TP_MCP_TEST_TOOLS_INSTALL: true,
        GUI_TP_MCP_TEST_AUTORUN: 'smoke',
        GUI_TP_MCP_TEST_AUTORUN_O11Y: 'smoke',
      };
      return route.continue({ postData: JSON.stringify(body) });
    });
    // No report was kept for this run.
    let pipelineName = '';
    await page.route('**/cic2-ws/v1/pipelineruns/*/test-reports', (route) =>
      pipelineName && decodeURIComponent(new URL(route.request().url()).pathname) === `/cic2-ws/v1/pipelineruns/${pipelineName}/test-reports`
        ? route.fulfill({ json: { state: 'none', reports: [] } })
        : route.continue(),
    );

    pipelineName = await submitPipeline(page, SLOW_SCRIPT);
    await goToStatusAndFilter(page);
    await expect(page.locator('.p-datatable-thead th').filter({ hasText: 'Instance / Tests' })).toBeVisible();
    // Region is hidden by default.
    await expect(page.locator('.p-datatable-thead th').filter({ hasText: /^Region$/ })).toHaveCount(0);

    // Still running: the instance, no label (there is nothing to open yet).
    const row = dataRow(page, pipelineName);
    await expect(async () => {
      await page.getByRole('button', { name: 'Filter' }).click();
      await expect(row.getByTestId('instance-name')).toHaveText(instance, { timeout: 5_000 });
    }).toPass({ timeout: 60_000, intervals: [POLL_INTERVAL] });
    await expect(row.getByText('Succeeded', { exact: true })).toHaveCount(0);
    await expect(row.getByTestId('tests-label')).toHaveCount(0);

    // Ended: the label, which expands the row onto the Test reports box.
    await waitForSucceededRow(page, pipelineName);
    const label = row.getByTestId('tests-label');
    await expect(label).toHaveText('Hub smoke · o11y smoke');
    await label.click();
    const box = row.locator('xpath=following-sibling::tr[1]').getByTestId('test-reports');
    await expect(box).toBeVisible({ timeout: 60_000 });
    await expect(box).toHaveAttribute('data-run', pipelineName);
    await expect(box.getByTestId('test-reports-empty')).toContainText('the tests were selected');
  });
});
