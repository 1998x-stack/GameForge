/** Editor only. Serialized into the isolated viewport, never the exported game. */
export function createMapView(THREE: any, world: any, actors: any, canvas: HTMLCanvasElement) {
  // X points right, Z points down, matching the play controls. An orthographic
  // ray through a raised object hits the ground at the very same X and Z.
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 180);
  camera.up.set(0, 0, -1);
  const centre = new THREE.Vector3();
  const fog = world.fog;
  let active = false;
  let fitAll = true;
  let height = 20;
  let width = 20;
  let points: [number, number][] = [];
  let destination = '';
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:none';
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('data-reference-route', '');
  canvas.after(svg);
  function line(color: string, size: string) {
    const element = document.createElementNS(ns, 'polyline');
    element.setAttribute('stroke', color);
    element.setAttribute('stroke-width', size);
    element.setAttribute('stroke-linejoin', 'round');
    element.setAttribute('stroke-linecap', 'round');
    element.setAttribute('fill', 'none');
    svg.append(element);
    return element;
  }
  const border = line('#0e253e', '5');
  const path = line('#7bf8e3', '2.5');
  path.setAttribute('stroke-dasharray', '7 6');

  function draw() {
    svg.style.display = active && points.length > 1 ? 'block' : 'none';
    if (!active || !points.length) return;
    const coords = points.map(([x, z]) =>
      [((x - centre.x) / width + 0.5) * canvas.clientWidth, ((z - centre.z) / height + 0.5) * canvas.clientHeight].join(','),
    ).join(' ');
    border.setAttribute('points', coords);
    path.setAttribute('points', coords);
  }
  function update() {
    if (!active) return;
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    const aspect = w / h;
    if (fitAll) {
      const bounds = new THREE.Box3().setFromObject(actors);
      const size = bounds.getSize(new THREE.Vector3());
      bounds.getCenter(centre);
      centre.y = 0;
      // Reserve the tool bar at the bottom and the camera buttons above or
      // to the right. Keep trigger rings and a detour around objects in frame.
      const compact = w <= 460 || h <= 320;
      const top = Math.min(h * 0.25, compact ? 49 : w > 760 && h > 480 ? 96 : 56);
      const bottom = Math.min(h * 0.28, 62);
      const clearWidth = Math.max(w * 0.55, w - (compact ? 24 : 122));
      height = Math.max(10, (size.z + 4) * h / (h - top - bottom), (size.x + 3) * h / clearWidth);
      centre.z += (bottom - top) * height / (2 * h);
    }
    width = height * aspect;
    camera.left = -width / 2;
    camera.right = width / 2;
    camera.top = height / 2;
    camera.bottom = -height / 2;
    camera.position.set(centre.x, 85, centre.z);
    camera.lookAt(centre);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    draw();
  }
  return {
    camera, centre,
    get active() { return active; },
    get destination() { return destination; },
    get span() { return height; },
    setActive(show: boolean) {
      if (active === show) return;
      active = show;
      document.documentElement.toggleAttribute('data-top-view', active);
      world.fog = active ? null : fog;
      if (active) { fitAll = true; update(); }
      else svg.style.display = 'none';
    },
    route(next: [number, number][], name: string) {
      points = next;
      destination = name;
      draw();
    },
    hideRoute() { svg.style.display = 'none'; },
    home() { fitAll = true; update(); },
    focus(mesh: any) {
      fitAll = false;
      centre.set(mesh.position.x, 0, mesh.position.z);
      const aspect = width / height;
      height = Math.max(6, mesh.scale.z * 2.2, mesh.scale.x * 2.2 / aspect);
      update();
    },
    pan(dx: number, dy: number) {
      fitAll = false;
      centre.x = Math.max(-50, Math.min(50, centre.x - dx * width / Math.max(1, canvas.clientWidth)));
      centre.z = Math.max(-50, Math.min(50, centre.z - dy * height / Math.max(1, canvas.clientHeight)));
      update();
    },
    zoom(delta: number) {
      fitAll = false;
      const limit = 170 * Math.max(1, height / width);
      height = Math.max(3, Math.min(limit, height * Math.exp(delta * 0.1)));
      update();
    },
    update, draw,
  };
}
