import * as THREE from 'three';
import { ARENA_RADIUS } from './types';

/**
 * Arena environment with 3 boss-themed looks that morph over 1.5 s:
 *   0 Vascular Chamber — dark-slate floor, crimson arterial conduits, steel-cyan bio-rib arches
 *   1 Synaptic Dojo    — obsidian hexagonal monolith gates, muted gold floor geometry, dusk fog
 *   2 Necrotic Citadel — jagged basalt spires, rising embers, crimson rim light, overhead spotlight on the dais
 * plus a "mood" blend (boss Phase 2 / AMR ≥ 60%) that pushes fog + rim toward crimson-violet.
 * Brightness is kept under the bloom threshold except for small accents.
 */

interface Theme {
  base: THREE.Color;
  edge: THREE.Color;
  grid: THREE.Color;
  conduit: THREE.Color;
  rim: THREE.Color;
  fog: THREE.Color;
  fogDensity: number;
  ground: THREE.Color;
  spore: THREE.Color;
  sporeRise: number;
  shaft: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  rimLight: THREE.Color;
  spot: number;
}

const C = (r: number, g: number, b: number) => new THREE.Color(r, g, b);

const THEMES: Theme[] = [
  {
    base: C(0.018, 0.026, 0.04),
    edge: C(0.045, 0.018, 0.026),
    grid: C(0.22, 0.48, 0.58),
    conduit: C(0.85, 0.1, 0.16),
    rim: C(0.32, 0.5, 0.6),
    fog: C(0.028, 0.04, 0.065),
    fogDensity: 0.016,
    ground: C(0.035, 0.045, 0.07),
    spore: C(0.35, 0.85, 0.8),
    sporeRise: 1.4,
    shaft: C(0.25, 0.5, 0.6),
    hemiSky: C(0.35, 0.6, 0.75),
    hemiGround: C(0.1, 0.03, 0.05),
    rimLight: C(0.45, 0.6, 0.8),
    spot: 0,
  },
  {
    base: C(0.032, 0.026, 0.02),
    edge: C(0.06, 0.038, 0.02),
    grid: C(0.7, 0.5, 0.2),
    conduit: C(0.85, 0.5, 0.12),
    rim: C(0.75, 0.48, 0.18),
    fog: C(0.085, 0.055, 0.045),
    fogDensity: 0.02,
    ground: C(0.06, 0.045, 0.035),
    spore: C(1.0, 0.75, 0.4),
    sporeRise: 0.9,
    shaft: C(0.7, 0.45, 0.2),
    hemiSky: C(0.7, 0.5, 0.32),
    hemiGround: C(0.12, 0.06, 0.03),
    rimLight: C(1.0, 0.6, 0.3),
    spot: 0,
  },
  {
    base: C(0.03, 0.012, 0.016),
    edge: C(0.07, 0.01, 0.018),
    grid: C(0.5, 0.08, 0.1),
    conduit: C(1.0, 0.14, 0.08),
    rim: C(0.9, 0.08, 0.12),
    fog: C(0.055, 0.012, 0.022),
    fogDensity: 0.022,
    ground: C(0.04, 0.015, 0.02),
    spore: C(1.0, 0.42, 0.12),
    sporeRise: 3.2,
    shaft: C(0.8, 0.12, 0.12),
    hemiSky: C(0.5, 0.18, 0.24),
    hemiGround: C(0.08, 0.01, 0.02),
    rimLight: C(1.0, 0.15, 0.2),
    spot: 1,
  },
];

const MOOD_FOG = C(0.07, 0.015, 0.075);
const MOOD_RIM = C(0.85, 0.08, 0.55);
const MORPH_TIME = 1.5;
const RIM_R = ARENA_RADIUS + 5;
const DAIS_R = 7;

function easeInOut(k: number): number {
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
}

export class Arena {
  readonly ambient: THREE.AmbientLight;
  readonly hemi: THREE.HemisphereLight;
  readonly key: THREE.DirectionalLight;
  readonly rimLight: THREE.DirectionalLight;
  private readonly spot: THREE.SpotLight;
  private readonly floorMat: THREE.ShaderMaterial;
  private readonly rimMat: THREE.MeshStandardMaterial;
  private readonly groundMat: THREE.MeshStandardMaterial;
  private readonly shaftMat: THREE.MeshBasicMaterial;
  private readonly sporeMat: THREE.ShaderMaterial;
  private readonly sets: THREE.Group[] = [];
  private readonly accentMats: THREE.MeshStandardMaterial[] = [];
  private readonly fog: THREE.FogExp2;
  private readonly cur: Theme;
  private from: Theme;
  private to: Theme;
  private fromIdx = 0;
  private toIdx = 0;
  private morphT = 1;
  theme = 0;
  private mood = 0;

  constructor(private readonly scene: THREE.Scene) {
    this.cur = this.cloneTheme(THEMES[0]);
    this.from = THEMES[0];
    this.to = THEMES[0];
    this.fog = new THREE.FogExp2(this.cur.fog.getHex(), this.cur.fogDensity);
    scene.fog = this.fog;
    scene.background = this.cur.fog.clone();

    this.ambient = new THREE.AmbientLight(0x3a4670, 0.4);
    this.hemi = new THREE.HemisphereLight(0x5fe8ff, 0x22050f, 0.7);
    this.key = new THREE.DirectionalLight(0xc8d8ff, 1.0);
    this.key.position.set(-10, 30, 12);
    this.rimLight = new THREE.DirectionalLight(0xff3060, 0.7);
    this.rimLight.position.set(12, 8, -20);
    this.spot = new THREE.SpotLight(0xffe0d0, 0, 60, 0.42, 0.55, 1.2);
    this.spot.position.set(0, 26, 0);
    this.spot.target.position.set(0, 0, 0);
    scene.add(this.ambient, this.hemi, this.key, this.rimLight, this.spot, this.spot.target);

    // floor
    this.floorMat = this.makeFloor();
    const floor = new THREE.Mesh(new THREE.CircleGeometry(ARENA_RADIUS + 0.6, 128), this.floorMat);
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    // raised central dais lip
    const lipMat = new THREE.MeshStandardMaterial({ color: 0x1a2028, metalness: 0.8, roughness: 0.35 });
    const lip = new THREE.Mesh(new THREE.TorusGeometry(DAIS_R, 0.09, 6, 96), lipMat);
    lip.rotation.x = Math.PI / 2;
    lip.position.y = 0.04;
    scene.add(lip);

    // rim torus
    this.rimMat = new THREE.MeshStandardMaterial({ color: 0x101418, metalness: 0.6, roughness: 0.4, emissive: 0xff2a4a, emissiveIntensity: 0.8 });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(ARENA_RADIUS + 0.35, 0.16, 10, 180), this.rimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.15;
    scene.add(rim);

    // outer ground so the arena is never a floating disc
    this.groundMat = new THREE.MeshStandardMaterial({ color: 0x0a0f1e, roughness: 0.95 });
    const outer = new THREE.Mesh(new THREE.RingGeometry(ARENA_RADIUS + 0.5, 170, 96, 1), this.groundMat);
    outer.rotation.x = -Math.PI / 2;
    outer.position.y = -0.02;
    scene.add(outer);

    // vertical light shafts around the rim
    this.shaftMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.07, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    const shaftGeo = new THREE.CylinderGeometry(0.5, 1.4, 30, 10, 1, true);
    shaftGeo.translate(0, 15, 0);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + 0.13;
      const s = new THREE.Mesh(shaftGeo, this.shaftMat);
      s.position.set(Math.cos(a) * (ARENA_RADIUS + 2.6), 0, Math.sin(a) * (ARENA_RADIUS + 2.6));
      scene.add(s);
    }

    this.sets.push(this.buildVascular(), this.buildDojo(), this.buildCitadel());
    this.sets.forEach((g, i) => {
      g.scale.y = i === 0 ? 1 : 0.001;
      g.visible = i === 0;
      scene.add(g);
    });

    // distant giant cells in the fog
    const cellMat = new THREE.MeshStandardMaterial({ color: 0x140a1a, emissive: 0x1a060e, emissiveIntensity: 0.6, roughness: 0.85, flatShading: true });
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + 0.3;
      const d = 80 + (i % 3) * 22;
      const r = 8 + (i % 4) * 4;
      const cell = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 2), cellMat);
      cell.position.set(Math.cos(a) * d, r * 0.4 + (i % 2) * 6, Math.sin(a) * d);
      scene.add(cell);
    }

    this.sporeMat = this.makeSporeMaterial();
    scene.add(this.makeSpores());
    this.apply();
  }

  private cloneTheme(t: Theme): Theme {
    return {
      ...t,
      base: t.base.clone(),
      edge: t.edge.clone(),
      grid: t.grid.clone(),
      conduit: t.conduit.clone(),
      rim: t.rim.clone(),
      fog: t.fog.clone(),
      ground: t.ground.clone(),
      spore: t.spore.clone(),
      shaft: t.shaft.clone(),
      hemiSky: t.hemiSky.clone(),
      hemiGround: t.hemiGround.clone(),
      rimLight: t.rimLight.clone(),
    };
  }

  /** Morph to theme i over 1.5 s (instant=true snaps, e.g. on restart). */
  setTheme(i: number, instant = false): void {
    if (i === this.toIdx && !instant) return;
    this.fromIdx = this.morphT < 1 ? this.toIdx : this.toIdx;
    this.from = this.cloneTheme(this.cur);
    this.toIdx = i;
    this.to = THEMES[i];
    this.theme = i;
    this.morphT = instant ? 1 : 0;
    for (let k = 0; k < this.sets.length; k++) this.sets[k].visible = k === i || (!instant && k === this.fromIdx);
    if (instant) {
      Object.assign(this.cur, this.cloneTheme(this.to));
      this.sets.forEach((g, k) => {
        g.scale.y = k === i ? 1 : 0.001;
        g.visible = k === i;
      });
      this.fromIdx = i;
    }
  }

  /** mood 0..1: boss Phase 2 / AMR ≥ 60% pushes fog + rim toward crimson-violet. */
  update(dt: number, t: number, player: THREE.Vector3, moodTarget: number): void {
    this.mood += (moodTarget - this.mood) * (1 - Math.exp(-dt * 1.5));
    if (this.morphT < 1) {
      this.morphT = Math.min(1, this.morphT + dt / MORPH_TIME);
      const e = easeInOut(this.morphT);
      const c = this.cur;
      const keys = ['base', 'edge', 'grid', 'conduit', 'rim', 'fog', 'ground', 'spore', 'shaft', 'hemiSky', 'hemiGround', 'rimLight'] as const;
      for (const k of keys) c[k].copy(this.from[k]).lerp(this.to[k], e);
      c.fogDensity = this.from.fogDensity + (this.to.fogDensity - this.from.fogDensity) * e;
      c.sporeRise = this.from.sporeRise + (this.to.sporeRise - this.from.sporeRise) * e;
      c.spot = this.from.spot + (this.to.spot - this.from.spot) * e;
      // perimeter: old set sinks, new set rises
      this.sets[this.toIdx].scale.y = Math.max(0.001, e);
      if (this.fromIdx !== this.toIdx) this.sets[this.fromIdx].scale.y = Math.max(0.001, 1 - e);
      if (this.morphT >= 1) {
        if (this.fromIdx !== this.toIdx) this.sets[this.fromIdx].visible = false;
        this.fromIdx = this.toIdx;
      }
    }
    this.apply();
    const u = this.floorMat.uniforms;
    u.uTime.value = t;
    (u.uPlayer.value as THREE.Vector2).set(player.x, -player.z);
    this.sporeMat.uniforms.uTime.value = t;
    const pulse = 0.75 + 0.25 * Math.sin(t * (2 + this.mood * 2));
    this.rimMat.emissiveIntensity = 0.9 * pulse;
    for (const m of this.accentMats) m.emissiveIntensity = 0.7 + 0.3 * Math.sin(t * 1.7);
  }

  private apply(): void {
    const c = this.cur;
    const m = this.mood;
    this.fog.color.copy(c.fog).lerp(MOOD_FOG, m * 0.8);
    this.fog.density = c.fogDensity + m * 0.004;
    (this.scene.background as THREE.Color).copy(this.fog.color);
    const u = this.floorMat.uniforms;
    (u.uBase.value as THREE.Color).copy(c.base);
    (u.uEdge.value as THREE.Color).copy(c.edge).lerp(MOOD_FOG, m * 0.5);
    (u.uGrid.value as THREE.Color).copy(c.grid);
    (u.uConduit.value as THREE.Color).copy(c.conduit);
    (u.uRim.value as THREE.Color).copy(c.rim).lerp(MOOD_RIM, m);
    (u.uFog.value as THREE.Color).copy(this.fog.color);
    u.uFogDensity.value = this.fog.density;
    this.rimMat.emissive.copy(c.rim).lerp(MOOD_RIM, m);
    this.groundMat.color.copy(c.ground);
    this.shaftMat.color.copy(c.shaft).lerp(MOOD_RIM, m * 0.6);
    (this.sporeMat.uniforms.uColor.value as THREE.Color).copy(c.spore);
    this.sporeMat.uniforms.uRise.value = c.sporeRise;
    this.hemi.color.copy(c.hemiSky);
    this.hemi.groundColor.copy(c.hemiGround);
    this.rimLight.color.copy(c.rimLight).lerp(MOOD_RIM, m);
    this.rimLight.intensity = 0.7 + m * 0.6;
    this.spot.intensity = c.spot * 900;
    for (const a of this.accentMats) a.emissive.copy(c.rim).lerp(MOOD_RIM, m);
  }

  // ------------------------------------------------------------------ perimeter sets

  private accent(): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ color: 0x0a0a0a, emissive: 0xffffff, emissiveIntensity: 0.8, roughness: 0.4 });
    this.accentMats.push(m);
    return m;
  }

  /** Steel bio-rib arches + glowing veins. */
  private buildVascular(): THREE.Group {
    const g = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: 0x2a3440, metalness: 0.85, roughness: 0.3, flatShading: true });
    const vein = this.accent();
    const ribGeo = new THREE.TorusGeometry(3.6, 0.26, 6, 28, Math.PI);
    const veinGeo = new THREE.TorusGeometry(3.6, 0.06, 4, 28, Math.PI);
    const n = 12;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const rib = new THREE.Mesh(ribGeo, steel);
      rib.position.set(Math.cos(a) * RIM_R, 0, Math.sin(a) * RIM_R);
      rib.rotation.y = -a; // arch plane faces the centre
      rib.scale.set(1, 2.4, 1);
      g.add(rib);
      const v = new THREE.Mesh(veinGeo, vein);
      v.position.copy(rib.position);
      v.position.y = 0.02;
      v.rotation.y = -a;
      v.scale.set(0.97, 2.35, 1);
      g.add(v);
    }
    return g;
  }

  /** Obsidian hexagonal monolith gates with gold trim. */
  private buildDojo(): THREE.Group {
    const g = new THREE.Group();
    const obs = new THREE.MeshStandardMaterial({ color: 0x07080b, metalness: 0.7, roughness: 0.22, flatShading: true });
    const trim = this.accent();
    const postGeo = new THREE.CylinderGeometry(0.75, 0.9, 11, 6);
    postGeo.translate(0, 5.5, 0);
    const lintelGeo = new THREE.BoxGeometry(7.4, 0.7, 1.1);
    const capGeo = new THREE.BoxGeometry(8.6, 0.35, 1.4);
    const trimGeo = new THREE.BoxGeometry(7.0, 0.08, 1.15);
    const n = 8;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.PI / n;
      const gate = new THREE.Group();
      gate.position.set(Math.cos(a) * RIM_R, 0, Math.sin(a) * RIM_R);
      gate.rotation.y = -a + Math.PI / 2;
      for (const s of [-1, 1]) {
        const post = new THREE.Mesh(postGeo, obs);
        post.position.x = s * 2.9;
        gate.add(post);
      }
      const lintel = new THREE.Mesh(lintelGeo, obs);
      lintel.position.y = 9.6;
      gate.add(lintel);
      const cap = new THREE.Mesh(capGeo, obs);
      cap.position.y = 11.1;
      gate.add(cap);
      const t1 = new THREE.Mesh(trimGeo, trim);
      t1.position.y = 10.0;
      gate.add(t1);
      g.add(gate);
    }
    return g;
  }

  /** Jagged basalt / chitin spires with crimson fissures. */
  private buildCitadel(): THREE.Group {
    const g = new THREE.Group();
    const basalt = new THREE.MeshStandardMaterial({ color: 0x0b0809, metalness: 0.25, roughness: 0.85, flatShading: true });
    const crack = this.accent();
    const n = 20;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + (i % 3) * 0.07;
      const h = 7 + ((i * 7) % 9) * 1.3;
      const r = 1.1 + ((i * 3) % 4) * 0.35;
      const geo = new THREE.ConeGeometry(r, h, 5);
      geo.translate(0, h / 2, 0);
      const spire = new THREE.Mesh(geo, basalt);
      const rr = RIM_R + ((i % 2) * 2.5 - 1);
      spire.position.set(Math.cos(a) * rr, 0, Math.sin(a) * rr);
      spire.rotation.set(Math.sin(i * 1.7) * 0.18, i, Math.cos(i * 1.3) * 0.16);
      g.add(spire);
      const cg = new THREE.ConeGeometry(r * 0.25, h * 0.7, 4);
      cg.translate(0, h * 0.35, 0);
      const c = new THREE.Mesh(cg, crack);
      c.position.copy(spire.position);
      c.rotation.copy(spire.rotation);
      c.position.x -= Math.cos(a) * r * 0.75;
      c.position.z -= Math.sin(a) * r * 0.75;
      g.add(c);
    }
    return g;
  }

  // ------------------------------------------------------------------ shaders

  private makeFloor(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPlayer: { value: new THREE.Vector2() },
        uBase: { value: new THREE.Color() },
        uEdge: { value: new THREE.Color() },
        uGrid: { value: new THREE.Color() },
        uConduit: { value: new THREE.Color() },
        uRim: { value: new THREE.Color() },
        uFog: { value: new THREE.Color() },
        uFogDensity: { value: 0.016 },
        uR: { value: ARENA_RADIUS },
        uDais: { value: DAIS_R },
      },
      vertexShader: /* glsl */ `
        varying vec2 vP;
        varying float vFogDepth;
        void main() {
          vP = position.xy;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vFogDepth = -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec2 uPlayer;
        uniform vec3 uBase, uEdge, uGrid, uConduit, uRim, uFog;
        uniform float uFogDensity, uR, uDais;
        varying vec2 vP;
        varying float vFogDepth;
        float line(float coord, float width) {
          float w = fwidth(coord) * width;
          float f = abs(fract(coord - 0.5) - 0.5);
          return 1.0 - smoothstep(0.0, w, f);
        }
        void main() {
          float r = length(vP);
          float a = atan(vP.y, vP.x);
          vec3 col = mix(uBase, uEdge, smoothstep(uDais, uR, r));
          // subtle cellular texture
          float cells = 0.5 + 0.5 * sin(vP.x * 1.3 + sin(vP.y * 0.9) * 2.0) * sin(vP.y * 1.1 + sin(vP.x * 0.7) * 2.0);
          col += uBase * 0.35 * cells;
          // fine grid rings + spokes (muted)
          float rings = line(r / 2.0, 1.0) * smoothstep(uDais + 0.5, uDais + 1.5, r);
          float spokes = line(a / 6.2831853 * 48.0, 1.0) * smoothstep(uDais + 1.0, uDais + 3.0, r);
          col += uGrid * max(rings, spokes * 0.6) * 0.06;
          // central dais: lighter inlay + engraved ring
          float dais = 1.0 - smoothstep(uDais - 0.05, uDais + 0.05, r);
          col += uGrid * dais * 0.025;
          col += uGrid * line(r / (uDais * 0.5), 1.5) * dais * 0.08;
          // arterial conduits: 8 radial channels with a flowing pulse
          float ca = a / 6.2831853 * 8.0;
          float arcDist = abs(fract(ca + 0.5) - 0.5) * (6.2831853 / 8.0) * r; // world units to nearest channel
          float chan = 1.0 - smoothstep(0.05, 0.16, arcDist);
          float flow = pow(0.5 + 0.5 * sin(r * 0.9 - uTime * 3.2), 6.0);
          col += uConduit * chan * smoothstep(uDais, uDais + 1.0, r) * (1.0 - smoothstep(uR - 2.0, uR, r)) * (0.12 + 0.55 * flow);
          // player halo
          float pd = length(vP - uPlayer);
          col += uGrid * 0.05 * exp(-pd * pd / 4.0);
          // glowing boundary
          float pulse = 0.5 + 0.5 * sin(uTime * 2.0);
          col += uRim * (0.25 + 0.2 * pulse) * smoothstep(uR - 1.0, uR, r) * (1.0 - smoothstep(uR, uR + 0.6, r));
          float fog = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
          col = mix(col, uFog, clamp(fog, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
  }

  private makeSporeMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color() }, uRise: { value: 1.4 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uRise;
        attribute float aSeed;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          float t = uTime * (0.25 + fract(aSeed * 7.3) * 0.35);
          p.y = mod(p.y + uTime * uRise * (0.5 + fract(aSeed * 3.1)), 18.0);
          p.x += sin(t + aSeed * 6.28) * 1.2;
          p.z += cos(t * 0.8 + aSeed * 4.0) * 1.2;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = (1.0 + fract(aSeed * 13.1) * 1.8) * (42.0 / max(1.0, -mv.z));
          vAlpha = smoothstep(0.0, 2.0, p.y) * (1.0 - smoothstep(13.0, 18.0, p.y)) * exp(-0.0004 * mv.z * mv.z);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d) * vAlpha;
          gl_FragColor = vec4(uColor * a * 0.55, a);
        }`,
    });
  }

  private makeSpores(): THREE.Points {
    const n = 1200;
    const pos = new Float32Array(n * 3);
    const seed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * 55;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = Math.random() * 18;
      pos[i * 3 + 2] = Math.sin(a) * r;
      seed[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    const pts = new THREE.Points(geo, this.sporeMat);
    pts.frustumCulled = false;
    return pts;
  }
}
