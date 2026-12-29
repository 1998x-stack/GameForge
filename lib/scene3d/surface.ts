/** Canvas textures are generated locally. Can also run from a downloaded file. */
export function sceneMaterials(THREE: any) {
  function texture(size: number, draw: (ctx: CanvasRenderingContext2D) => void) {
    const source = document.createElement('canvas');
    source.width = source.height = size;
    draw(source.getContext('2d')!);
    const map = new THREE.CanvasTexture(source);
    map.colorSpace = THREE.SRGBColorSpace;
    return map;
  }
  const floor = texture(512, ctx => {
    ctx.fillStyle = '#101932';
    ctx.fillRect(0, 0, 512, 512);
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const x = col * 64, y = row * 64;
        ctx.fillStyle = (col + row) % 2 ? '#16203c' : '#17223e';
        ctx.fillRect(x + 0.9, y + 0.9, 62.2, 62.2);
        ctx.fillStyle = '#263553';
        ctx.fillRect(x - 2, y, 5, 1);
        ctx.fillRect(x, y - 2, 1, 5);
        if (row % 4 === 1 && col % 4 === 1) {
          ctx.fillStyle = '#415778';
          ctx.fillRect(x - 4, y - 1, 8, 2);
          ctx.fillRect(x - 1, y - 4, 2, 8);
        }
      }
    }
  });
  floor.wrapS = floor.wrapT = THREE.RepeatWrapping;
  floor.repeat.set(14, 14);

  function marker(kind: 'lock' | 'finish' | 'danger') {
    const map = texture(96, ctx => {
      ctx.fillStyle = kind === 'danger' ? '#9f193b' : '#352567';
      ctx.strokeStyle = kind === 'danger' ? '#ff9eae' : '#decfff';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(48, 48, 43, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle = '#ffffff';
      if (kind === 'lock') {
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.arc(48, 41, 14, Math.PI, Math.PI * 2);
        ctx.lineTo(62, 48);
        ctx.stroke();
        ctx.fillRect(27, 41, 42, 29);
        ctx.fillStyle = '#352567';
        ctx.fillRect(45, 50, 6, 12);
      } else if (kind === 'finish') {
        ctx.fillRect(25, 23, 5, 51);
        ctx.strokeRect(30, 25, 40, 30);
        for (let i = 0; i < 12; i++) {
          if ((i + Math.floor(i / 4)) % 2 === 0) ctx.fillRect(30 + (i % 4) * 10, 25 + Math.floor(i / 4) * 10, 10, 10);
        }
      } else {
        ctx.fillRect(43, 22, 10, 33);
        ctx.fillRect(43, 63, 10, 10);
      }
    });
    return new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false });
  }
  return { floor, lock: marker('lock'), finish: marker('finish'), danger: marker('danger') };
}
