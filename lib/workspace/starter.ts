import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from '@/lib/config';
import { loadGameTemplate } from '@/lib/game-design/registry';
import { validateWorkspacePath } from '@/lib/security/validation';

export function isStarter(value: unknown): value is typeof CONFIG.forge.templates[number] {
  return CONFIG.forge.templates.some(key => key === value);
}

/** An existing project can adopt a design without overwriting its scripts. */
export function prepareStarter(root: string, template: string) {
  const scaffold = path.join(process.cwd(), 'workspace');
  const { design } = loadGameTemplate(scaffold, template);
  const file = validateWorkspacePath('game.design.json', root, true);
  const source = validateWorkspacePath('scripts/game.js', root, true);
  const seedSource = !fs.existsSync(source) && !fs.readdirSync(path.dirname(source))
    .some(name => name.endsWith('.js') && name !== 'utils.js');
  const code = seedSource ? fs.readFileSync(path.join(scaffold, 'templates', design.genre, 'game.js')) : null;
  fs.writeFileSync(file, JSON.stringify(design, null, 2), { flag: 'wx', mode: 0o600 });
  try {
    if (code) fs.writeFileSync(source, code, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    fs.unlinkSync(file);
    throw error;
  }
  return { seedSource };
}
