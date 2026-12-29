import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';

import { chromium } from 'playwright';
import { checkForge, waitForForgeAction } from './forge-check.mjs';
const projectId = '00000000-0000-4000-8000-000000000001';
const forgePath = '/api/forge/' + projectId;

async function fixture(verifyStatus, { prepareStatus = 200, deferPrepare = false } = {}) {
  const events = [];
  let releasePrepare;
  const prepareGate = new Promise(resolve => { releasePrepare = resolve; });
  if (!deferPrepare) releasePrepare();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fixture');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      let action = null;
      try { action = JSON.parse(Buffer.concat(chunks)).action ?? null; } catch {}
      // A test-controlled gate fixes response ordering without a timing sleep.
      if (action === 'prepare') await prepareGate;
      const status = action === 'prepare' ? prepareStatus :
        action === 'verify' && url.pathname === forgePath ? verifyStatus : 200;
      events.push({ sequence: events.length + 1, action, projectId: url.pathname.split('/')[3] || null, status });
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ state: null }));
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"state":null}'); return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
      <p>Start your first game</p><button id="new">＋ New game</button>
      <label>Project name <input></label><button id="create">Create draft</button>
      <button id="prepare" disabled>Load design</button>
      <button id="verify" disabled>Build &amp; verify locally</button><p id="error"></p>
      <script>
      const endpoint = ${JSON.stringify(forgePath)};
      window.send = (action, url = endpoint) => fetch(url, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action})});
      document.querySelector('#create').onclick = () => {history.replaceState(null, '', '?session=${projectId}'); document.querySelector('#prepare').disabled=false;};
      document.querySelector('#prepare').onclick = async () => {const response=await send('prepare'); if(response.ok){await fetch(endpoint); document.querySelector('#verify').disabled=false;}};
      document.querySelector('#verify').onclick = async () => {const response=await send('verify'); if(response.status===503) document.querySelector('#error').textContent='Isolated testing unavailable';};
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { origin: `http://127.0.0.1:${server.address().port}`, events, releasePrepare,
    close: async () => {
      releasePrepare();
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    } };
}

for (const expected of [503, 202]) {
  test(`real Chromium: prepare must not satisfy verify ${expected}`, async () => {
    const local = await fixture(expected, { deferPrepare: true });
    let browser;
    try {
      browser = await chromium.launch();
      const page = await browser.newPage();
      const responses = [];
      page.on('response', response => {
        const request = response.request();
        if (request.method() !== 'POST') return;
        let action = null;
        try { action = request.postDataJSON()?.action ?? null; } catch {}
        responses.push({ sequence: responses.length + 1, action, projectId: new URL(request.url()).pathname.split('/')[3] || null, status: response.status() });
      });
      await page.goto(local.origin);
      await page.getByText('Create draft').click();
      await page.getByText('Load design').click();
      const pending = waitForForgeAction(page, local.origin, projectId, 'verify');
      const actualVerify = page.waitForResponse(r => r.request().method() === 'POST' && r.request().postDataJSON()?.action === 'verify');
      local.releasePrepare();
      await page.getByText('Build & verify locally').click();
      const response = await pending;
      await actualVerify;
      console.log(JSON.stringify({ fixture: true, expected, selected: { action: response.request().postDataJSON().action, status: response.status() }, responses }));
      assert.equal(response.status(), expected);
      assert.equal(response.request().postDataJSON().action, 'verify');
      assert.deepEqual(responses.map(({action, status}) => [action, status]), [['prepare', 200], ['verify', expected]]);
    } finally { await browser?.close(); await local.close(); }
  });
}

test('real Chromium: matcher rejects wrong origin, path, method, malformed JSON and action', async () => {
  const local = await fixture(202);
  const foreign = await fixture(202);
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(local.origin);
    const pending = waitForForgeAction(page, local.origin, projectId, 'verify');
    await page.evaluate(async ({ path, foreignOrigin }) => {
      await fetch(path);
      await window.send('verify', foreignOrigin + path);
      await window.send('verify', path + '-other');
      await window.send('verify', '/unrelated' + path);
      await window.send('verify', path + '?report=other');
      await window.send('prepare', path);
      await fetch(path, { method: 'POST', body: 'not json' });
      await window.send('verify', path);
    }, { path: forgePath, foreignOrigin: foreign.origin });
    const response = await pending;
    assert.equal(response.url(), local.origin + forgePath);
    assert.equal(response.status(), 202);
    assert.equal(response.request().postDataJSON().action, 'verify');
  } finally { await browser?.close(); await foreign.close(); await local.close(); }
});

// The fixture tests the real smoke script's sequencing, not the production backend.
test('real Chromium: checkForge waits for prepare and verifies the 503 refusal', async () => {
  const local = await fixture(503);
  const savedImage = process.env.AI_GAME_SANDBOX_IMAGE;
  delete process.env.AI_GAME_SANDBOX_IMAGE;
  let browser;
  try {
    browser = await chromium.launch();
    await checkForge(browser, local.origin, async (page, url) => page.evaluate(async path => (await fetch(path)).json(), url));
    assert.deepEqual(local.events.map(({action, status}) => [action, status]), [['prepare', 200], ['verify', 503]]);
  } finally {
    if (savedImage === undefined) delete process.env.AI_GAME_SANDBOX_IMAGE;
    else process.env.AI_GAME_SANDBOX_IMAGE = savedImage;
    await browser?.close();
    await local.close();
  }
});

test('real Chromium: failed prepare never submits verify', async () => {
  const local = await fixture(503, { prepareStatus: 409 });
  let browser;
  try {
    browser = await chromium.launch();
    await assert.rejects(checkForge(browser, local.origin, () => assert.fail('Unexpected state request')),
      error => error.code === 'ERR_ASSERTION' && error.actual === 409 && error.expected === 200);
    assert.deepEqual(local.events.map(({action, status}) => [action, status]), [['prepare', 409]]);
  } finally { await browser?.close(); await local.close(); }
});
