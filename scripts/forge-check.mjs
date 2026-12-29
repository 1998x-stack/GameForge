import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { checkDownloads } from './check-downloads.mjs';

export async function checkForge(browser, origin, request) {
  const context = await browser.newContext({ viewport: { width: 1340, height: 920 } });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  context.on('page', p => p.on('pageerror', err => errors.push(err.message)));
  page.on('pageerror', err => errors.push(err.message));
  page.on('response', r => {if(r.status() >= 400) console.log(r.status(), r.url())});
  await page.goto(origin);
  await page.getByText('Start your first game').waitFor();
  await page.getByText('＋ New game').click();
  await page.getByLabel('Project name').fill('Night Shift');
  await page.getByText('Create draft').click();
  await page.getByText('Load design').click();
  const launched = page.waitForResponse(r => r.url().includes('/api/forge/') &&
    r.request().method() === 'POST' && r.request().postDataJSON()?.action === 'verify');
  await page.getByText('Build & verify locally').click();
  const response = await launched;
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
