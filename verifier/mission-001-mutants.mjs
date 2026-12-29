// Preregistered against repair-02. Each row selects one defect and one probe.
// Never evaluate these modules on the host or send the registry to a developer.
export const subject = '8b506599e2a358beb25f1ec039a9adcafb60221ef6beb48a34dbf66fdcc86db4';
export const mutations = [
  ['early-warning-end', 'open', true, 'visibleWindupTicks:45', 'visibleWindupTicks:44'],
  ['wrong-speed', 'open', false, 'chargePixelsPerTick:6', 'chargePixelsPerTick:5'],
  ['premature-end', 'open', false, 'maxChargeTicks:30', 'maxChargeTicks:20'],
  ['short-recovery', 'open', true, 'recoveryTicks:60', 'recoveryTicks:30'],
  ['underdamage', 'open', false, 'damage:15', 'damage:14'],
  ['repeat-damage', 'open', true, 'maxHitsPerCharge:1', 'maxHitsPerCharge:2'],
  ['aim-tracks-dodge', 'dodge', true, 'dy=enemy.chargeDy*step', 'dy=Math.sign(state.player.y-enemy.y)*step'],
  [
    'survive-kill',
    'death',
    true,
    'if(distanceSq(state.player,enemy)>CONFIG.attackRange',
    'if(enemy.kind==="charger"||distanceSq(state.player,enemy)>CONFIG.attackRange',
  ],
  ['overreach', 'range', false, 'triggerDistancePx:180', 'triggerDistancePx:181'],
  ['exclude-threshold', 'inclusive', false, '<=CHARGER.triggerDistancePx', '<CHARGER.triggerDistancePx'],
  [
    'wall-no-recovery',
    'wall',
    true,
    'if(blocked||enemy.chargeTicks',
    'if((blocked&&enemy.x===CONFIG.width-CONFIG.enemyRadius)||enemy.chargeTicks',
  ],
  [
    'edge-no-recovery',
    'edge',
    true,
    'if(blocked||enemy.chargeTicks',
    'if((blocked&&enemy.x!==CONFIG.width-CONFIG.enemyRadius)||enemy.chargeTicks',
  ],
].map(([id, probe, critical, original, replacement]) =>
  Object.freeze({ id, probe, critical, original, replacement }),
);
