/** Package only the frozen pilot document with a fixed, three-module dependency graph. */
import fs from 'node:fs';
import { parse } from 'acorn';
import { frozenMission } from '../game-environment/mission-001.mjs';
import protocol from '../../sandbox/scoped-protocol.cjs';

function inline(source, imports) {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const nodes = ast.body.filter((n) => n.type === 'ImportDeclaration');
  if (nodes.length !== imports.size || new Set(nodes.map((n) => n.source.value)).size !== imports.size)
    throw Error('Unexpected pilot imports');
  for (const node of nodes.reverse()) {
    const url = imports.get(node.source.value);
    if (!url) throw Error('Unexpected pilot dependency');
    source = source.slice(0, node.source.start) + JSON.stringify(url) + source.slice(node.source.end);
  }
  return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
}

export function portablePilot(build, expectedSha) {
  protocol.validateBuild(build);
  const mission = frozenMission();
  const files = new Map(build.files.map((f) => [f.path, f.text]));
  const corePath = protocol.PREFIX + 'core.mjs';
  const document = files.get(protocol.ENTRY);
  if (
    build.sourceSha !== expectedSha ||
    files.size !== 4 ||
    document !== mission.files[2].text ||
    files.get(protocol.GEP) !==
      fs.readFileSync(new URL('../game-environment/gep-v1.mjs', import.meta.url), 'utf8')
  )
    throw Error('Unexpected pilot source');
  const core = inline(files.get(corePath), new Map());
  const gep = inline(files.get(protocol.GEP), new Map([['../..' + corePath, core]]));
  const browser = inline(
    files.get(protocol.PREFIX + 'browser.mjs'),
    new Map([
      ['./core.mjs', core],
      ['../../../lib/game-environment/gep-v1.mjs', gep],
    ]),
  );
  const tag = '<script type="module" src="./browser.mjs"></script>';
  if (!document.includes(tag)) throw Error('Unexpected pilot document');
  const child = document.replace(tag, () => '<script type="module" src="' + browser + '"></script>');
  const escaped = child
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self' about:; style-src 'unsafe-inline'; script-src data:; connect-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Arena Survival · Charger review candidate</title>
<style>html,body,iframe{margin:0;border:0;background:#0b1018;color:#fff;width:100%;height:100%;display:block}</style></head>
<body><iframe title="Arena Survival game" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escaped}"></iframe></body></html>`;
}
