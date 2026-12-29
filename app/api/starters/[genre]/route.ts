import fs from 'node:fs/promises';
import path from 'node:path';
import { renderGameHtml } from '@/lib/build/packager';
import { previewResponse } from '@/lib/build/preview';
import { isStarter } from '@/lib/workspace/starter';

// A read-only play session never allocates a project, cookie or build.
export async function GET(_request: Request, { params }: { params: { genre: string } }) {
  if (!isStarter(params.genre)) return new Response('Unknown game', { status: 404 });
  try {
    const base = path.join(process.cwd(), 'workspace');
    const sources = await Promise.all([
      fs.readFile(path.join(base, 'lib', 'utils.js'), 'utf8'),
      fs.readFile(path.join(base, 'templates', params.genre, 'game.js'), 'utf8'),
    ]);
    const errors: string[] = [];
    const html = renderGameHtml(sources, [], errors);
    if (errors.length) throw new Error();
    return previewResponse(html);
  } catch {
    return new Response('Game unavailable', { status: 503 });
  }
}
