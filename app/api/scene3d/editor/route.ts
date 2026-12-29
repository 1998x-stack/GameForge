import { previewResponse } from '@/lib/build/preview';
import { starterScene3D } from '@/lib/scene3d/model';
import { compileScene3DOffline } from '@/lib/scene3d/offline';

// Only the generic editing runtime is public. Level data travels inside the authenticated editor.
export function GET() {
  return previewResponse(compileScene3DOffline(starterScene3D(), true));
}
