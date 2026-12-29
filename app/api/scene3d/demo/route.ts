import { previewResponse } from '@/lib/build/preview';
import { crystalRelayScene } from '@/lib/scene3d/model';
import { compileScene3DOffline } from '@/lib/scene3d/offline';

// A fixed, read-only level. Never accept scene JSON or allocate a workspace here.
export function GET(request: Request) {
  const chinese = new URL(request.url).searchParams.get('lang') === 'zh';
  try {
    return previewResponse(compileScene3DOffline(crystalRelayScene(chinese)));
  } catch {
    return new Response('3D game unavailable', { status: 503 });
  }
}
