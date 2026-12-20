import * as THREE from 'three';
import type { EnemyKind, GameStateStore } from '../state/GameStateStore';
import type { CityBuilder } from '../world/CityBuilder';
import type { SoundEngine } from '../audio/SoundEngine';

interface WyvernInstance {
  id: string;
  kind: EnemyKind; // 'air' = Sky Glider Wyvern, 'ground' = Swoop Dive Wyvern
  root: THREE.Group;
  leftWingPivot: THREE.Group;
  rightWingPivot: THREE.Group;
  tailPivot: THREE.Group;
  scaleMeshes: THREE.Mesh[];
  baseScaleMat: THREE.MeshStandardMaterial;
  flashTimer: number;
  fireCooldown: number;
  diveState: 'patrol' | 'diving' | 'pullup';
  diveTimer: number;
  diveTarget: THREE.Vector3;
  wingPhase: number;
  orbitAngle: number;
  orbitRadius: number;
  altitude: number;
  speed: number;
}

interface WyvernFireball {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  age: number;
  damage: number;
}

interface AshEmberBurst {
  points: THREE.Points;
  velocities: Float32Array;
  age: number;
  maxAge: number;
}

const MAX_SWOOP_WYVERNS = 3;
const MAX_SKY_WYVERNS = 4;
const BURST_PARTICLES = 24;

/**
 * Western Fantasy Wyverns circling and gliding between the Meteora rock pillars:
 * - Sky Wyverns (Slate-Steel): soar high between pillars, bank smoothly, and spit fireballs.
 * - Swoop Wyverns (Russet-Bronze): patrol lower around stone bridges & perform diving swoop attacks!
 * - All geometries and procedural scale/leather materials are shared across instances for 60FPS & zero leaks.
 */
export class EnemyManager {
  private readonly scene: THREE.Scene;
  private readonly store: GameStateStore;
  private readonly city: CityBuilder;
  private readonly sound: SoundEngine;

  private readonly rootGroup = new THREE.Group();
  private readonly wyverns = new Map<string, WyvernInstance>();
  private readonly fireballs: WyvernFireball[] = [];
  private readonly bursts: AshEmberBurst[] = [];

  private nextEnemySeq = 1;
  private spawnTimer = 1.0;

  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly disposableTextures: THREE.Texture[] = [];

  private readonly slateScaleMat: THREE.MeshStandardMaterial;
  private readonly russetScaleMat: THREE.MeshStandardMaterial;
  private readonly wingMembraneMat: THREE.MeshStandardMaterial;
  private readonly hornBoneMat: THREE.MeshStandardMaterial;
  private readonly eyeAmberMat: THREE.MeshStandardMaterial;
  private readonly hitFlashMat: THREE.MeshStandardMaterial;

  private readonly torsoGeo: THREE.BufferGeometry;
  private readonly neckGeo: THREE.BufferGeometry;
  private readonly headGeo: THREE.BufferGeometry;
  private readonly jawGeo: THREE.BufferGeometry;
  private readonly hornGeo: THREE.BufferGeometry;
  private readonly eyeGeo: THREE.BufferGeometry;
  private readonly tailGeo: THREE.BufferGeometry;
  private readonly wingMembraneGeo: THREE.BufferGeometry;
  private readonly wingSparGeo: THREE.BufferGeometry;
  private readonly clawGeo: THREE.BufferGeometry;

  private readonly fireballGeo: THREE.BufferGeometry;
  private readonly fireballMat: THREE.MeshStandardMaterial;
  private readonly emberTex: THREE.CanvasTexture;

  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();

  constructor(
    scene: THREE.Scene,
    store: GameStateStore,
    city: CityBuilder,
    sound: SoundEngine
  ) {
    this.scene = scene;
    this.store = store;
    this.city = city;
    this.sound = sound;
    this.scene.add(this.rootGroup);

    const slateMaps = this.generateWyvernScaleMaps('#4c5864', '#29313a');
    const russetMaps = this.generateWyvernScaleMaps('#6b4232', '#3a221a');

    this.slateScaleMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: slateMaps.color,
        bumpMap: slateMaps.bump,
        bumpScale: 0.25,
        roughness: 0.72,
        metalness: 0.16
      })
    );
    this.russetScaleMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: russetMaps.color,
        bumpMap: russetMaps.bump,
        bumpScale: 0.25,
        roughness: 0.74,
        metalness: 0.14
      })
    );
    this.wingMembraneMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b2f2a,
        roughness: 0.85,
        metalness: 0.05,
        side: THREE.DoubleSide
      })
    );
    this.hornBoneMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc2b294,
        roughness: 0.65,
        metalness: 0.08
      })
    );
    this.eyeAmberMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffc84a,
        emissive: new THREE.Color(0xff9624),
        emissiveIntensity: 1.25
      })
    );
    this.hitFlashMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffe4c4,
        emissive: new THREE.Color(0xff9b4a),
        emissiveIntensity: 0.9,
        roughness: 0.4
      })
    );

    // Shared Wyvern geometries
    this.torsoGeo = this.trackGeo(new THREE.SphereGeometry(1.05, 10, 8));
    this.torsoGeo.scale(0.85, 0.78, 1.85);
    this.neckGeo = this.trackGeo(new THREE.CylinderGeometry(0.36, 0.56, 2.0, 7));
    this.neckGeo.rotateX(Math.PI / 2 - 0.28);
    this.headGeo = this.trackGeo(new THREE.ConeGeometry(0.55, 1.65, 6));
    this.headGeo.rotateX(Math.PI / 2);
    this.jawGeo = this.trackGeo(new THREE.BoxGeometry(0.55, 0.22, 1.05));
    this.hornGeo = this.trackGeo(new THREE.ConeGeometry(0.12, 1.0, 5));
    this.eyeGeo = this.trackGeo(new THREE.SphereGeometry(0.14, 6, 6));
    this.tailGeo = this.trackGeo(new THREE.ConeGeometry(0.42, 4.8, 6));
    this.tailGeo.rotateX(-Math.PI / 2);
    this.wingSparGeo = this.trackGeo(new THREE.CylinderGeometry(0.1, 0.16, 4.6, 5));
    this.wingSparGeo.rotateZ(Math.PI / 2);
    this.clawGeo = this.trackGeo(new THREE.ConeGeometry(0.12, 0.8, 5));

    // Bat-like scalloped Western Wyvern wing membrane
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0.55);
    wingShape.lineTo(4.6, 0.95);
    wingShape.lineTo(5.6, -0.45);
    wingShape.quadraticCurveTo(3.8, -0.35, 3.3, -1.65);
    wingShape.quadraticCurveTo(2.0, -0.85, 1.4, -1.75);
    wingShape.quadraticCurveTo(0.6, -0.95, 0, -1.1);
    wingShape.closePath();
    const wGeo = new THREE.ShapeGeometry(wingShape, 4);
    wGeo.rotateX(-Math.PI / 2);
    this.wingMembraneGeo = this.trackGeo(wGeo);

    this.fireballGeo = this.trackGeo(new THREE.SphereGeometry(0.42, 8, 6));
    this.fireballMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xff6b24,
        emissive: new THREE.Color(0xff5218),
        emissiveIntensity: 1.45,
        roughness: 0.25
      })
    );
    this.emberTex = this.createEmberTexture();
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.disposableGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.disposableMaterials.push(mat);
    return mat;
  }

  private trackTex<T extends THREE.Texture>(tex: T): T {
    this.disposableTextures.push(tex);
    return tex;
  }

  private generateWyvernScaleMaps(
    lightHex: string,
    darkHex: string
  ): { color: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
    const s = 128;
    const colC = document.createElement('canvas');
    const bC = document.createElement('canvas');
    colC.width = bC.width = s;
    colC.height = bC.height = s;
    const cCtx = colC.getContext('2d')!;
    const bCtx = bC.getContext('2d')!;

    cCtx.fillStyle = darkHex;
    cCtx.fillRect(0, 0, s, s);
    bCtx.fillStyle = '#202020';
    bCtx.fillRect(0, 0, s, s);

    const step = 16;
    for (let row = -1; row <= 9; row++) {
      const ox = (row % 2) * 8;
      for (let col = -1; col <= 9; col++) {
        const cx = col * step + ox;
        const cy = row * step;
        cCtx.beginPath();
        cCtx.arc(cx, cy, 10, 0, Math.PI * 2);
        const cg = cCtx.createRadialGradient(cx, cy, 1, cx, cy, 10);
        cg.addColorStop(0, lightHex);
        cg.addColorStop(1, darkHex);
        cCtx.fillStyle = cg;
        cCtx.fill();

        bCtx.beginPath();
        bCtx.arc(cx, cy, 10, 0, Math.PI * 2);
        bCtx.fillStyle = '#d0d0d0';
        bCtx.fill();
        bCtx.strokeStyle = '#141414';
        bCtx.lineWidth = 2;
        bCtx.stroke();
      }
    }

    const color = this.trackTex(new THREE.CanvasTexture(colC));
    color.wrapS = color.wrapT = THREE.RepeatWrapping;
    color.repeat.set(2, 2);
    color.colorSpace = THREE.SRGBColorSpace;
    const bump = this.trackTex(new THREE.CanvasTexture(bC));
    bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
    bump.repeat.set(2, 2);
    return { color, bump };
  }

  private createEmberTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 28);
    g.addColorStop(0, 'rgba(255, 225, 165, 1)');
    g.addColorStop(0.45, 'rgba(220, 95, 35, 0.72)');
    g.addColorStop(1, 'rgba(55, 45, 42, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = this.trackTex(new THREE.CanvasTexture(c));
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  public getShootableRoot(): THREE.Object3D {
    return this.rootGroup;
  }

  public reset(): void {
    for (const w of this.wyverns.values()) {
      this.rootGroup.remove(w.root);
    }
    this.wyverns.clear();
    for (const f of this.fireballs) {
      this.scene.remove(f.mesh);
    }
    this.fireballs.length = 0;
    for (const b of this.bursts) {
      this.scene.remove(b.points);
      b.points.geometry.dispose();
      (b.points.material as THREE.Material).dispose();
    }
    this.bursts.length = 0;
    this.spawnTimer = 0.8;
  }

  public damageEnemy(id: string, damage: number): void {
    const inst = this.wyverns.get(id);
    if (!inst) return;

    const result = this.store.damageEnemy(id, damage);
    inst.flashTimer = 0.1;
    for (const m of inst.scaleMeshes) {
      m.material = this.hitFlashMat;
    }
    this.sound.playHit(false);

    if (result.killed) {
      this.spawnAshBurst(inst.root.position);
      this.sound.playExplosion();
      this.rootGroup.remove(inst.root);
      this.wyverns.delete(id);
    }
  }

  public applyAreaDamage(center: THREE.Vector3, radius: number, maxDamage: number): void {
    const ids = Array.from(this.wyverns.keys());
    for (const id of ids) {
      const inst = this.wyverns.get(id);
      if (!inst) continue;
      const dist = inst.root.position.distanceTo(center);
      if (dist <= radius + 2.5) {
        const falloff = 1 - (dist / (radius + 2.5)) * 0.55;
        this.damageEnemy(id, maxDamage * falloff);
      }
    }
  }

  public update(dt: number, playerPos: THREE.Vector3): void {
    this.updateBursts(dt);
    if (this.store.getPhase() !== 'playing') return;

    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      let swoopCount = 0;
      let skyCount = 0;
      for (const w of this.wyverns.values()) {
        if (w.kind === 'ground') swoopCount++;
        else skyCount++;
      }
      if (skyCount < MAX_SKY_WYVERNS) {
        this.spawnWyvern('air', playerPos);
        this.spawnTimer = 2.6;
      } else if (swoopCount < MAX_SWOOP_WYVERNS) {
        this.spawnWyvern('ground', playerPos);
        this.spawnTimer = 2.8;
      } else {
        this.spawnTimer = 2.0;
      }
    }

    const colliders = this.city.getColliders();

    for (const w of this.wyverns.values()) {
      if (w.flashTimer > 0) {
        w.flashTimer -= dt;
        if (w.flashTimer <= 0) {
          for (const m of w.scaleMeshes) {
            m.material = w.baseScaleMat;
          }
        }
      }

      const pos = w.root.position;
      const flapRate = w.diveState === 'diving' ? 3.0 : 7.8;
      w.wingPhase += dt * flapRate;

      // Natural flapping vs gliding wing motion
      const flapAngle =
        w.diveState === 'diving'
          ? 0.25 + Math.sin(w.wingPhase) * 0.14 // tucked wings during dive!
          : Math.sin(w.wingPhase) * 0.62;
      w.leftWingPivot.rotation.z = -flapAngle;
      w.rightWingPivot.rotation.z = flapAngle;
      w.tailPivot.rotation.y = Math.sin(w.wingPhase * 0.7) * 0.22;

      if (w.kind === 'ground' && w.diveState !== 'patrol') {
        // Swooping Dive Attack (急降下)
        if (w.diveState === 'diving') {
          const toTarget = this.tmpVecA.subVectors(w.diveTarget, pos);
          const dist = toTarget.length();
          if (dist < 4.5 || pos.y < playerPos.y + 1.5) {
            // Check swoop claw strike on player
            if (pos.distanceTo(playerPos) < 5.5) {
              this.store.damagePlayer(13);
              this.sound.playPlayerHit();
            }
            w.diveState = 'pullup';
            w.diveTimer = 2.0;
          } else {
            toTarget.normalize();
            pos.addScaledVector(toTarget, w.speed * 1.75 * dt);
            this.tmpVecB.copy(pos).addScaledVector(toTarget, 6);
            w.root.lookAt(this.tmpVecB);
          }
        } else {
          // Pull up gracefully back toward patrol sky
          w.diveTimer -= dt;
          const upDir = this.tmpVecA.set(Math.cos(w.orbitAngle), 0.75, Math.sin(w.orbitAngle)).normalize();
          pos.addScaledVector(upDir, w.speed * 1.3 * dt);
          this.tmpVecB.copy(pos).addScaledVector(upDir, 6);
          w.root.lookAt(this.tmpVecB);
          if (w.diveTimer <= 0 || pos.y >= w.altitude) {
            w.diveState = 'patrol';
            w.diveTimer = 4.5 + Math.random() * 3.0;
          }
        }
      } else {
        // Circling & gliding gracefully around the Meteora rock pillars
        w.orbitAngle += dt * (w.speed / Math.max(28, w.orbitRadius));
        const tx = playerPos.x * 0.35 + Math.cos(w.orbitAngle) * w.orbitRadius;
        const tz = playerPos.z * 0.35 + Math.sin(w.orbitAngle) * w.orbitRadius;
        const ty = w.altitude + Math.sin(w.wingPhase * 0.35) * 4.2;

        const delta = this.tmpVecA.set(tx - pos.x, ty - pos.y, tz - pos.z);
        if (delta.lengthSq() > 0.4) {
          delta.normalize();
          const nx = pos.x + delta.x * w.speed * dt;
          const ny = pos.y + delta.y * w.speed * dt;
          const nz = pos.z + delta.z * w.speed * dt;
          if (!this.isInsideRock(nx, ny, nz, colliders, 2.2)) {
            pos.set(nx, ny, nz);
          } else {
            pos.y = Math.min(82, pos.y + w.speed * dt);
          }
          this.tmpVecB.copy(pos).addScaledVector(delta, 8);
          w.root.lookAt(this.tmpVecB);
        }

        // Swoop wyverns initiate dive attacks periodically
        if (w.kind === 'ground') {
          w.diveTimer -= dt;
          const distToPlayer = pos.distanceTo(playerPos);
          if (w.diveTimer <= 0 && distToPlayer > 18 && distToPlayer < 85) {
            w.diveState = 'diving';
            w.diveTarget.copy(playerPos).add(new THREE.Vector3(0, 1.2, 0));
          }
        }
      }

      // Spit fireball at player
      w.fireCooldown -= dt;
      const distPlayer = pos.distanceTo(playerPos);
      if (w.fireCooldown <= 0 && distPlayer < 130 && w.diveState === 'patrol') {
        this.fireFireball(pos, playerPos);
        w.fireCooldown = 2.6 + Math.random() * 1.4;
      }

      this.store.updateEnemyPosition(w.id, pos);
    }

    this.updateFireballs(dt, playerPos, colliders);
  }

  private spawnWyvern(kind: EnemyKind, playerPos: THREE.Vector3): void {
    const id = `wyvern-${this.nextEnemySeq++}`;
    const isSky = kind === 'air';
    const scaleMat = isSky ? this.slateScaleMat : this.russetScaleMat;

    const angle = Math.random() * Math.PI * 2;
    const dist = 46 + Math.random() * 58;
    const spawnPos = new THREE.Vector3(
      THREE.MathUtils.clamp(playerPos.x + Math.cos(angle) * dist, -145, 145),
      isSky ? 24 + Math.random() * 34 : 18 + Math.random() * 18,
      THREE.MathUtils.clamp(playerPos.z + Math.sin(angle) * dist, -145, 145)
    );

    const root = new THREE.Group();
    root.position.copy(spawnPos);
    const scaleMeshes: THREE.Mesh[] = [];

    const torso = new THREE.Mesh(this.torsoGeo, scaleMat);
    const neck = new THREE.Mesh(this.neckGeo, scaleMat);
    neck.position.set(0, 0.52, 1.9);
    const head = new THREE.Mesh(this.headGeo, scaleMat);
    head.position.set(0, 0.85, 3.1);
    const jaw = new THREE.Mesh(this.jawGeo, scaleMat);
    jaw.position.set(0, 0.56, 3.05);
    jaw.rotation.x = 0.18;
    scaleMeshes.push(torso, neck, head, jaw);

    for (const side of [-1, 1]) {
      const horn = new THREE.Mesh(this.hornGeo, this.hornBoneMat);
      horn.position.set(side * 0.34, 1.25, 2.35);
      horn.rotation.set(-0.7, 0, -side * 0.25);
      const eye = new THREE.Mesh(this.eyeGeo, this.eyeAmberMat);
      eye.position.set(side * 0.36, 0.96, 3.15);
      const claw = new THREE.Mesh(this.clawGeo, this.hornBoneMat);
      claw.position.set(side * 0.65, -0.9, -0.3);
      claw.rotation.x = 2.4;
      root.add(horn, eye, claw);
    }

    // Articulated Tail
    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0, -1.7);
    const tail = new THREE.Mesh(this.tailGeo, scaleMat);
    tail.position.z = -2.2;
    scaleMeshes.push(tail);
    tailPivot.add(tail);

    // Articulated Flapping Bat-like Wings
    const leftWingPivot = new THREE.Group();
    leftWingPivot.position.set(-0.7, 0.35, 0.3);
    const lMem = new THREE.Mesh(this.wingMembraneGeo, this.wingMembraneMat);
    lMem.scale.x = -1;
    const lSpar = new THREE.Mesh(this.wingSparGeo, scaleMat);
    lSpar.position.set(-2.3, 0.08, 0.55);
    scaleMeshes.push(lSpar);
    leftWingPivot.add(lMem, lSpar);

    const rightWingPivot = new THREE.Group();
    rightWingPivot.position.set(0.7, 0.35, 0.3);
    const rMem = new THREE.Mesh(this.wingMembraneGeo, this.wingMembraneMat);
    const rSpar = new THREE.Mesh(this.wingSparGeo, scaleMat);
    rSpar.position.set(2.3, 0.08, 0.55);
    scaleMeshes.push(rSpar);
    rightWingPivot.add(rMem, rSpar);

    root.add(torso, neck, head, jaw, tailPivot, leftWingPivot, rightWingPivot);
    root.traverse((obj) => {
      obj.userData.enemyId = id;
    });

    const maxHp = isSky ? 95 : 115;
    this.store.registerEnemy({
      id,
      kind,
      hp: maxHp,
      maxHp,
      position: { x: spawnPos.x, y: spawnPos.y, z: spawnPos.z },
      alive: true
    });

    this.rootGroup.add(root);
    this.wyverns.set(id, {
      id,
      kind,
      root,
      leftWingPivot,
      rightWingPivot,
      tailPivot,
      scaleMeshes,
      baseScaleMat: scaleMat,
      flashTimer: 0,
      fireCooldown: 2.0 + Math.random() * 1.4,
      diveState: 'patrol',
      diveTimer: 4.0 + Math.random() * 3.0,
      diveTarget: new THREE.Vector3(),
      wingPhase: Math.random() * Math.PI * 2,
      orbitAngle: Math.atan2(spawnPos.z, spawnPos.x),
      orbitRadius: 38 + Math.random() * 52,
      altitude: spawnPos.y,
      speed: isSky ? 17.5 : 15.5
    });
  }

  private fireFireball(origin: THREE.Vector3, playerPos: THREE.Vector3): void {
    const dir = new THREE.Vector3().subVectors(playerPos, origin);
    dir.x += (Math.random() - 0.5) * 2.4;
    dir.y += (Math.random() - 0.5) * 1.4;
    dir.z += (Math.random() - 0.5) * 2.4;
    dir.normalize();

    const mesh = new THREE.Mesh(this.fireballGeo, this.fireballMat);
    mesh.position.copy(origin);
    this.scene.add(mesh);

    this.fireballs.push({
      mesh,
      velocity: dir.multiplyScalar(39),
      age: 0,
      damage: 10
    });
  }

  private updateFireballs(
    dt: number,
    playerPos: THREE.Vector3,
    colliders: readonly THREE.Box3[]
  ): void {
    for (let i = this.fireballs.length - 1; i >= 0; i--) {
      const f = this.fireballs[i];
      f.age += dt;
      f.mesh.position.addScaledVector(f.velocity, dt);

      const hitPlayer = f.mesh.position.distanceTo(playerPos) < 1.45;
      const hitWorld =
        f.mesh.position.y < -35 ||
        f.age > 4.8 ||
        this.isInsideRock(f.mesh.position.x, f.mesh.position.y, f.mesh.position.z, colliders, 0.25);

      if (hitPlayer) {
        this.store.damagePlayer(f.damage);
        this.sound.playPlayerHit();
        this.scene.remove(f.mesh);
        this.fireballs.splice(i, 1);
      } else if (hitWorld) {
        this.scene.remove(f.mesh);
        this.fireballs.splice(i, 1);
      }
    }
  }

  private spawnAshBurst(center: THREE.Vector3): void {
    const positions = new Float32Array(BURST_PARTICLES * 3);
    const velocities = new Float32Array(BURST_PARTICLES * 3);
    for (let i = 0; i < BURST_PARTICLES; i++) {
      positions[i * 3] = center.x + (Math.random() - 0.5) * 2.2;
      positions[i * 3 + 1] = center.y + (Math.random() - 0.5) * 1.6;
      positions[i * 3 + 2] = center.z + (Math.random() - 0.5) * 2.2;
      const a = Math.random() * Math.PI * 2;
      const sp = 2.5 + Math.random() * 6.0;
      velocities[i * 3] = Math.cos(a) * sp;
      velocities[i * 3 + 1] = 2.2 + Math.random() * 5.0;
      velocities[i * 3 + 2] = Math.sin(a) * sp;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      size: 1.8,
      map: this.emberTex,
      transparent: true,
      opacity: 0.95,
      depthWrite: false
    });
    const points = new THREE.Points(geo, mat);
    this.scene.add(points);
    this.bursts.push({ points, velocities, age: 0, maxAge: 0.85 });
  }

  private updateBursts(dt: number): void {
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.age += dt;
      const t = b.age / b.maxAge;
      if (t >= 1) {
        this.scene.remove(b.points);
        b.points.geometry.dispose();
        (b.points.material as THREE.Material).dispose();
        this.bursts.splice(i, 1);
      } else {
        const pos = b.points.geometry.attributes.position as THREE.BufferAttribute;
        const arr = pos.array as Float32Array;
        for (let p = 0; p < BURST_PARTICLES; p++) {
          arr[p * 3] += b.velocities[p * 3] * dt;
          arr[p * 3 + 1] += b.velocities[p * 3 + 1] * dt;
          arr[p * 3 + 2] += b.velocities[p * 3 + 2] * dt;
        }
        pos.needsUpdate = true;
        (b.points.material as THREE.PointsMaterial).opacity = (1 - t) * 0.95;
      }
    }
  }

  private isInsideRock(
    x: number,
    y: number,
    z: number,
    colliders: readonly THREE.Box3[],
    pad: number
  ): boolean {
    for (let i = 0; i < colliders.length; i++) {
      const b = colliders[i];
      if (
        x >= b.min.x - pad &&
        x <= b.max.x + pad &&
        y >= b.min.y - pad &&
        y <= b.max.y + pad &&
        z >= b.min.z - pad &&
        z <= b.max.z + pad
      ) {
        return true;
      }
    }
    return false;
  }

  public dispose(): void {
    this.reset();
    this.scene.remove(this.rootGroup);
    for (const g of this.disposableGeometries) g.dispose();
    for (const m of this.disposableMaterials) m.dispose();
    for (const t of this.disposableTextures) t.dispose();
    this.disposableGeometries.length = 0;
    this.disposableMaterials.length = 0;
    this.disposableTextures.length = 0;
  }
}
