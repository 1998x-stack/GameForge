import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { checkDownloads } from './check-downloads.mjs';

const forgeActions = new Set(['prepare', 'verify', 'develop', 'resume', 'stop', 'approve', 'cancel']);

function forgeResponseMetadata(response, origin) {
  const request = response.request();
  const url = new URL(request.url());
  const project = /^\/api\/forge\/([0-9a-f-]{36})$/i.exec(url.pathname);
  if (url.origin !== new URL(origin).origin || !project || request.method() !== 'POST') return null;
  let action = null;
  try {
    const value = request.postDataJSON()?.action;
    if (forgeActions.has(value)) action = value;
  } catch {
    // Malformed request bodies must not be included in diagnostic output.
  }
  return { action, projectId: project[1], status: response.status() };
}

export function isForgeActionResponse(response, origin, projectId, action) {
  const metadata = forgeResponseMetadata(response, origin);
  return metadata !== null && forgeActions.has(action) &&
    metadata.projectId === projectId && metadata.action === action &&
    new URL(response.request().url()).search === '';
}

export function waitForForgeAction(page, origin, projectId, action) {
  return page.waitForResponse(response => isForgeActionResponse(response, origin, projectId, action));
}

export async function checkForge(browser, origin, request) {
  const context = await browser.newContext({ viewport: { width: 1340, height: 920 } });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  context.on('page', p => p.on('pageerror', err => errors.push(err.message)));
  page.on('pageerror', err => errors.push(err.message));
  let sequence = 0;
  page.on('response', response => {
    const metadata = forgeResponseMetadata(response, origin);
    if (metadata) console.log(JSON.stringify({ event: 'forge-response', sequence: ++sequence, ...metadata }));
  });
  await page.goto(origin);
  await page.getByText('Start your first game').waitFor();
  await page.getByText('＋ New game').click();
  await page.getByLabel('Project name').fill('Night Shift');
  await page.getByText('Create draft').click();
  const loadDesign = page.getByText('Load design');
  await loadDesign.waitFor();
  const projectId = new URL(page.url()).searchParams.get('session');
  assert.ok(projectId, 'Expected a project ID before preparing Forge');
  const [prepared] = await Promise.all([
    waitForForgeAction(page, origin, projectId, 'prepare'),
    loadDesign.click(),
  ]);
  assert.equal(prepared.status(), 200);
  const [response] = await Promise.all([
    waitForForgeAction(page, origin, projectId, 'verify'),
    page.getByText('Build & verify locally').click(),
  ]);
  console.log(JSON.stringify({ event: 'forge-selected-response', ...forgeResponseMetadata(response, origin) }));
  if (!process.env.AI_GAME_SANDBOX_IMAGE) {
    assert.equal(response.status(), 503);
    await page.getByText(/Isolated testing unavailable/).waitFor();
    const id = new URL(page.url()).searchParams.get('session');
    assert.equal((await request(page, '/api/forge/' + id)).state, null);
    console.log('Production refused to launch without a pinned image.');
    await context.close();
    return;
  }
  assert.equal(response.status(), 202);
  const link = page.url();
  await page.close();
  const review = await context.newPage();
  await review.goto(link);
  const id = new URL(link).searchParams.get('session');
  let candidate;
  for(let i=0;i<120;i++){
    const result=await request(review,'/api/forge/'+id);
    if(!result.running){
      console.log(result.state?.phase, result.state?.lastFailure, result.report?.scenarios.map(s=>s.status));
      assert.equal(result.state.phase,'awaiting-approval');
      assert.equal(result.state.modelCalls,0);
      candidate = result;
      break;
    }
    await delay(400);
  }
  assert(candidate?.report?.gameSha256, 'Missing test evidence for the reviewed version');
  await review.getByText('Accept version').waitFor({timeout:5000});
  const tab = name => review.getByRole('tab', { name, exact: true }).click();
  await tab('Game Preview');
  const iframe = review.locator('iframe[title="Game Preview"]');
  await iframe.waitFor();
  assert.equal(await iframe.getAttribute('sandbox'), 'allow-scripts');
  const game = await (await iframe.elementHandle()).contentFrame();
  await game.waitForFunction(() => window.__GAME_TEST__?.getState().phase === 'menu', undefined, {timeout: 5000});
  await iframe.click();
  await review.keyboard.press('Space');
  await game.waitForFunction(() => window.__GAME_TEST__.getState().phase === 'playing', undefined, {timeout: 5000});
  assert.equal(new URL(game.url()).searchParams.get('build'), candidate.state.buildId);
  await checkDownloads(review, candidate.state.buildId, candidate.report);
  await tab('Forge');
  if (process.env.FORGE_SCREENSHOTS) await review.screenshot({path:path.join(process.env.FORGE_SCREENSHOTS,'review.png')});
  await review.getByRole('checkbox').first().check();
  await review.getByText('Accept version').click();
  await review.getByText('accepted',{exact:true}).waitFor({timeout:5000});
  const accepted = await request(review, '/api/forge/' + id);
  assert.equal(accepted.state.phase, 'accepted');
  assert.equal(accepted.state.acceptedBuildId, candidate.state.buildId);
  await review.getByText('Build & verify locally').click();
  await review.getByText('Previous runs').waitFor({timeout:5000});
  await review.getByText('Accept version').waitFor({timeout:50000});
  const next = await request(review, '/api/forge/' + id);
  assert.equal(next.history[0].id, accepted.state.id);
  assert.equal(next.history[0].tests[0].buildId, accepted.state.buildId);
  assert.notEqual(next.state.buildId, accepted.state.buildId);
  await request(review, '/api/forge/' + id, 'POST', {action:'approve',runId:accepted.state.id,reviewed:true},409);
  await review.getByRole('button',{name:'Back to Projects'}).click();
  await review.getByRole('heading',{name:'Night Shift'}).first().waitFor();
  if (process.env.FORGE_SCREENSHOTS) await review.screenshot({path:path.join(process.env.FORGE_SCREENSHOTS,'projects.png')});
  assert.deepEqual(errors, []);
  console.log('Verified in sandbox, matched HTML and ZIP to the report, accepted the first run and rejected stale approval.');
}
