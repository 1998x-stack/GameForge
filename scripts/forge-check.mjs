import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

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
  const launched = page.waitForResponse(r => r.url().includes('api/forge') && r.request().method()==='POST' && r.status()===202);
  await page.getByText('Build & verify locally').click();
  await launched;
  const link = page.url();
  await page.close();
  const review = await context.newPage();
  await review.goto(link);
  const id = new URL(link).searchParams.get('session');
  for(let i=0;i<60;i++){
    const result=await request(review,'/api/forge/'+id);
    if(!result.running){
      console.log(result.state?.phase, result.state?.lastFailure, result.report?.scenarios.map(s=>s.status));
      assert.equal(result.state.phase,'awaiting-approval');
      assert.equal(result.state.modelCalls,0);
      break;
    }
    await delay(400);
  }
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
  await tab('Forge');
  if (process.env.FORGE_SCREENSHOTS) await review.screenshot({path:path.join(process.env.FORGE_SCREENSHOTS,'review.png')});
  await review.getByRole('checkbox').first().check();
  await review.getByText('Accept version').click();
  await review.getByText('accepted',{exact:true}).waitFor({timeout:5000});
  const accepted = await request(review, '/api/forge/' + id);
  assert.equal(accepted.state.phase, 'accepted');
  await review.getByText('Build & verify locally').click();
  await review.getByText('Previous runs').waitFor({timeout:5000});
  await review.getByText('Accept version').waitFor({timeout:10000});
  const next = await request(review, '/api/forge/' + id);
  assert.equal(next.history[0].id, accepted.state.id);
  assert.equal(next.history[0].tests[0].buildId, accepted.state.buildId);
  assert.notEqual(next.state.buildId, accepted.state.buildId);
  await request(review, '/api/forge/' + id, 'POST', {action:'approve',runId:accepted.state.id,reviewed:true},409);
  await review.getByRole('button',{name:'Back to Projects'}).click();
  await review.getByRole('heading',{name:'Night Shift'}).first().waitFor();
  if (process.env.FORGE_SCREENSHOTS) await review.screenshot({path:path.join(process.env.FORGE_SCREENSHOTS,'projects.png')});
  assert.deepEqual(errors, []);
  console.log('Verified in sandbox, accepted first run, checked history and rejected stale approval.');
}
