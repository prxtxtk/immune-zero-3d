import * as THREE from 'three';

const CAP = 900;
const RING_CAP = 10;
const CUE_CAP = 24;
const WALL_CAP = 8;
const PILLAR_CAP = 16;
const STAR_CAP = 4;
const STAR_TIME = 0.16;
/** Parry cues appear this many seconds before an attack lands. */
export const CUE_LEAD = 0.45;
/** Cue radius ≤ this × distance-to-camera (≈ 7% of the view height at FOV 58). */
const CUE_MAX_SCREEN = 0.075;

/**
 * Pooled InstancedMesh particles (swap-remove, single draw call) + expanding shock rings.
 */
export class ParticleFX {
  private readonly mesh: THREE.InstancedMesh;
  private readonly px = new Float32Array(CAP);
  private readonly py = new Float32Array(CAP);
  private readonly pz = new Float32Array(CAP);
  private readonly vx = new Float32Array(CAP);
  private readonly vy = new Float32Array(CAP);
  private readonly vz = new Float32Array(CAP);
  private readonly life = new Float32Array(CAP);
  private readonly maxLife = new Float32Array(CAP);
  private readonly size = new Float32Array(CAP);
  private readonly cr = new Float32Array(CAP);
  private readonly cg = new Float32Array(CAP);
  private readonly cb = new Float32Array(CAP);
  private readonly grav = new Float32Array(CAP);
  private alive = 0;

  private readonly rings: THREE.Mesh[] = [];
  private readonly ringT = new Float32Array(RING_CAP);
  private readonly ringDur = new Float32Array(RING_CAP);
  private readonly ringMax = new Float32Array(RING_CAP);

  private readonly m4 = new THREE.Matrix4();
  private readonly col = new THREE.Color();
  private readonly tmpColor = new THREE.Color();

  // shrinking gold parry-timing rings (immediate mode: rebuilt every frame)
  private readonly cues: THREE.InstancedMesh;
  private cueN = 0;
  private readonly cueData = new Float32Array(CUE_CAP * 4);
  private readonly cueQ = new THREE.Quaternion();
  private readonly cueV = new THREE.Vector3();
  private readonly cueS = new THREE.Vector3();

  // expanding cylindrical shock walls
  private readonly walls: THREE.Mesh[] = [];
  private readonly wallT = new Float32Array(WALL_CAP);
  private readonly wallDur = new Float32Array(WALL_CAP);
  private readonly wallMax = new Float32Array(WALL_CAP);
  private readonly wallH = new Float32Array(WALL_CAP);

  // deflect star flashes
  private readonly stars: THREE.Sprite[] = [];
  private readonly starT = new Float32Array(STAR_CAP).fill(1);
  private starNext = 0;

  // vertical light pillars
  private readonly pillars: THREE.Mesh[] = [];
  private readonly pillarT = new Float32Array(PILLAR_CAP);
  private readonly pillarDur = new Float32Array(PILLAR_CAP);

  constructor(scene: THREE.Scene) {
    const geo = new THREE.OctahedronGeometry(1, 0);
    const mat = new THREE.MeshBasicMaterial({
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, CAP);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, this.col.setRGB(0, 0, 0));
    this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);

    const ringGeo = new THREE.RingGeometry(0.9, 1.0, 64);
    ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < RING_CAP; i++) {
      const m = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
          toneMapped: false,
        }),
      );
      m.visible = false;
      m.position.y = 0.08;
      scene.add(m);
      this.rings.push(m);
    }

    const add = () =>
      new THREE.MeshBasicMaterial({
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
    this.cues = new THREE.InstancedMesh(new THREE.RingGeometry(0.92, 1.0, 40), add(), CUE_CAP);
    this.cues.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.cues.setColorAt(0, this.col.setRGB(1, 1, 1));
    this.cues.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    this.cues.count = 0;
    this.cues.frustumCulled = false;
    this.cues.renderOrder = 15;
    (this.cues.material as THREE.MeshBasicMaterial).depthTest = false;
    scene.add(this.cues);

    const wallGeo = new THREE.CylinderGeometry(1, 1, 1, 64, 1, true);
    wallGeo.translate(0, 0.5, 0);
    for (let i = 0; i < WALL_CAP; i++) {
      const m = new THREE.Mesh(wallGeo, add());
      m.visible = false;
      scene.add(m);
      this.walls.push(m);
    }
    const pillarGeo = new THREE.CylinderGeometry(0.35, 0.6, 18, 10, 1, true);
    pillarGeo.translate(0, 9, 0);
    for (let i = 0; i < PILLAR_CAP; i++) {
      const m = new THREE.Mesh(pillarGeo, add());
      m.visible = false;
      scene.add(m);
      this.pillars.push(m);
    }

    // crisp 4-point star flash for perfect deflects
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.12, 'rgba(255,236,180,0.9)');
    grad.addColorStop(0.4, 'rgba(255,200,90,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    g.fillStyle = 'rgba(255,240,200,0.95)';
    for (const [w, h] of [
      [4, 62],
      [62, 4],
    ]) {
      g.beginPath();
      g.moveTo(64, 64 - h);
      g.lineTo(64 + w, 64);
      g.lineTo(64, 64 + h);
      g.lineTo(64 - w, 64);
      g.closePath();
      g.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    for (let i = 0; i < STAR_CAP; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending }));
      s.visible = false;
      s.renderOrder = 16;
      scene.add(s);
      this.stars.push(s);
    }
  }

  /** Small, sharp star-burst flash (perfect deflect contact point). */
  star(x: number, y: number, z: number, color: number): void {
    const i = this.starNext;
    this.starNext = (this.starNext + 1) % STAR_CAP;
    const s = this.stars[i];
    s.visible = true;
    s.position.set(x, y, z);
    s.material.color.setHex(color);
    s.material.rotation = Math.random() * 0.6 - 0.3;
    this.starT[i] = 0;
  }

  // ------------------------------------------------------------------ parry cues

  cueBegin(): void {
    this.cueN = 0;
  }

  /**
   * Shrinking gold ring around an attacker's weapon. `timeToImpact` in seconds;
   * drawn only inside the CUE_LEAD window, collapsing to a point on the CLANG.
   */
  cue(x: number, y: number, z: number, timeToImpact: number, size = 1, perilous = false): void {
    if (timeToImpact > CUE_LEAD || timeToImpact < -0.03 || this.cueN >= CUE_CAP) return;
    const k = Math.max(0, timeToImpact) / CUE_LEAD; // 1 -> 0
    const s = (0.25 + k * 1.9) * size;
    const o = this.cueN * 4;
    this.cueData[o] = x;
    this.cueData[o + 1] = y;
    this.cueData[o + 2] = z;
    this.cueData[o + 3] = s;
    const glow = 0.7 + (1 - k) * 1.5; // brightens as it closes
    if (perilous) this.col.setRGB(glow * 1.1, glow * 0.06, glow * 0.1);
    else this.col.setRGB(glow, glow * 0.78, glow * 0.25);
    this.cues.setColorAt(this.cueN, this.col);
    this.cueN++;
  }

  cueEnd(camera: THREE.Camera): void {
    // billboard every cue toward the camera
    this.cueQ.copy(camera.quaternion);
    for (let i = 0; i < this.cueN; i++) {
      const o = i * 4;
      this.cueV.set(this.cueData[o], this.cueData[o + 1], this.cueData[o + 2]);
      // clamp to a max on-screen size: a ring near the lens must never become a screen-filling disc
      const s = Math.min(this.cueData[o + 3], this.cueV.distanceTo(camera.position) * CUE_MAX_SCREEN);
      this.cueS.set(s, s, s);
      this.m4.compose(this.cueV, this.cueQ, this.cueS);
      this.cues.setMatrixAt(i, this.m4);
    }
    this.cues.count = this.cueN;
    this.cues.instanceMatrix.needsUpdate = true;
    if (this.cues.instanceColor) this.cues.instanceColor.needsUpdate = true;
  }

  // ------------------------------------------------------------------ shock walls & pillars

  /** Expanding glowing 3D ring wall (Cytokine Shockwave / Severance). */
  wall(x: number, z: number, color: number, maxRadius: number, duration: number, height = 1.6): void {
    let best = 0;
    for (let i = 0; i < WALL_CAP; i++) {
      if (!this.walls[i].visible) {
        best = i;
        break;
      }
      if (this.wallT[i] / this.wallDur[i] > this.wallT[best] / this.wallDur[best]) best = i;
    }
    const m = this.walls[best];
    m.visible = true;
    m.position.set(x, 0, z);
    (m.material as THREE.MeshBasicMaterial).color.setHex(color).multiplyScalar(0.75);
    this.wallT[best] = 0;
    this.wallDur[best] = duration;
    this.wallMax[best] = maxRadius;
    this.wallH[best] = height;
  }

  pillar(x: number, z: number, color: number, duration: number): void {
    let best = 0;
    for (let i = 0; i < PILLAR_CAP; i++) {
      if (!this.pillars[i].visible) {
        best = i;
        break;
      }
      if (this.pillarT[i] / this.pillarDur[i] > this.pillarT[best] / this.pillarDur[best]) best = i;
    }
    const m = this.pillars[best];
    m.visible = true;
    m.position.set(x, 0, z);
    (m.material as THREE.MeshBasicMaterial).color.setHex(color).multiplyScalar(0.6);
    this.pillarT[best] = 0;
    this.pillarDur[best] = duration;
  }

  /** Radial burst of glowing shards. `color` is boosted >1 so it blooms. */
  burst(
    x: number,
    y: number,
    z: number,
    count: number,
    color: number,
    speed = 8,
    life = 0.55,
    size = 0.16,
    upBias = 0.5,
    intensity = 1.5,
    gravity = 9,
  ): void {
    this.tmpColor.setHex(color);
    for (let n = 0; n < count && this.alive < CAP; n++) {
      const i = this.alive++;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(Math.random() * 2 - 1);
      const s = speed * (0.35 + Math.random() * 0.65);
      this.px[i] = x;
      this.py[i] = y;
      this.pz[i] = z;
      this.vx[i] = Math.sin(ph) * Math.cos(th) * s;
      this.vy[i] = Math.abs(Math.cos(ph)) * s * upBias + Math.cos(ph) * s * (1 - upBias);
      this.vz[i] = Math.sin(ph) * Math.sin(th) * s;
      this.maxLife[i] = this.life[i] = life * (0.6 + Math.random() * 0.6);
      this.size[i] = size * (0.6 + Math.random() * 0.8);
      this.cr[i] = this.tmpColor.r * intensity;
      this.cg[i] = this.tmpColor.g * intensity;
      this.cb[i] = this.tmpColor.b * intensity;
      this.grav[i] = gravity;
    }
  }

  /** Directional spark spray (e.g. deflect sparks flying away from the contact). */
  spray(x: number, y: number, z: number, dirX: number, dirZ: number, count: number, color: number, speed = 12): void {
    this.tmpColor.setHex(color);
    for (let n = 0; n < count && this.alive < CAP; n++) {
      const i = this.alive++;
      const a = Math.atan2(dirZ, dirX) + (Math.random() - 0.5) * 1.6;
      const s = speed * (0.4 + Math.random() * 0.6);
      this.px[i] = x;
      this.py[i] = y;
      this.pz[i] = z;
      this.vx[i] = Math.cos(a) * s;
      this.vy[i] = Math.random() * s * 0.6;
      this.vz[i] = Math.sin(a) * s;
      this.maxLife[i] = this.life[i] = 0.3 + Math.random() * 0.25;
      this.size[i] = 0.07 + Math.random() * 0.08;
      this.cr[i] = this.tmpColor.r * 2;
      this.cg[i] = this.tmpColor.g * 2;
      this.cb[i] = this.tmpColor.b * 2;
      this.grav[i] = 14;
    }
  }

  ring(x: number, z: number, color: number, maxRadius: number, duration: number): void {
    let best = 0;
    for (let i = 0; i < RING_CAP; i++) {
      if (!this.rings[i].visible) {
        best = i;
        break;
      }
      if (this.ringT[i] / this.ringDur[i] > this.ringT[best] / this.ringDur[best]) best = i;
    }
    const m = this.rings[best];
    m.visible = true;
    m.position.set(x, 0.08, z);
    (m.material as THREE.MeshBasicMaterial).color.setHex(color).multiplyScalar(1.2);
    this.ringT[best] = 0;
    this.ringDur[best] = duration;
    this.ringMax[best] = maxRadius;
  }

  update(dt: number): void {
    let i = 0;
    while (i < this.alive) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        const last = --this.alive;
        if (i !== last) this.copy(last, i);
        continue;
      }
      this.vy[i] -= this.grav[i] * dt;
      const drag = Math.exp(-dt * 2.2);
      this.vx[i] *= drag;
      this.vz[i] *= drag;
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;
      if (this.py[i] < 0.05) {
        this.py[i] = 0.05;
        this.vy[i] *= -0.35;
      }
      const k = this.life[i] / this.maxLife[i];
      const s = this.size[i] * (0.3 + 0.7 * k);
      this.m4.makeScale(s, s, s);
      this.m4.setPosition(this.px[i], this.py[i], this.pz[i]);
      this.mesh.setMatrixAt(i, this.m4);
      this.col.setRGB(this.cr[i] * k, this.cg[i] * k, this.cb[i] * k);
      this.mesh.setColorAt(i, this.col);
      i++;
    }
    this.mesh.count = this.alive;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;

    for (let r = 0; r < RING_CAP; r++) {
      const m = this.rings[r];
      if (!m.visible) continue;
      this.ringT[r] += dt;
      const k = this.ringT[r] / this.ringDur[r];
      if (k >= 1) {
        m.visible = false;
        continue;
      }
      const e = 1 - (1 - k) * (1 - k);
      const rad = 0.3 + e * this.ringMax[r];
      m.scale.set(rad, 1, rad);
      (m.material as THREE.MeshBasicMaterial).opacity = 1 - k;
    }

    for (let w = 0; w < WALL_CAP; w++) {
      const m = this.walls[w];
      if (!m.visible) continue;
      this.wallT[w] += dt;
      const k = this.wallT[w] / this.wallDur[w];
      if (k >= 1) {
        m.visible = false;
        continue;
      }
      const e = 1 - (1 - k) * (1 - k) * (1 - k);
      const rad = 0.5 + e * this.wallMax[w];
      m.scale.set(rad, this.wallH[w] * (1 - k * 0.6), rad);
      (m.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.55;
    }

    for (let i = 0; i < STAR_CAP; i++) {
      const s = this.stars[i];
      if (!s.visible) continue;
      this.starT[i] += dt;
      const k = this.starT[i] / STAR_TIME;
      if (k >= 1) {
        s.visible = false;
        continue;
      }
      // pop in fast, shrink out: a crisp glint, not a blinding sphere
      const sc = 1.3 * (k < 0.2 ? k / 0.2 : 1 - (k - 0.2) / 0.8);
      s.scale.set(sc, sc, sc);
      s.material.opacity = 1 - k * 0.5;
    }

    for (let p = 0; p < PILLAR_CAP; p++) {
      const m = this.pillars[p];
      if (!m.visible) continue;
      this.pillarT[p] += dt;
      const k = this.pillarT[p] / this.pillarDur[p];
      if (k >= 1) {
        m.visible = false;
        continue;
      }
      const grow = Math.min(1, k * 6);
      m.scale.set(1 - k * 0.7, grow, 1 - k * 0.7);
      (m.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.7;
    }
  }

  private copy(from: number, to: number): void {
    this.px[to] = this.px[from];
    this.py[to] = this.py[from];
    this.pz[to] = this.pz[from];
    this.vx[to] = this.vx[from];
    this.vy[to] = this.vy[from];
    this.vz[to] = this.vz[from];
    this.life[to] = this.life[from];
    this.maxLife[to] = this.maxLife[from];
    this.size[to] = this.size[from];
    this.cr[to] = this.cr[from];
    this.cg[to] = this.cg[from];
    this.cb[to] = this.cb[from];
    this.grav[to] = this.grav[from];
  }

  clear(): void {
    this.alive = 0;
    this.mesh.count = 0;
    for (const r of this.rings) r.visible = false;
    for (const w of this.walls) w.visible = false;
    for (const p of this.pillars) p.visible = false;
    this.cueN = 0;
    this.cues.count = 0;
  }
}
