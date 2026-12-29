// Node 22.16+ executes the same trusted TypeScript source as Next.js.
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootUrl = pathToFileURL(root + path.sep).href;
registerHooks({resolve(specifier, context, nextResolve) {
  let candidate;
  if (specifier.startsWith('@/')) candidate = path.join(root, specifier.slice(2));
  else if (specifier.startsWith('.') && context.parentURL?.startsWith(rootUrl) && !context.parentURL.includes('/node_modules/')) {
    candidate = fileURLToPath(new URL(specifier, context.parentURL));
  }
  if (candidate === path.join(root, 'lib/security/game-policy.json')) {
    return { ...nextResolve(pathToFileURL(candidate).href, context), importAttributes: { type: 'json' } };
  }
  if (candidate && !path.extname(candidate)) {
    for (const file of [candidate + '.ts', candidate + '.mjs', path.join(candidate,'index.ts')]) {
      if (fs.existsSync(file)) return nextResolve(pathToFileURL(file).href, context);
    }
  }
  return nextResolve(specifier, context);
}});
