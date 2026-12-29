import { parseScene3D, type Scene3D } from './model';
import { createLevelRules } from './rules';
import { sceneMaterials } from './surface';
import { createMapView } from './map-view';

/** Fallback for explicit online compilation only. The studio embeds the pinned local runtime. */
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.js';

/** Self-contained function stringified into HTML; avoid closure references. */
function startThreeScene(level: Scene3D, editable: boolean, THREE: any, rulesFor: typeof createLevelRules,
  makeMaterials: typeof sceneMaterials, makeMap: typeof createMapView | null) {
  const canvas = document.getElementById('gameCanvas') as HTMLCanvasElement;
  const hint = document.getElementById('hint') as HTMLElement;
  const status = document.getElementById('status') as HTMLElement;
  const unavailable = document.getElementById('unavailable') as HTMLElement;
  const reason = document.getElementById('reason') as HTMLElement;
  const retry = document.getElementById('retry') as HTMLButtonElement;
  const heading = document.getElementById('heading') as HTMLElement;
  const progress = document.getElementById('progress') as HTMLElement;
  const compass = document.getElementById('compass') as HTMLElement;
  const home = document.getElementById('home') as HTMLButtonElement;
  const focusTarget = document.getElementById('focus') as HTMLButtonElement;
  const controls = document.getElementById('controls') as HTMLElement;
  const restart = document.getElementById('restart') as HTMLButtonElement;
  const zoom = document.getElementById('zoom') as HTMLElement;
  let chinese = /^zh/i.test(navigator.language);
  const t = (en: string, zh: string) => chinese ? zh : en;
  let rules = rulesFor(level);
  let suspended = false;
  let frameId = 0;
  let disposed = false;
  retry.textContent = t('Retry', '重试');
  retry.onclick = () => window.location.reload();
  function reportUnavailable(message: string, temporary: boolean) {
    reason.textContent = message;
    retry.hidden = false;
    unavailable.hidden = false;
    if (window.parent !== window) {
      window.parent.postMessage({ type: temporary ? 'scene3d:suspended' : 'game-error', message }, '*');
    }
  }
  const context = canvas.getContext('webgl2', { antialias: true, alpha: false });
  if (!context) {
    reportUnavailable(t('WebGL 2 is unavailable. Enable hardware acceleration or try another browser.',
      '无法使用 WebGL 2。请启用硬件加速或使用其他浏览器。'), false);
    return;
  }
  const world = new THREE.Scene();
  world.background = new THREE.Color(0x0b1222);
  world.fog = new THREE.Fog(0x0b1222, 25, 55);
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
  const renderer = new THREE.WebGLRenderer({ canvas, context, antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  world.add(new THREE.HemisphereLight(0x9fb9ff, 0x203451, 2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.4);
  sun.position.set(9, 16, 11);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = sun.shadow.camera.bottom = -22;
  sun.shadow.camera.right = sun.shadow.camera.top = 22;
  world.add(sun);
  const art = makeMaterials(THREE);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(112, 112),
    new THREE.MeshStandardMaterial({ map: art.floor, roughness: 0.9 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  world.add(ground);
  const grid = new THREE.GridHelper(100, 100, 0x50698d, 0x304461);
  grid.position.y = 0.018;
  world.add(grid);
  const actors = new THREE.Group();
  world.add(actors);
  const map = makeMap?.(THREE, world, actors, canvas);
  const view = () => map?.active ? map.camera : camera;
  const markers = new THREE.Group();
  world.add(markers);
  let goalMarker: any;
  const goalRing = new THREE.Mesh(new THREE.TorusGeometry(1, 0.045, 10, 64),
    new THREE.MeshBasicMaterial({ color: 0xf0dfff }));
  goalRing.rotation.x = Math.PI / 2;
  world.add(goalRing);
  const radius = rules.radius;
  const player = new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 20),
    new THREE.MeshStandardMaterial({ color: 0xecffff, emissive: 0x2e739d, roughness: 0.24 }));
  const stripe = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.034, 8, 32),
    new THREE.MeshStandardMaterial({ color: 0x135098, roughness: 0.3 }));
  player.add(stripe);
  player.castShadow = true;
  world.add(player);
  const halo = new THREE.Mesh(new THREE.RingGeometry(radius * 1.24, radius * 1.38, 40),
    new THREE.MeshBasicMaterial({ color: 0x94edff, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
  halo.rotation.x = -Math.PI / 2;
  world.add(halo);
  const outline = new THREE.BoxHelper(player, 0xffdf81);
  outline.visible = false;
  world.add(outline);
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const intersection = new THREE.Vector3();
  const projected = new THREE.Vector3();
  let sceneData = level;
  let editMode = editable;
  let selected: string | null = null;
  let azimuth = 0.75;
  let elevation = 0.95;
  let distance = 18;
  const target = new THREE.Vector3();
  let snap = 0.5;
  let pointerId: number | null = null;
  let action: 'drag' | 'orbit' | null = null;
  let previous = { x: 0, y: 0 };
  let draggedId: string | null = null;
  let won = false;
  let blocked = false;
  let resets = 0;
  let respawnNotice = 0;
  let elapsed = 0;
  const collected = new Set<string>();
  const meshes = new Map<string, any>();
  const shapes = {
    box: new THREE.BoxGeometry(1, 1, 1),
    sphere: new THREE.SphereGeometry(0.5, 32, 20),
    cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 40),
  };
  const grab = new THREE.Vector2();
  const touches = new Map<number, string>();
  const pulses = new Map<string, number>();
  const pressed = new Set<string>();
  function held(key: string) {
    if (pressed.has(key) || (pulses.get(key) ?? 0) > performance.now()) return true;
    for (const value of touches.values()) if (key === value) return true;
    return false;
  }

  function releaseInput() {
    pressed.clear();
    touches.clear();
    pulses.clear();
    for (const element of controls.querySelectorAll('button')) element.removeAttribute('data-held');
  }

  function setCamera() {
    if (map?.active) { map.update(); return; }
    // In play mode the ground axes line up with the controls. Follow the
    // player beyond the central arena so distant custom goals stay reachable.
    if (!editMode) {
      const range = Math.max(14, Math.min(38, 16.5 / Math.max(camera.aspect, 0.1)));
      const x = player.position.x - Math.max(-5, Math.min(5, player.position.x));
      const z = player.position.z - Math.max(-3, Math.min(3, player.position.z));
      camera.position.set(x, range * 0.84, z + range * 0.55);
      camera.lookAt(x, 0, z);
      return;
    }
    const orbit = Math.cos(elevation) * distance;
    camera.position.set(Math.sin(azimuth) * orbit, Math.sin(elevation) * distance,
      Math.cos(azimuth) * orbit).add(target);
    camera.lookAt(target);
    camera.updateMatrixWorld();
  }
  function focusObject() {
    const mesh = selected && meshes.get(selected);
    if (!mesh) return;
    if (map?.active) { map.focus(mesh); return; }
    target.copy(mesh.position);
    distance = Math.max(5, Math.min(44, Math.max(...mesh.scale.toArray()) * 3.25));
    setCamera();
  }
  function highlight() {
    const mesh = selected && meshes.get(selected);
    outline.visible = !!mesh && editMode;
    if (outline.visible) outline.setFromObject(mesh);
    focusTarget.disabled = !mesh;
    schedule();
  }
  function pointToObjective() {
    // In play mode X points right and Z points down. Use the ground direction
    // even for a distant target that projects behind the follow camera.
    let next = rules.goal;
    let nearest = Infinity;
    const pos = player.position;
    for (const item of rules.pickups) {
      if (collected.has(item.id)) continue;
      const delta = Math.hypot(item.position[0] - pos.x, item.position[2] - pos.z);
      if (delta < nearest) { nearest = delta; next = item; }
    }
    compass.hidden = true;
    if (editMode || won || !next) return;
    camera.updateMatrixWorld();
    projected.set(next.position[0], 0.5, next.position[2]).project(camera);
    if (projected.z < 1 && Math.abs(projected.x) < 0.94 && Math.abs(projected.y) < 0.88) return;
    const x = next.position[0] - pos.x, z = next.position[2] - pos.z;
    const inset = Math.min(80, innerHeight * 0.27);
    const factor = Math.min((innerWidth / 2 - 25) / Math.max(0.01, Math.abs(x)),
      (innerHeight / 2 - inset) / Math.max(0.01, Math.abs(z)));
    compass.style.left = innerWidth / 2 + x * factor + 'px';
    compass.style.top = innerHeight / 2 + z * factor + 'px';
    compass.style.color = next.role === 'goal' ? '#cfb7ff' : '#ffdc75';
    compass.style.transform = 'translate(-50%,-50%) rotate(' + Math.atan2(z, x) + 'rad)';
    compass.hidden = false;
  }

  function updateHud() {
    const { goal, pickups } = rules;
    const remaining = pickups.length - collected.size;
    document.documentElement.lang = chinese ? 'zh-CN' : 'en';
    document.title = sceneData.title;
    heading.textContent = sceneData.title;
    heading.hidden = editMode;
    controls.hidden = editMode;
    restart.hidden = editMode;
    zoom.hidden = !editMode;
    retry.textContent = t('Retry', '重试');
    restart.setAttribute('aria-label', t('Restart level', '重新开始关卡'));
    const labels: Record<string, string> = { arrowup: t('Up', '向上'), arrowdown: t('Down', '向下'),
      arrowleft: t('Left', '向左'), arrowright: t('Right', '向右') };
    controls.querySelectorAll('button').forEach(button => button.setAttribute('aria-label', labels[button.dataset.key!]));
    zoom.querySelectorAll<HTMLButtonElement>('button[data-step]').forEach(button => button.setAttribute('aria-label',
      Number(button.dataset.step) > 0 ? t('Zoom out', '缩小') : t('Zoom in', '放大')));
    for (const [button, label] of [[home, t('Reset camera', '重置视角')], [focusTarget, t('Focus selection', '聚焦选中对象')]] as const) {
      button.title = label;
      button.setAttribute('aria-label', label);
    }
    status.textContent = map?.active ? t('TOP VIEW', '俯视图') : editMode ? t('EDIT MODE', '编辑模式') :
      won ? t('Level complete!', '关卡完成！') :
      respawnNotice ? t('Hazard! Back at the start', '触碰陷阱，已返回起点') :
      remaining ? t('Collect all crystals', '收集全部晶体') :
      !goal ? t('Free play · No goal', '自由探索 · 暂无终点') :
      goal.color === '#a78bfa' ? t('Reach the purple goal', '抵达紫色终点') : t('Reach the glowing ring', '抵达发光圆环');
    status.dataset.mode = won ? 'won' : respawnNotice ? 'hazard' : remaining && !editMode ? 'pickup' : 'normal';
    hint.textContent = map?.active
      ? (map.destination ? t('Spawn → ', '起点 → ') + map.destination + ' · ' : '') +
        t('Drag ground to pan', '拖动地面平移')
      : editMode
      ? t('Drag objects to move · Drag the ground to orbit', '拖动物体移动 · 拖动地面旋转视角')
      : won ? t('Restart to play again', '重新开始即可再玩一局')
      : t('WASD or arrow keys to move · R to restart', '方向键或 WASD 移动 · R 重新开始');
    progress.hidden = editMode || (!pickups.length && !won);
    progress.textContent = [
      pickups.length ? '◆ ' + collected.size + ' / ' + pickups.length : '',
      resets ? '↻ ' + resets : '',
      won ? elapsed.toFixed(1) + t(' s', ' 秒') : '',
    ].filter(Boolean).join('   ·   ');
    goalRing.material.color.setHex(remaining && !editMode ? 0x706e98 : 0xf5dfff);
    if (goalMarker) goalMarker.material = remaining ? art.lock : art.finish;
  }
  function reset(hazard = false) {
    releaseInput();
    const { spawn, goal } = rules;
    if (hazard) resets++;
    else {
      resets = 0;
      elapsed = 0;
      collected.clear();
    }
    respawnNotice = hazard ? 1 : 0;
    for (const item of rules.pickups) meshes.get(item.id).visible = !collected.has(item.id);
    player.position.set(spawn?.position[0] ?? 0, radius, spawn?.position[2] ?? 0);
    player.rotation.set(0, 0, 0);
    markers.visible = !editMode;
    player.visible = halo.visible = !editMode;
    goalRing.visible = !!goal;
    if (goal) {
      goalRing.position.set(goal.position[0], 0.06, goal.position[2]);
      goalRing.scale.setScalar(rules.zone(goal));
    }
    grid.visible = editMode;
    won = false;
    blocked = false;
    updateHud();
    setCamera();
    schedule();
  }
  function rebuild() {
    rules = rulesFor(sceneData);
    markers.clear();
    goalMarker = undefined;
    const ids = new Set(sceneData.objects.map(o => o.id));
    for (const [id, mesh] of meshes) {
      if (ids.has(id)) continue;
      actors.remove(mesh);
      mesh.material.dispose();
      meshes.delete(id);
    }
    // Share primitive buffers and retain materials across transform edits.
    for (const obj of sceneData.objects) {
      let mesh = meshes.get(obj.id);
      if (!mesh) {
        mesh = new THREE.Mesh(shapes[obj.shape], new THREE.MeshStandardMaterial({ roughness: 0.52 }));
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.userData.objectId = obj.id;
        actors.add(mesh);
        meshes.set(obj.id, mesh);
      }
      mesh.geometry = shapes[obj.shape];
      mesh.material.color.set(obj.color);
      mesh.material.metalness = obj.role === 'goal' || obj.role === 'pickup' ? 0.25 : 0.05;
      mesh.material.emissive.set(obj.role === 'hazard' ? '#ed172f' : obj.color);
      mesh.material.emissiveIntensity = obj.role === 'hazard' ? 0.56 : obj.role === 'pickup' ? 0.46 :
        obj.role === 'goal' || obj.role === 'spawn' ? 0.23 : 0;
      mesh.position.set(...obj.position);
      mesh.rotation.set(...obj.rotation.map(n => n * Math.PI / 180));
      mesh.scale.set(...obj.scale);
      mesh.visible = true;
      mesh.updateMatrixWorld();
      if (!editMode && (obj.role === 'goal' || obj.role === 'hazard')) {
        const marker = new THREE.Sprite(obj.role === 'hazard' ? art.danger : art.finish);
        const top = new THREE.Box3().setFromObject(mesh).max.y;
        marker.position.set(mesh.position.x, Math.max(0.02, top) + 0.5, mesh.position.z);
        marker.scale.setScalar(0.84);
        if (obj.role === 'goal') goalMarker = marker;
        markers.add(marker);
      }
    }
    highlight();
    reset();
  }
  function resize() {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    // Cap the drawing buffer even on high-DPI external displays.
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75, Math.sqrt(3_000_000 / (width * height))));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    setCamera();
    schedule();
  }
  function floorRay(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    pointer.x = (event.clientX - rect.left) / rect.width * 2 - 1;
    pointer.y = -(event.clientY - rect.top) / rect.height * 2 + 1;
    raycaster.setFromCamera(pointer, view());
    return raycaster.ray.intersectPlane(floorPlane, intersection) !== null;
  }
  canvas.addEventListener('contextmenu', event => event.preventDefault());
  canvas.addEventListener('pointerdown', event => {
    if (!editMode || suspended || pointerId !== null || !event.isPrimary) return;
    pointerId = event.pointerId;
    previous = { x: event.clientX, y: event.clientY };
    if (event.button === 0) {
      if (!floorRay(event)) { pointerId = null; return; }
      const hit = raycaster.intersectObjects(actors.children, false)[0];
      selected = hit?.object.userData.objectId ?? null;
      window.parent.postMessage({ type: 'scene3d:selection', id: selected }, '*');
      highlight();
      if (selected) {
        grab.set(hit.object.position.x - intersection.x, hit.object.position.z - intersection.z);
        action = 'drag';
        draggedId = selected;
      } else action = 'orbit';
    } else action = 'orbit';
    if (canvas.isConnected && canvas.hasPointerCapture(event.pointerId) === false) {
      try { canvas.setPointerCapture(event.pointerId); } catch { cancelDrag(); }
    }
  });
  canvas.addEventListener('pointermove', event => {
    if (!action || !editMode || pointerId !== event.pointerId) return;
    if (action === 'drag' && draggedId && floorRay(event)) {
      const mesh = actors.children.find((obj: any) => obj.userData.objectId === draggedId);
      if (mesh) {
        const align = (n: number) => Math.max(-50, Math.min(50, snap ? Math.round(n / snap) * snap : n));
        mesh.position.x = align(intersection.x + grab.x);
        mesh.position.z = align(intersection.z + grab.y);
        map?.hideRoute();
        outline.setFromObject(mesh);
      }
    } else if (action === 'orbit' && map?.active) {
      map.pan(event.clientX - previous.x, event.clientY - previous.y);
    } else if (action === 'orbit') {
      azimuth -= (event.clientX - previous.x) * 0.008;
      elevation = Math.max(0.18, Math.min(1.48, elevation + (event.clientY - previous.y) * 0.008));
      setCamera();
    }
    previous = { x: event.clientX, y: event.clientY };
    schedule();
  });
  function cancelDrag(event?: PointerEvent) {
    if (event && event.pointerId !== pointerId) return;
    const item = draggedId && sceneData.objects.find(obj => obj.id === draggedId);
    if (item) meshes.get(item.id)?.position.set(...item.position);
    if (map?.active) map.draw();
    pointerId = null;
    action = null;
    draggedId = null;
    highlight();
  }
  canvas.addEventListener('pointerup', event => {
    if (pointerId !== event.pointerId) return;
    if (action === 'drag' && draggedId) {
      const mesh = meshes.get(draggedId);
      const original = sceneData.objects.find(o => o.id === draggedId);
      if (map?.active && mesh && original && original.position[0] === mesh.position.x &&
          original.position[2] === mesh.position.z) map.draw();
      if (mesh && original && (original.position[0] !== mesh.position.x || original.position[2] !== mesh.position.z)) window.parent.postMessage({
        type: 'scene3d:moved', id: draggedId, x: mesh.position.x, z: mesh.position.z,
      }, '*');
    }
    pointerId = null;
    action = null;
    draggedId = null;
  });
  canvas.addEventListener('pointercancel', cancelDrag);
  canvas.addEventListener('lostpointercapture', cancelDrag);
  home.addEventListener('click', () => {
    if (map?.active) { map.home(); schedule(); return; }
    target.set(0, 0, 0);
    azimuth = 0.75;
    elevation = 0.95;
    distance = Math.min(40, Math.max(18, 19 / camera.aspect));
    setCamera();
    schedule();
  });
  focusTarget.addEventListener('click', () => { focusObject(); schedule(); });
  canvas.addEventListener('wheel', event => {
    if (!editMode) return;
    event.preventDefault();
    if (map?.active) { map.zoom(event.deltaY * 0.025); schedule(); return; }
    distance = Math.max(6, Math.min(44, distance + event.deltaY * 0.025));
    setCamera();
    schedule();
  }, { passive: false });
  zoom.querySelectorAll<HTMLButtonElement>('button[data-step]').forEach(button => {
    button.addEventListener('click', () => {
      if (map?.active) { map.zoom(Number(button.dataset.step)); schedule(); return; }
      distance = Math.max(6, Math.min(44, distance + Number(button.dataset.step)));
      setCamera();
      schedule();
    });
  });
  restart.addEventListener('click', () => { reset(); canvas.focus(); });
  controls.querySelectorAll('button').forEach(button => {
    const key = button.dataset.key!;
    button.addEventListener('pointerdown', event => {
      if (editMode || suspended || won || event.button !== 0) return;
      event.preventDefault();
      try { button.setPointerCapture(event.pointerId); } catch { return; }
      touches.set(event.pointerId, key);
      // A tap may begin and end between two render frames.
      pulses.set(key, performance.now() + 120);
      button.dataset.held = 'true';
    });
    const release = (event: PointerEvent) => {
      touches.delete(event.pointerId);
      if (![...touches.values()].includes(key)) button.removeAttribute('data-held');
      if (event.type === 'pointercancel') pulses.delete(key);
    };
    button.addEventListener('pointerup', release);
    button.addEventListener('pointercancel', release);
    button.addEventListener('lostpointercapture', release);
    button.addEventListener('contextmenu', event => event.preventDefault());
    button.addEventListener('click', event => {
      if (event.detail || editMode || suspended || won) return;
      pulses.set(key, performance.now() + 120);
    });
  });
  window.addEventListener('keydown', event => {
    if (editMode && editable && (event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'z' || key === 'y') {
        event.preventDefault();
        cancelDrag();
        window.parent.postMessage({ type: key === 'y' || event.shiftKey ? 'scene3d:redo' : 'scene3d:undo' }, '*');
      }
      return;
    }
    if (editMode || suspended || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.isTrusted && event.key === 'Escape' && !event.repeat && window.parent !== window) {
      window.parent.postMessage({ type: 'game-escape' }, '*');
      return;
    }
    if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)) event.preventDefault();
    pressed.add(event.key.toLowerCase());
    if (!event.repeat && event.key.toLowerCase() === 'r') reset();
  });
  window.addEventListener('keyup', event => pressed.delete(event.key.toLowerCase()));
  window.addEventListener('blur', () => { releaseInput(); cancelDrag(); });
  document.addEventListener('visibilitychange', () => {
    releaseInput();
    cancelDrag();
    if (!document.hidden) { last = performance.now(); schedule(); }
  });
  window.addEventListener('message', event => {
    if (window.parent === window || event.source !== window.parent || !event.data) return;
    const incoming = event.data;
    if (incoming.type === 'game-preferences') {
      chinese = String(incoming.language).startsWith('zh');
      updateHud();
      return;
    }
    if (!editable) return;
    if (incoming.type === 'scene3d:map' && map && editMode) {
      if (map.active !== (incoming.show === true)) cancelDrag();
      map.setActive(incoming.show === true);
      const points = incoming.points;
      if (Array.isArray(points) && points.length <= 8192 && points.every(point =>
        Array.isArray(point) && point.length === 2 && point.every(n => Number.isFinite(n) && Math.abs(n) <= 50))) {
        map.route(points, typeof incoming.destination === 'string' ? incoming.destination.slice(0, 64) : '');
      } else map.route([], '');
      if (draggedId) map.hideRoute();
      updateHud();
      setCamera();
      schedule();
    } else if (incoming.type === 'scene3d:select') {
      selected = typeof incoming.id === 'string' ? incoming.id : null;
      highlight();
    } else if (incoming.type === 'scene3d:focus' && typeof incoming.id === 'string') {
      selected = incoming.id;
      focusObject();
      highlight();
    } else if (incoming.type === 'scene3d:snap') {
      if ([0, 0.25, 0.5, 1].includes(incoming.step)) snap = incoming.step;
    } else if (incoming.type === 'scene3d:update') {
      const next = incoming.scene;
      if (!next || !Array.isArray(next.objects) || next.objects.length > 80) return;
      if (incoming.language) chinese = incoming.language === 'zh';
      const editing = incoming.editMode === true;
      if (editing === editMode && JSON.stringify(sceneData) === JSON.stringify(next)) {
        updateHud();
        return;
      }
      cancelDrag();
      if (!editing) map?.setActive(false);
      map?.route([], '');
      sceneData = next;
      editMode = editing;
      rebuild();
    }
  });

  Object.defineProperty(window, '__GAME_TEST__', { value: { getState: () => ({
    phase: suspended ? 'suspended' : editMode ? 'editing' : won ? 'won' : 'playing',
    x: player.position.x, z: player.position.z, blocked, selected, objects: sceneData.objects.length,
    pickups: rules.pickups.length, collected: collected.size, resets, goalLocked: collected.size < rules.pickups.length,
    target: (map?.active ? map.centre : target).toArray(), mapSpan: map?.active ? map.span : null,
    geometries: renderer.info.memory.geometries,
  }) } });

  function step(dt: number, dx: number, dz: number) {
    const { goal, pickups, limit, hit, reaches } = rules;
    const p = player.position;
    elapsed += dt;
    if (respawnNotice > 0) {
      respawnNotice = Math.max(0, respawnNotice - dt);
      if (!respawnNotice) updateHud();
    }
    if (dx || dz) {
      const startX = p.x, startZ = p.z;
      const stride = 5 * dt / Math.hypot(dx, dz);
      const nx = Math.max(-limit, Math.min(limit, p.x + dx * stride));
      const nz = Math.max(-limit, Math.min(limit, p.z + dz * stride));
      if (dx && (nx === p.x || hit(nx, p.z, 'obstacle'))) blocked = true;
      else p.x = nx;
      if (dz && (nz === p.z || hit(p.x, nz, 'obstacle'))) blocked = true;
      else p.z = nz;
      if (hit(p.x, p.z, 'hazard')) {
        reset(true);
        return false;
      }
      player.rotation.x += (p.z - startZ) / radius;
      player.rotation.z -= (p.x - startX) / radius;
    }
    for (const item of pickups) {
      if (collected.has(item.id) || !reaches(item, p.x, p.z)) continue;
      collected.add(item.id);
      meshes.get(item.id).visible = false;
      updateHud();
    }
    if (goal && collected.size === pickups.length && reaches(goal, p.x, p.z)) {
      won = true;
      releaseInput();
      updateHud();
      return false;
    }
    return true;
  }
  let last = performance.now();
  let accumulated = 0;
  let announce = true;
  function schedule() {
    if (!frameId && !disposed && !suspended && !document.hidden) frameId = requestAnimationFrame(tick);
  }
  function tick(now: number) {
    frameId = 0;
    if (disposed || suspended || document.hidden) return;
    if (!editMode && !won) {
      const dx = Number(held('d') || held('arrowright')) - Number(held('a') || held('arrowleft'));
      const dz = Number(held('s') || held('arrowdown')) - Number(held('w') || held('arrowup'));
      blocked = false;
      // Keep motion independent of the display refresh rate. Bound catch-up
      // after a stall so stale input cannot jump through a thin obstacle.
      accumulated += Math.min(0.1, Math.max(0, (now - last) / 1000));
      while (accumulated >= 1 / 120) {
        accumulated -= 1 / 120;
        if (!step(1 / 120, dx, dz)) { accumulated = 0; break; }
      }
      if (dx || dz) setCamera();
      goalRing.position.y = 0.12 + Math.sin(now / 310) * 0.06;
      for (const item of rules.pickups) {
        const mesh = meshes.get(item.id);
        mesh.rotation.y = item.rotation[1] * Math.PI / 180 + now * 0.002;
        mesh.position.y = item.position[1] + Math.sin(now / 290) * 0.09;
      }
      halo.position.set(player.position.x, 0.018, player.position.z);
    }
    last = now;
    pointToObjective();
    renderer.render(world, view());
    if (announce) {
      announce = false;
      unavailable.hidden = true;
      window.parent.postMessage({ type: 'scene3d:ready' }, '*');
    }
    // An idle editor has no animation. Only draw when a value or view changes.
    if (!editMode && !won) schedule();
  }
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    if (disposed) return;
    suspended = true;
    cancelAnimationFrame(frameId);
    frameId = 0;
    releaseInput();
    cancelDrag();
    reportUnavailable(t('Graphics paused. Waiting for WebGL 2 to recover…', '画面已暂停，正在等待 WebGL 2 恢复…'), true);
  });
  // Three.js restores its own GL state first. Re-render from the live CPU
  // scene, preserving position, progress, selection and the camera.
  canvas.addEventListener('webglcontextrestored', () => {
    if (disposed) return;
    suspended = false;
    announce = true;
    accumulated = 0;
    last = performance.now();
    resize();
  });
  window.addEventListener('pagehide', event => {
    releaseInput();
    cancelAnimationFrame(frameId);
    frameId = 0;
    if (event.persisted) return;
    disposed = true;
    const resources = new Set<any>(Object.values(shapes));
    resources.add(art.floor);
    for (const marker of [art.lock, art.finish, art.danger]) {
      resources.add(marker);
      resources.add(marker.map);
    }
    world.traverse((mesh: any) => {
      if (mesh.geometry) resources.add(mesh.geometry);
      if (mesh.material) resources.add(mesh.material);
    });
    resources.forEach(resource => resource.dispose());
    sun.shadow.dispose();
    renderer.dispose();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) { last = performance.now(); resize(); }
  });
  resize();
  if (editMode) distance = Math.min(40, Math.max(18, 19 / camera.aspect));
  rebuild();
  window.addEventListener('resize', resize);
}

/** Exported HTML uses the same module and gameplay as the design iframe. */
export function compileScene3D(raw: unknown, editable = false, modules?: { module: string; core: string }): string {
  const scene = parseScene3D(raw);
  const data = 'data:text/javascript;base64,';
  const runtimeUrl = modules ? data + modules.module : THREE_URL;
  const serialized = JSON.stringify(scene)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Three.js Game Level</title>',
    '<style>',
    '*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#0b1222;color:#e2e8f0;font:13px system-ui,sans-serif}',
    'canvas{display:block;width:100vw;height:100vh;touch-action:none}',
    '#hud{position:fixed;inset:12px auto auto 12px;max-width:calc(100vw - 78px);pointer-events:none;z-index:2}',
    '#status{display:inline-block;padding:8px 12px;border:1px solid #3b506d;background:#101c31dd;color:#7dd3fc;border-radius:8px;font-weight:700}',
    '#hint{margin-top:8px;padding:7px 10px;border-radius:7px;background:#101c31bb;color:#cbd5e1;line-height:1.5}',
    'button{color:#f4edff;background:#191c34d9;border:1px solid #666381;border-radius:12px;cursor:pointer;font:600 21px system-ui;touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}',
    'button:active,button[data-held]{background:#ff7891;color:#240c13;border-color:transparent;transform:scale(.96)}',
    'button:focus-visible{outline:2px solid #facc6e;outline-offset:2px}',
    '#restart,#zoom{position:fixed;right:12px;top:12px}#restart,#zoom button{width:40px;height:40px}',
    '#zoom:not([hidden]){display:grid;gap:6px}',
    '#controls{display:none;position:fixed;inset:auto 12px max(12px,env(safe-area-inset-bottom)) 12px;pointer-events:none}',
    '#controls div{display:flex;gap:8px;align-items:end}#controls button{pointer-events:auto;width:clamp(38px,min(14vw,17vh),56px);aspect-ratio:1}',
    '@media(pointer:coarse),(max-width:760px),(max-height:480px){#controls:not([hidden]){display:flex;align-items:end;justify-content:space-between}#hint{display:none}}',
    '@media(max-height:280px){#status{padding:5px 8px;font-size:11px}#hud{inset:7px auto auto 8px}#restart,#zoom{top:7px;right:8px}}',
    '#unavailable{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:32px;text-align:center;background:#0b1222;z-index:3}',
    '#heading{font-size:12px;font-weight:700;letter-spacing:.06em;color:#c4cced;margin:0 0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#progress{font-variant-numeric:tabular-nums;color:#ffe08d;font-weight:700;padding:6px 10px;background:#18192ed9;border-radius:7px;margin-left:5px;white-space:nowrap}',
    '#status[data-mode=won]{color:#74ffc1}#status[data-mode=pickup]{color:#ffdf8d}#status[data-mode=hazard]{color:#ff98ab}',
    '#compass{pointer-events:none;position:fixed;background:#11182bd9;font:24px/32px system-ui;text-align:center;width:32px;border-radius:50%}',
    '#unavailable{flex-direction:column;gap:14px}#unavailable[hidden]{display:none}#retry{padding:8px 18px;font-size:14px}',
    '#zoom button:disabled{opacity:.45;cursor:default}@media(max-height:280px){#zoom:not([hidden]){grid-template-columns:repeat(2,1fr)}#heading{display:none}}',
    editable ? '@media(max-height:320px),(max-width:460px){[data-top-view] #zoom:not([hidden]){display:flex;gap:4px;top:7px;right:8px}[data-top-view] #zoom button{width:34px;height:34px}[data-top-view] #hud{max-width:calc(100vw - 174px)}}' : '',
    '</style></head><body>',
    '<canvas id="gameCanvas" tabindex="0" aria-label="Three.js 3D game"></canvas>',
    '<span id="compass" hidden aria-hidden="true">➤</span>',
    '<div id="hud"><div id="heading" hidden></div><div id="status" role="status">LOADING 3D SCENE</div><span id="progress" hidden></span><div id="hint">Loading Three.js…</div></div>',
    '<button id="restart" hidden>↻</button>',
    '<div id="zoom" hidden><button data-step="-2">+</button><button data-step="2">−</button><button id="focus">◎</button><button id="home">⌂</button></div>',
    '<nav id="controls" aria-label="Movement" hidden>',
    '<div><button data-key="arrowleft">←</button><button data-key="arrowright">→</button></div>',
    '<div><button data-key="arrowup">↑</button><button data-key="arrowdown">↓</button></div></nav>',
    '<div id="unavailable"><span id="reason" role="status">Starting Three.js…</span><button id="retry" hidden>Retry</button></div>',
    '<script>window.reportGameFailure=function(){var zh=/^zh/i.test(navigator.language),el=document.getElementById("reason"),btn=document.getElementById("retry");',
    'document.getElementById("unavailable").hidden=false;btn.hidden=false;btn.textContent=zh?"重试":"Retry";btn.onclick=function(){location.reload()};',
    'el.textContent=zh?"无法启动 3D 场景，请检查 WebGL 2 和浏览器支持。":"Unable to start the scene. Check WebGL 2 and browser support.";',
    'if(window.parent!==window)window.parent.postMessage({type:"game-error",message:el.textContent},"*")};',
    'window.addEventListener("error",window.reportGameFailure,{once:true});window.addEventListener("unhandledrejection",window.reportGameFailure,{once:true});</script>',
    modules ? '<script type="importmap">{"imports":{"gameforge/three-core":"' + data + modules.core + '"}}</script>' : '',
    '<script type="module">',
    'import * as THREE from "' + runtimeUrl + '";',
    'try { (' + startThreeScene.toString() + ')(' + serialized + ', ' + (editable ? 'true' : 'false') +
      ', THREE, (' + createLevelRules.toString() + '), (' + sceneMaterials.toString() +
      '), ' + (editable ? '(' + createMapView.toString() + ')' : 'null') +
      '); } catch (error) { window.reportGameFailure(error); }',
    '</script></body></html>',
  ].join('\n');
}
