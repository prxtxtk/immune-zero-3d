import * as THREE from 'three';

/** Arena radius in world units (CLAUDE.md §5). */
export const ARENA_RADIUS = 28;

/** Stance / resistance colors, indexed by stance type 0..2. */
export const STANCE_COLORS = [0x22e6ff, 0xffb020, 0x2bff88] as const;
export const STANCE_CSS = ['#22e6ff', '#ffb020', '#2bff88'] as const;

/** nova = arena-wide blast: only dash i-frames (or standing in the safe zone) avoid it — jumping doesn't. */
export type AttackKind = 'normal' | 'thrust' | 'sweep' | 'bolt' | 'nova';

/**
 * How the player answered an incoming attack.
 * deflect   – perfect deflect inside the timing window (0 HP dmg, big posture dmg to attacker)
 * guard     – held guard (0 HP dmg, fills player posture)
 * guardbreak– held guard but posture overflowed
 * hit       – took the attack
 * evade     – i-frames / jump avoided it
 * mikiri    – dashed into a perilous thrust
 */
export type Outcome = 'deflect' | 'guard' | 'guardbreak' | 'hit' | 'evade' | 'mikiri';

export const EnemyType = { Swarmer: 0, Elite: 1, Shooter: 2 } as const;
export type EnemyTypeId = (typeof EnemyType)[keyof typeof EnemyType];

export type DamageTag = 'normal' | 'resisted' | 'effective';

/** Callbacks the combat actors (swarm, boss) use to talk to the engine. */
export interface CombatHost {
  /** Resolve an attack against the player. Plays all player-side feedback. */
  incoming(kind: AttackKind, srcX: number, srcZ: number, hpDmg: number, postureDmg: number): Outcome;
  /** Floating world-space text. */
  floatText(x: number, y: number, z: number, text: string, color: string, size?: number): void;
  addScore(points: number): void;
  shake(amount: number, dirX?: number, dirZ?: number): void;
  /** Radial knockback on the player (boss phase-transition shockwave). */
  knockPlayer(fromX: number, fromZ: number, force: number): void;
  hitStop(seconds: number): void;
  /** Anime impact frame (brief inverted flash). */
  impact(seconds: number): void;
  readonly playerPos: THREE.Vector3;
  readonly time: number;
}

/** Clamp helper. */
export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Shortest signed angle difference a->b in radians. */
export function angleDiff(a: number, b: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * MeshStandardMaterial whose emissive follows its (instance) diffuse color,
 * so InstancedMesh per-instance colors glow through the bloom pass.
 */
/**
 * @param nearFade optional [near, far] camera distances: fragments closer than `far` are
 *   screen-door dithered out (fully gone at `near`) so pathogens passing the lens never
 *   blot out the duel. Opaque + depth-writing, so no sorting cost.
 */
export function glowMaterial(glow: number, opts: THREE.MeshStandardMaterialParameters = {}, nearFade?: readonly [number, number]): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.15, flatShading: true, ...opts });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGlow = { value: glow };
    let fs = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uGlow;')
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * uGlow;',
      );
    if (nearFade) {
      shader.uniforms.uFade = { value: new THREE.Vector2(nearFade[0], nearFade[1]) };
      fs = fs.replace('#include <common>', '#include <common>\nuniform vec2 uFade;').replace(
        '#include <clipping_planes_fragment>',
        [
          '#include <clipping_planes_fragment>',
          '{',
          '  float camD = length(vViewPosition);',
          '  float vis = clamp((camD - uFade.x) / (uFade.y - uFade.x), 0.0, 1.0);',
          '  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));',
          '  if (vis < 1.0 && vis <= ign) discard;',
          '}',
        ].join('\n'),
      );
    }
    shader.fragmentShader = fs;
  };
  if (nearFade) mat.customProgramCacheKey = () => `glow-fade-${nearFade[0]}-${nearFade[1]}`;
  return mat;
}
