import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isForgeActionResponse as match } from './forge-check.mjs';
const origin = 'http://127.0.0.1:3000';
const id = '00000000-0000-4000-8000-000000000001';
const url = origin + '/api/forge/' + id;
// Logic regression only: constructed response objects, not browser evidence.
function response({ target = url, method = 'POST', action = 'verify', malformed = false, status = 202 } = {}) {
  return { url: () => target, status: () => status, request: () => ({ url: () => target, method: () => method, postDataJSON: () => { if (malformed) throw new SyntaxError('invalid JSON'); return { action }; } }) };
}
for (const status of [503, 202]) {
  test(`verify ${status}: prepare 200 must not be selected`, () => {
    const selected = [response({action:'prepare', status:200}), response({status})].find(r => match(r, origin, id, 'verify'));
    assert.equal(selected?.status(), status);
  });
}
for (const [name, options] of [
  ['foreign origin', {target: 'http://localhost:3000/api/forge/' + id}],
  ['other project', {target: url.slice(0, -1) + '2'}],
  ['prefix path', {target: origin + '/prefix/api/forge/' + id}],
  ['suffix path', {target: url + '/other'}],
  ['unexpected query', {target: url + '?report=other'}],
  ['GET', {method:'GET'}],
  ['invalid JSON', {malformed:true}],
  ['other action', {action:'prepare'}],
  ['approve action', {action:'approve'}],
]) test(`reject ${name}`, () => assert.equal(match(response(options), origin, id, 'verify'), false));
test('accept matching prepare response', () => assert.equal(match(response({action:'prepare',status:200}), origin, id, 'prepare'), true));
