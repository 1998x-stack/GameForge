import type { Scene3D, SceneObject3D } from './model';

/**
 * Used unchanged in the editor, the build check and the exported game.
 * Keep this function self-contained: the offline compiler embeds its source.
 * The rolling ball's centre moves at y = radius, in the X/Z plane.
 */
export function createLevelRules(level: Scene3D) {
  const radius = 0.37;
  const limit = 50;
  const spawn = level.objects.find(o => o.role === 'spawn');
  const goal = level.objects.find(o => o.role === 'goal');
  const pickups = level.objects.filter(o => o.role === 'pickup');
  const zone = (o: SceneObject3D) => Math.max(o.scale[0], o.scale[2]) / 2 + 0.35;
  const reaches = (o: SceneObject3D, x: number, z: number) =>
    Math.hypot(x - o.position[0], z - o.position[2]) < zone(o);

  // A separate X/Y/Z radius inflation is inaccurate on elongated shapes.
  // Project onto the ellipsoid by bisecting the closest-point multiplier.
  // A cylinder uses the same projection in X/Z plus distance to the cap.
  function roundDistance(x: number, y: number, z: number, a: number, b: number, c: number) {
    if (a === c && (b === a || y === 0)) return Math.max(0, Math.hypot(x, y, z) - a);
    const aa = a * a, bb = b * b, cc = c * c;
    const xx = x * x * aa, yy = y * y * bb, zz = z * z * cc;
    if (x * x / aa + y * y / bb + z * z / cc <= 1) return 0;
    let low = 0, high = Math.sqrt(xx + yy + zz);
    for (let i = 0; i < 24; i++) {
      const mid = (low + high) / 2;
      if (xx / ((aa + mid) ** 2) + yy / ((bb + mid) ** 2) + zz / ((cc + mid) ** 2) > 1) low = mid;
      else high = mid;
    }
    return high * Math.hypot(x / (aa + high), y / (bb + high), z / (cc + high));
  }

  function collider(object: SceneObject3D) {
    const [rx, ry, rz] = object.rotation.map(d => d * Math.PI / 180);
    const cx = Math.cos(rx), cy = Math.cos(ry), cz = Math.cos(rz);
    const sx = Math.sin(rx), sy = Math.sin(ry), sz = Math.sin(rz);
    // Columns of the mesh's local-to-world XYZ Euler rotation (Three.js default).
    const ux = cy * cz, uy = cx * sz + sx * sy * cz, uz = sx * sz - cx * sy * cz;
    const vx = -cy * sz, vy = cx * cz - sx * sy * sz, vz = sx * cz + cx * sy * sz;
    const wx = sy, wy = -sx * cy, wz = cx * cy;
    const [a, b, c] = object.scale.map(n => n / 2);
    const [ox, oy, oz] = object.position;
    const dy = radius - oy;
    const extentX = a * Math.abs(ux) + b * Math.abs(vx) + c * Math.abs(wx);
    const extentZ = a * Math.abs(uz) + b * Math.abs(vz) + c * Math.abs(wz);
    function intersects(x: number, z: number, r = radius) {
      const dx = x - ox, dz = z - oz;
      if (Math.abs(dx) >= extentX + r || Math.abs(dz) >= extentZ + r) return false;
      const u = Math.abs(dx * ux + dy * uy + dz * uz);
      const v = Math.abs(dx * vx + dy * vy + dz * vz);
      const w = Math.abs(dx * wx + dy * wy + dz * wz);
      const du = Math.max(0, u - a), dv = Math.max(0, v - b), dw = Math.max(0, w - c);
      if (du * du + dv * dv + dw * dw >= r * r) return false;
      if (object.shape === 'box') return true;
      if (object.shape === 'sphere') return roundDistance(u, v, w, a, b, c) < r;
      const edge = roundDistance(u, 0, w, a, b, c);
      return edge * edge + dv * dv < r * r;
    }
    return { object, extentX, extentZ, intersects };
  }
  const colliders = level.objects.filter(o => o.role === 'obstacle' || o.role === 'hazard').map(collider);
  function hit(x: number, z: number, role?: 'obstacle' | 'hazard') {
    for (const item of colliders) {
      if ((!role || item.object.role === role) && item.intersects(x, z)) return item.object;
    }
  }
  return { radius, limit, goal, spawn, pickups, colliders, zone, reaches, hit };
}
