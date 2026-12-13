import * as THREE from 'three';

const CAP = 900;
const RING_CAP = 10;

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
    intensity = 2.2,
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
      this.cr[i] = this.tmpColor.r * 3;
      this.cg[i] = this.tmpColor.g * 3;
      this.cb[i] = this.tmpColor.b * 3;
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
    (m.material as THREE.MeshBasicMaterial).color.setHex(color).multiplyScalar(2);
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
  }
}
