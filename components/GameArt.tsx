import { CONFIG } from '@/lib/config';
import type { Translate } from './Language';

export type Genre = typeof CONFIG.forge.templates[number];

export function gameInfo(genre: Genre, t: Translate) {
  const touch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse), (hover: none)').matches;
  return {
    snake: { title: t('Snake', '贪吃蛇'), kind: t('Reflex', '反应'), color: '#80f8bf',
      hint: touch ? t('Tap Start · Use the arrows to steer', '轻触开始，用方向键转向') :
        t('Space to start · Arrows to steer · P to pause', '空格开始 · 方向键转向 · P 暂停'),
      goal: t('Collect fruit and keep clear of your tail.', '吃掉果子，别碰到自己的尾巴。') },
    breakout: { title: t('Brick Breaker', '打砖块'), kind: t('Arcade', '街机'), color: '#ffab86',
      hint: touch ? t('Tap Serve · Hold the arrows to move', '轻触发球，按住左右箭头移动') :
        t('Space to serve · ← → or mouse to move · P to pause', '空格发球 · 左右键或鼠标移动 · P 暂停'),
      goal: t('Bounce the ball to clear the bricks.', '接住弹球，击碎所有砖块。') },
    '2048': { title: t('2048', '数字合并'), kind: t('Puzzle', '益智'), color: '#ffda87',
      hint: touch ? t('Swipe or tap arrows · Undo your last move', '滑动或轻触箭头，可撤销上一步') :
        t('Arrow keys to slide · Z to undo · R to reset', '方向键滑动 · Z 撤销 · R 重置'),
      goal: t('Slide matching numbers together to reach 2048.', '合并相同的数字，挑战 2048。') },
    tetris: { title: t('Falling Blocks', '落块消除'), kind: t('Strategy', '策略'), color: '#b7a9ff',
      hint: touch ? t('Tap arrows to move · Rotate or drop', '轻触箭头移动，可旋转或直接落下') :
        t('← → to move · ↑ to rotate · Space to drop · P to pause', '左右键移动 · 上键旋转 · 空格落下 · P 暂停'),
      goal: t('Rotate pieces to fill and clear rows.', '旋转方块，填满整行即可消除。') },
  }[genre];
}

const palettes = {
  snake: ['#0f393a', '#185451', '#83e6ad'],
  breakout: ['#492040', '#702c51', '#fdab84'],
  '2048': ['#663329', '#8b4932', '#ffd486'],
  tetris: ['#262055', '#393375', '#afa0ff'],
};

// A tiny pixel illustration for each starter. Never run project code to draw a card.
export function GameArt({ genre }: { genre: Genre }) {
  const [dark, light, star] = palettes[genre];
  return <svg aria-hidden="true" viewBox="0 0 144 76" shapeRendering="crispEdges" style={{ width: '100%', display: 'block' }}>
    <rect width="144" height="76" fill={dark} />
    <path d="M0 57h10V47h12V37h12V27h12V17h12V7h12V0H0zM144 19h-10v10h-12v10h-12v10H98v10H86v10H74v7h70z" fill={light} opacity=".7"/>
    {Array.from({ length: 70 }, (_, i) => <rect key={i} x={(i * 73 + i * i * 3) % 144}
      y={((i * 97 + i * i * 11) % 137) % 76} width="1" height="1" opacity=".36" fill={star} />)}
    {[[13, 20], [118, 57], [124, 12], [37, 65]].map(([x, y]) =>
      <path key={x} transform={'translate(' + x + ' ' + y + ')'} fill={star} d="M0 -3h1v3h3v1H1v3H0V1h-3V0h3z" />)}
    {genre === 'snake' && <>
      {[[23, 48],[33, 48],[43, 48],[43, 38],[43, 28],[43, 18],[53, 18],[63, 18],[73, 18],[73, 28],[73, 38],[83, 38]].map(([x, y], i) =>
        <g key={i} transform={'translate(' + x + ' ' + y + ')'}>
          <rect width="9" height="12" fill="#0a292b" />
          <rect width="9" height="9" fill={['#2d9c7b','#4ac98f','#73e5a3','#a8fabe'][Math.floor(i / 3)]} />
          <path d="M1 4V1h4v1H2v2z" fill="#eaffd8" opacity=".7"/>
        </g>)}
      <path fill="#a1ffc3" d="M88 36h11v2h2v9h-2v2H88z" />
      <path fill="#113934" d="M95 38h2v3h-2zM95 44h2v3h-2z"/>
      <path fill="#ff7280" d="M101 42h5v1h-5zM110 39h2v-2h7v2h2v7h-2v2h-7v-2h-2z"/>
      <path fill="#efffc2" d="M113 39h3v2h-3zM115 36v-3h2v-2h4v3h-2v2z"/>
    </>}
    {genre === 'breakout' && <>
      {Array.from({length: 21}, (_, i) => {
        const x = 24 + i % 7 * 14, y = 12 + Math.floor(i / 7) * 7;
        if ([10,15,16,17,18].includes(i)) return null;
        return <g key={i}>
          <rect x={x} y={y} width="13" height="6" fill={['#ff667f','#ff9668','#ffcf8c'][Math.floor(i / 7)]} />
          <rect x={x} y={y} width="13" height="1" fill="#fff5db" opacity=".64" />
        </g>;
      })}
      <path fill="#ff936a" d="M52 31h3v3h-3zM72 24h2v2h-2zM81 29h3v2h-3zM82 38h3v3h-3zM62 30h2v2h-2z"/>
      <path fill="#e88799" d="M87 53h4v4h-4zM82 48h5v5h-5zM77 43h5v5h-5z"/>
      <path fill="#fff8d4" d="M69 36h5v2h2v5h-2v2h-5v-2h-2v-5h2z"/>
      <path fill="#99e9ef" d="M70 58h36v2h2v4H68v-4h2z" />
      <path fill="#fff" d="M72 58h32v2H72z" />
    </>}
    {genre === '2048' && <>
      {[['#ff9360', '2'],['#ffbf70','4'],['#ffdd89','8']].map(([fill, value], i) =>
        <g key={value} transform={'translate(' + (28 + i*30) + ' ' + (34 - i*9) + ')'}>
          <rect y="3" width="27" height="27" rx="3" fill="#41243b" />
          <rect width="27" height="27" rx="3" fill={fill} />
          <rect x="3" y="1" width="21" height="1" fill="#fffbe4" opacity=".65"/>
          <path transform="translate(9 6) scale(3)" fill="#69322e" fillRule="evenodd"
            d={['M0 0H3V3H1V4H3V5H0V2H2V1H0Z', 'M0 0H1V2H2V0H3V5H2V3H0Z',
              'M0 0H3V5H0ZM1 1H2V2H1ZM1 3H2V4H1Z'][i]} />
        </g>)}
    </>}
    {genre === 'tetris' && <>
      {['     p    ','    ppp   ','          ','          ','         c','  yydd  oc','  yy dd oc','ttttvvvooc'].map((row, y) =>
        Array.from(row, (piece, x) => {
          if (piece === ' ') return null;
          const color: Record<string, string> = { p:'#c59bff', y:'#ffdf82', d:'#ff7f90', v:'#779ffc', o:'#ff955f', t:'#6cf4da', c:'#68dcff' };
          return <g key={x} transform={'translate(' + (x*8+32) + ' ' + (y*8+6) + ')'}>
            <rect width="7" height="7" fill={color[piece]} />
            <path d="M0 0h7v1H1v5H0z" fill="#fff" opacity=".55"/>
            <path d="M6 1h1v6H0V6h6z" fill="#151032" opacity=".38"/>
          </g>;
        }))}
      <path d="M74 25h4v4h2l-4 4-4-4h2z" fill="#cbb3f1"/>
    </>}
  </svg>;
}
