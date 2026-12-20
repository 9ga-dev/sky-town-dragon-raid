import * as THREE from 'three';
import type { GameStateStore } from '../state/GameStateStore';
import type { SoundEngine } from '../audio/SoundEngine';

interface WeakPointVisual {
  id: string;
  group: THREE.Group;
  coreMaterials: THREE.MeshStandardMaterial[];
  baseEmissive: number;
  flashTimer: number;
  destroyed: boolean;
}

interface DragonBreathFireball {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  age: number;
  damage: number;
}

interface StormLightningStrike {
  center: THREE.Vector3;
  radius: number;
  outerRing: THREE.Mesh;
  innerRing: THREE.Mesh;
  boltMesh: THREE.Mesh | null;
  age: number;
  strikeDelay: number;
  struck: boolean;
  postStrikeAge: number;
}

interface BossExplosion {
  mesh: THREE.Mesh;
  age: number;
  maxAge: number;
}

/**
 * Raid Boss: 天空の古龍 (Western Ancient Dragon)
 * - Sculpted European Ancient Dragon with weathered stone-and-aged-bronze reptilian scales
 *   (Canvas Color + Sobel Normal + Roughness maps), massive 52m articulated flapping wings
 *   (inner wing arm + lagging outer wingtip + scalloped dark leather membranes), long neck,
 *   horned roaring head, 4 clawed limbs, and 7-segment whipping spiked tail.
 * - Weak Points (2x CRIT + Breakable):
 *   1) Twin Ancient Horns on head ('horn-left', 'horn-right')
 *   2) Glowing Molten Chest Core ('core-chest') exposed between cracked bronze chest ribs!
 * - Attacks: Dragon Flame Breath Volley & Ground Storm Lightning Telegraph Circles.
 */
export class DragonBoss {
  private readonly scene: THREE.Scene;
  private readonly store: GameStateStore;
  private readonly sound: SoundEngine;

  private readonly bossRoot = new THREE.Group();
  private readonly bodyRig = new THREE.Group();
  private readonly leftWingInner = new THREE.Group();
  private readonly leftWingOuter = new THREE.Group();
  private readonly rightWingInner = new THREE.Group();
  private readonly rightWingOuter = new THREE.Group();
  private readonly neckPivot = new THREE.Group();
  private readonly headGroup = new THREE.Group();
  private readonly jawPivot = new THREE.Group();
  private readonly tailSegments: THREE.Group[] = [];

  private readonly weakPoints = new Map<string, WeakPointVisual>();
  private readonly fireballs: DragonBreathFireball[] = [];
  private readonly lightnings: StormLightningStrike[] = [];
  private readonly explosions: BossExplosion[] = [];

  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly disposableTextures: THREE.Texture[] = [];

  private active = false;
  private flightTime = 0;
  private wingPhase = 0;
  private breathTimer = 3.2;
  private lightningTimer = 5.4;
  private bodyFlashTimer = 0;

  private readonly scaleMat: THREE.MeshStandardMaterial;
  private readonly bellyMat: THREE.MeshStandardMaterial;
  private readonly wingMembraneMat: THREE.MeshStandardMaterial;
  private readonly hornMatBase: THREE.MeshStandardMaterial;
  private readonly fangMat: THREE.MeshStandardMaterial;
  private readonly eyeMat: THREE.MeshStandardMaterial;
  private readonly breathGeo: THREE.BufferGeometry;
  private readonly breathMat: THREE.MeshStandardMaterial;
  private readonly explosionGeo: THREE.BufferGeometry;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpNextPos = new THREE.Vector3();

  constructor(scene: THREE.Scene, store: GameStateStore, sound: SoundEngine) {
    this.scene = scene;
    this.store = store;
    this.sound = sound;

    // 1. Procedural Weathered Stone & Aged Bronze Ancient Dragon Scale Textures
    const { colorMap, normalMap, roughnessMap } = this.generateAncientBronzeScaleMaps();
    this.disposableTextures.push(colorMap, normalMap, roughnessMap);

    this.scaleMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: colorMap,
        normalMap,
        normalScale: new THREE.Vector2(1.4, 1.4),
        roughnessMap,
        roughness: 0.66,
        metalness: 0.42,
        emissive: new THREE.Color(0x000000),
        emissiveIntensity: 0
      })
    );

    this.bellyMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x62533e,
        roughness: 0.72,
        metalness: 0.34
      })
    );

    this.wingMembraneMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x2d2420,
        roughness: 0.84,
        metalness: 0.08,
        side: THREE.DoubleSide
      })
    );

    this.hornMatBase = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x9b8c74,
        roughness: 0.56,
        metalness: 0.24
      })
    );

    this.fangMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xeae2d0,
        roughness: 0.34,
        metalness: 0.08
      })
    );

    this.eyeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffd268,
        emissive: new THREE.Color(0xff8c1a),
        emissiveIntensity: 1.5
      })
    );

    this.breathGeo = this.trackGeo(new THREE.SphereGeometry(1.35, 10, 8));
    this.breathMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xff6b22,
        emissive: new THREE.Color(0xff4a12),
        emissiveIntensity: 1.55,
        roughness: 0.2
      })
    );
    this.explosionGeo = this.trackGeo(new THREE.IcosahedronGeometry(1, 1));

    this.buildWesternAncientDragon();
    this.bossRoot.add(this.bodyRig);
    this.bossRoot.visible = false;
    this.scene.add(this.bossRoot);
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.disposableGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.disposableMaterials.push(mat);
    return mat;
  }

  public getShootableRoot(): THREE.Object3D {
    return this.bossRoot;
  }

  public isActive(): boolean {
    return this.active;
  }

  /**
   * Generates weathered stone & antique oxidized bronze reptilian dragon scale maps.
   */
  private generateAncientBronzeScaleMaps(): {
    colorMap: THREE.CanvasTexture;
    normalMap: THREE.CanvasTexture;
    roughnessMap: THREE.CanvasTexture;
  } {
    const s = 512;
    const colC = document.createElement('canvas');
    const hC = document.createElement('canvas');
    const rC = document.createElement('canvas');
    colC.width = hC.width = rC.width = s;
    colC.height = hC.height = rC.height = s;
    const cCtx = colC.getContext('2d')!;
    const hCtx = hC.getContext('2d')!;
    const rCtx = rC.getContext('2d')!;

    cCtx.fillStyle = '#24211e';
    cCtx.fillRect(0, 0, s, s);
    hCtx.fillStyle = '#181818';
    hCtx.fillRect(0, 0, s, s);
    rCtx.fillStyle = '#dcdcdc';
    rCtx.fillRect(0, 0, s, s);

    const cols = 10;
    const rows = 10;
    const cw = s / cols;
    const rh = s / rows;
    const rad = cw * 0.64;

    for (let row = -1; row <= rows + 1; row++) {
      const ox = (row % 2) * (cw * 0.5);
      for (let col = -1; col <= cols + 1; col++) {
        const cx = col * cw + ox;
        const cy = row * rh;
        const variant = (row * 5 + col * 3) % 4;
        const centerHex =
          variant === 0
            ? '#594e3f' // aged bronze
            : variant === 1
              ? '#45433e' // weathered basalt rock
              : variant === 2
                ? '#4c524a' // oxidized verdigris slate
                : '#645440'; // burnished antique iron-bronze
        const edgeHex = '#2a2622';

        cCtx.beginPath();
        cCtx.arc(cx, cy, rad, 0, Math.PI * 2);
        const cg = cCtx.createRadialGradient(cx, cy - rad * 0.15, rad * 0.1, cx, cy, rad);
        cg.addColorStop(0, centerHex);
        cg.addColorStop(0.75, '#35312c');
        cg.addColorStop(1, edgeHex);
        cCtx.fillStyle = cg;
        cCtx.fill();
        cCtx.strokeStyle = 'rgba(12, 10, 8, 0.85)';
        cCtx.lineWidth = 3;
        cCtx.stroke();

        hCtx.beginPath();
        hCtx.arc(cx, cy, rad, 0, Math.PI * 2);
        const hg = hCtx.createRadialGradient(cx, cy, rad * 0.08, cx, cy, rad);
        hg.addColorStop(0, '#f0f0f0');
        hg.addColorStop(0.7, '#909090');
        hg.addColorStop(1, '#141414');
        hCtx.fillStyle = hg;
        hCtx.fill();

        rCtx.beginPath();
        rCtx.arc(cx, cy, rad, 0, Math.PI * 2);
        const rg = rCtx.createRadialGradient(cx, cy, rad * 0.1, cx, cy, rad);
        rg.addColorStop(0, '#626262'); // semi-burnished bronze ridge
        rg.addColorStop(0.8, '#b5b5b5');
        rg.addColorStop(1, '#e6e6e6');
        rCtx.fillStyle = rg;
        rCtx.fill();
      }
    }

    // Sobel normal map from height canvas
    const src = hCtx.getImageData(0, 0, s, s).data;
    const normC = document.createElement('canvas');
    normC.width = normC.height = s;
    const nCtx = normC.getContext('2d')!;
    const dst = nCtx.createImageData(s, s);
    const sample = (x: number, y: number): number =>
      src[((((y % s) + s) % s) * s + (((x % s) + s) % s)) * 4] / 255;

    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const dx =
          sample(x + 1, y - 1) + 2 * sample(x + 1, y) + sample(x + 1, y + 1) -
          (sample(x - 1, y - 1) + 2 * sample(x - 1, y) + sample(x - 1, y + 1));
        const dy =
          sample(x - 1, y + 1) + 2 * sample(x, y + 1) + sample(x + 1, y + 1) -
          (sample(x - 1, y - 1) + 2 * sample(x, y - 1) + sample(x + 1, y - 1));
        let nx = -dx * 2.1;
        let ny = -dy * 2.1;
        let nz = 1.0;
        const inv = 1 / Math.hypot(nx, ny, nz);
        nx *= inv;
        ny *= inv;
        nz *= inv;
        const i = (y * s + x) * 4;
        dst.data[i] = Math.round((nx * 0.5 + 0.5) * 255);
        dst.data[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        dst.data[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        dst.data[i + 3] = 255;
      }
    }
    nCtx.putImageData(dst, 0, 0);

    const wrap = (canvas: HTMLCanvasElement, isColor: boolean): THREE.CanvasTexture => {
      const tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(3, 3);
      if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    };

    return {
      colorMap: wrap(colC, true),
      normalMap: wrap(normC, false),
      roughnessMap: wrap(rC, false)
    };
  }

  private buildWesternAncientDragon(): void {
    // --- 1. MASSIVE ARMORED CHEST & TORSO ---
    const chest = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(4.4, 14, 10)), this.scaleMat);
    chest.scale.set(0.95, 0.92, 1.55);
    chest.position.set(0, 0, 1.2);

    const abdomen = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(2.6, 3.8, 10.5, 10)), this.scaleMat);
    abdomen.rotation.x = Math.PI / 2;
    abdomen.position.set(0, -0.35, -6.5);

    const bellyPlate = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(4.4, 1.6, 13.5)), this.bellyMat);
    bellyPlate.position.set(0, -3.2, -2.5);

    // Armored dorsal spine ridge plates along torso back
    const ridgeGeo = this.trackGeo(new THREE.ConeGeometry(0.75, 3.2, 4));
    for (let r = 0; r < 6; r++) {
      const spike = new THREE.Mesh(ridgeGeo, this.hornMatBase);
      spike.position.set(0, 3.9 - r * 0.25, 4.2 - r * 2.9);
      spike.rotation.x = -0.45;
      this.bodyRig.add(spike);
    }

    this.bodyRig.add(chest, abdomen, bellyPlate);

    // --- 2. WEAK POINT: GLOWING MOLTEN CHEST CORE (胸の核) ---
    this.buildChestCoreWeakPoint();

    // --- 3. LONG ARTICULATED NECK & FIERCE HORNED DRAGON HEAD ---
    this.neckPivot.position.set(0, 1.2, 6.4);
    const neckGeo = this.trackGeo(new THREE.CylinderGeometry(1.75, 2.75, 9.6, 10));
    neckGeo.rotateX(Math.PI / 2 - 0.16);
    const neckMesh = new THREE.Mesh(neckGeo, this.scaleMat);
    neckMesh.position.set(0, 1.1, 4.4);
    this.neckPivot.add(neckMesh);

    // Neck dorsal spikes
    for (let n = 0; n < 4; n++) {
      const sp = new THREE.Mesh(ridgeGeo, this.hornMatBase);
      sp.scale.setScalar(0.68);
      sp.position.set(0, 2.7 + n * 0.35, 1.6 + n * 2.1);
      sp.rotation.x = -0.5;
      this.neckPivot.add(sp);
    }

    // Dragon Head mounted at end of neck
    this.headGroup.position.set(0, 2.2, 9.4);
    const skull = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(3.8, 2.7, 5.2)), this.scaleMat);
    skull.position.set(0, 0.4, 1.6);
    const snout = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(1.05, 2.0, 4.8, 8)), this.scaleMat);
    snout.rotation.x = Math.PI / 2;
    snout.position.set(0, 0.2, 5.8);

    // Articulated roaring lower jaw + fangs
    this.jawPivot.position.set(0, -0.75, 1.2);
    this.jawPivot.rotation.x = 0.28;
    const jaw = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(2.6, 1.0, 6.2)), this.scaleMat);
    jaw.position.set(0, -0.35, 3.3);
    this.jawPivot.add(jaw);

    const fangGeo = this.trackGeo(new THREE.ConeGeometry(0.24, 1.35, 5));
    for (const side of [-1, 1]) {
      const uf = new THREE.Mesh(fangGeo, this.fangMat);
      uf.position.set(side * 1.05, -0.75, 6.8);
      uf.rotation.x = Math.PI;
      const lf = new THREE.Mesh(fangGeo, this.fangMat);
      lf.position.set(side * 0.85, 0.45, 5.6);
      this.headGroup.add(uf);
      this.jawPivot.add(lf);

      // Glowing Amber Dragon Eyes
      const eye = new THREE.Mesh(this.trackGeo(new THREE.OctahedronGeometry(0.5, 1)), this.eyeMat);
      eye.position.set(side * 1.9, 0.85, 3.0);
      this.headGroup.add(eye);
    }

    this.headGroup.add(skull, snout, this.jawPivot);
    this.neckPivot.add(this.headGroup);
    this.bodyRig.add(this.neckPivot);

    // --- 4. HUGE ARTICULATED FLAPPING WINGS (52m SPAN!) ---
    this.buildDragonWing(this.leftWingInner, this.leftWingOuter, -1);
    this.buildDragonWing(this.rightWingInner, this.rightWingOuter, 1);
    this.leftWingInner.position.set(-3.6, 2.4, 2.2);
    this.rightWingInner.position.set(3.6, 2.4, 2.2);
    this.bodyRig.add(this.leftWingInner, this.rightWingInner);

    // --- 5. FOUR HEAVY DRAGON LIMBS & CLAWS ---
    this.buildFourLimbs();

    // --- 6. 7-SEGMENT WHIPPING SPIKED TAIL ---
    let parentTail: THREE.Object3D = this.bodyRig;
    for (let i = 0; i < 7; i++) {
      const seg = new THREE.Group();
      seg.position.set(0, i === 0 ? -0.5 : 0, i === 0 ? -11.4 : -4.4);
      const r1 = THREE.MathUtils.lerp(2.2, 0.35, i / 7);
      const r2 = THREE.MathUtils.lerp(2.6, 0.55, i / 7);
      const segMesh = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(r1, r2, 4.9, 8)),
        this.scaleMat
      );
      segMesh.rotation.x = Math.PI / 2;
      segMesh.position.z = -2.2;
      seg.add(segMesh);

      const sp = new THREE.Mesh(ridgeGeo, this.hornMatBase);
      sp.scale.setScalar(THREE.MathUtils.lerp(0.65, 0.22, i / 6));
      sp.position.set(0, r2 + 0.5, -2.2);
      sp.rotation.x = -0.5;
      seg.add(sp);

      parentTail.add(seg);
      this.tailSegments.push(seg);
      parentTail = seg;
    }

    // Tag all body geometry for arrow raycasts BEFORE adding weak points
    this.bodyRig.traverse((obj) => {
      obj.userData.isBossBody = true;
    });

    // Attach Weak Points AFTER body tagging so weak-point flags take priority
    this.attachHornWeakPoint('horn-left', -1);
    this.attachHornWeakPoint('horn-right', 1);
  }

  private buildChestCoreWeakPoint(): void {
    const group = new THREE.Group();
    group.position.set(0, -2.8, 3.6);

    const coreMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffc66b,
        roughness: 0.18,
        metalness: 0.2,
        emissive: new THREE.Color(0xff5e18),
        emissiveIntensity: 1.55
      })
    );
    const core = new THREE.Mesh(this.trackGeo(new THREE.OctahedronGeometry(2.35, 1)), coreMat);
    core.scale.set(1.15, 0.9, 1.25);

    const ribRingMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x5c4c3a,
        roughness: 0.55,
        metalness: 0.65,
        emissive: new THREE.Color(0x9a2e0e),
        emissiveIntensity: 0.45
      })
    );
    const ribRing = new THREE.Mesh(
      this.trackGeo(new THREE.TorusGeometry(2.75, 0.32, 6, 16)),
      ribRingMat
    );
    ribRing.rotation.x = Math.PI / 2 - 0.35;

    group.add(core, ribRing);
    group.traverse((obj) => {
      obj.userData.isBossWeakPoint = true;
      obj.userData.weakPointId = 'core-chest';
    });

    this.bodyRig.add(group);
    this.weakPoints.set('core-chest', {
      id: 'core-chest',
      group,
      coreMaterials: [coreMat, ribRingMat],
      baseEmissive: 0xff5e18,
      flashTimer: 0,
      destroyed: false
    });
  }

  private attachHornWeakPoint(id: string, side: -1 | 1): void {
    const group = new THREE.Group();
    group.position.set(side * 1.45, 1.75, 0.2);

    const hornMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd9c292,
        roughness: 0.38,
        metalness: 0.45,
        emissive: new THREE.Color(0xd98428),
        emissiveIntensity: 0.85
      })
    );

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(side * 1.3, 2.2, -2.4),
      new THREE.Vector3(side * 2.5, 4.4, -5.6),
      new THREE.Vector3(side * 2.1, 6.4, -8.2)
    ]);
    const hornMesh = new THREE.Mesh(
      this.trackGeo(new THREE.TubeGeometry(curve, 14, 0.52, 7, false)),
      hornMat
    );
    const spike = new THREE.Mesh(this.trackGeo(new THREE.ConeGeometry(0.32, 2.6, 5)), hornMat);
    spike.position.set(side * 1.9, 3.6, -3.5);
    spike.rotation.set(-0.3, 0, -side * 0.5);

    group.add(hornMesh, spike);
    group.traverse((obj) => {
      obj.userData.isBossWeakPoint = true;
      obj.userData.weakPointId = id;
    });

    this.headGroup.add(group);
    this.weakPoints.set(id, {
      id,
      group,
      coreMaterials: [hornMat],
      baseEmissive: 0xd98428,
      flashTimer: 0,
      destroyed: false
    });
  }

  private buildDragonWing(innerPivot: THREE.Group, outerPivot: THREE.Group, side: -1 | 1): void {
    // Inner Wing Arm (12m span)
    const innerArm = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.55, 0.85, 12.2, 7)),
      this.scaleMat
    );
    innerArm.rotation.z = Math.PI / 2;
    innerArm.position.set(side * 6.0, 0.2, 0.8);
    innerPivot.add(innerArm);

    const innerShape = new THREE.Shape();
    innerShape.moveTo(0, 1.0);
    innerShape.lineTo(12.2, 1.4);
    innerShape.lineTo(12.2, -9.2);
    innerShape.quadraticCurveTo(6.2, -6.4, 0, -8.5);
    innerShape.closePath();
    const innerGeo = this.trackGeo(new THREE.ShapeGeometry(innerShape, 5));
    innerGeo.rotateX(-Math.PI / 2);
    const innerMem = new THREE.Mesh(innerGeo, this.wingMembraneMat);
    if (side < 0) innerMem.scale.x = -1;
    innerPivot.add(innerMem);

    // Outer Articulated Wingtip & Fingers (14m span — lags smoothly behind inner arm!)
    outerPivot.position.set(side * 12.0, 0.2, 0.9);
    const outerSpar = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.22, 0.52, 14.5, 6)),
      this.scaleMat
    );
    outerSpar.rotation.z = Math.PI / 2;
    outerSpar.position.set(side * 7.2, 0, -0.5);
    outerPivot.add(outerSpar);

    const outerShape = new THREE.Shape();
    outerShape.moveTo(0, 1.3);
    outerShape.lineTo(14.5, 0.2);
    outerShape.lineTo(15.2, -4.5);
    outerShape.quadraticCurveTo(10.0, -4.2, 8.8, -9.8);
    outerShape.quadraticCurveTo(4.2, -6.5, 0, -10.2);
    outerShape.closePath();
    const outerGeo = this.trackGeo(new THREE.ShapeGeometry(outerShape, 5));
    outerGeo.rotateX(-Math.PI / 2);
    const outerMem = new THREE.Mesh(outerGeo, this.wingMembraneMat);
    if (side < 0) outerMem.scale.x = -1;
    outerPivot.add(outerMem);

    innerPivot.add(outerPivot);
  }

  private buildFourLimbs(): void {
    const legGeo = this.trackGeo(new THREE.CylinderGeometry(0.85, 0.65, 5.4, 7));
    const clawGeo = this.trackGeo(new THREE.ConeGeometry(0.24, 1.75, 5));
    const anchors = [
      { x: -3.2, y: -2.2, z: 3.4 },
      { x: 3.2, y: -2.2, z: 3.4 },
      { x: -2.9, y: -2.0, z: -7.6 },
      { x: 2.9, y: -2.0, z: -7.6 }
    ];
    for (const a of anchors) {
      const leg = new THREE.Group();
      leg.position.set(a.x, a.y, a.z);
      const limb = new THREE.Mesh(legGeo, this.scaleMat);
      limb.position.y = -2.2;
      limb.rotation.x = 0.28;
      leg.add(limb);
      for (let c = -1; c <= 1; c++) {
        const claw = new THREE.Mesh(clawGeo, this.fangMat);
        claw.position.set(c * 0.55, -5.0, 1.0);
        claw.rotation.x = 2.4;
        leg.add(claw);
      }
      this.bodyRig.add(leg);
    }
  }

  public spawn(): void {
    this.store.spawnBoss();
    this.active = true;
    this.flightTime = 0;
    this.wingPhase = 0;
    this.breathTimer = 3.0;
    this.lightningTimer = 5.0;
    this.bossRoot.visible = true;

    for (const wp of this.weakPoints.values()) {
      wp.destroyed = false;
      wp.flashTimer = 0;
      wp.group.visible = true;
      wp.coreMaterials[0].emissive.setHex(wp.baseEmissive);
    }

    this.updateDragonPose(0);
    this.sound.playBossAlert();
  }

  public reset(): void {
    this.active = false;
    this.bossRoot.visible = false;
    this.clearProjectilesAndEffects();
  }

  private clearProjectilesAndEffects(): void {
    for (const f of this.fireballs) this.scene.remove(f.mesh);
    this.fireballs.length = 0;

    for (const l of this.lightnings) {
      this.scene.remove(l.outerRing, l.innerRing);
      l.outerRing.geometry.dispose();
      l.innerRing.geometry.dispose();
      (l.outerRing.material as THREE.Material).dispose();
      (l.innerRing.material as THREE.Material).dispose();
      if (l.boltMesh) {
        this.scene.remove(l.boltMesh);
        l.boltMesh.geometry.dispose();
        (l.boltMesh.material as THREE.Material).dispose();
      }
    }
    this.lightnings.length = 0;

    for (const ex of this.explosions) {
      this.scene.remove(ex.mesh);
      (ex.mesh.material as THREE.Material).dispose();
    }
    this.explosions.length = 0;
  }

  public applyHit(baseDamage: number, weakPointId?: string, hitPoint?: THREE.Vector3): void {
    if (!this.active) return;

    const result = this.store.damageBoss(baseDamage, weakPointId);
    this.sound.playHit(result.critical);

    if (result.critical && weakPointId) {
      const wp = this.weakPoints.get(weakPointId);
      if (wp) {
        wp.flashTimer = 0.16;
        wp.coreMaterials[0].emissive.setHex(0xffffff);
        if (result.weakPointBroken) {
          wp.destroyed = true;
          wp.group.visible = false;
          const worldPos = new THREE.Vector3();
          wp.group.getWorldPosition(worldPos);
          this.spawnExplosion(worldPos, 0xffaa38, 11);
          this.sound.playExplosion();
        }
      }
    } else {
      this.bodyFlashTimer = 0.08;
      this.scaleMat.emissive.setHex(0x883818);
      this.scaleMat.emissiveIntensity = 0.8;
      if (hitPoint) {
        this.spawnExplosion(hitPoint, 0xff7b29, 2.8);
      }
    }

    if (result.defeated) {
      this.handleDefeat();
    }
  }

  public applyAreaDamage(center: THREE.Vector3, radius: number, maxDamage: number): void {
    if (!this.active) return;

    const worldPos = new THREE.Vector3();
    for (const wp of this.weakPoints.values()) {
      if (wp.destroyed) continue;
      wp.group.getWorldPosition(worldPos);
      const dist = worldPos.distanceTo(center);
      if (dist <= radius + 4.5) {
        this.applyHit(maxDamage * (1 - (dist / (radius + 4.5)) * 0.4), wp.id, worldPos);
        return;
      }
    }

    if (this.bossRoot.position.distanceTo(center) <= radius + 12) {
      this.applyHit(maxDamage * 0.85, undefined, center);
    }
  }

  private handleDefeat(): void {
    this.active = false;
    this.sound.playExplosion();
    this.sound.playLevelUp();

    this.spawnExplosion(this.bossRoot.position.clone(), 0xffa838, 22);
    this.bossRoot.visible = false;

    for (const l of this.lightnings) {
      this.scene.remove(l.outerRing, l.innerRing);
      l.outerRing.geometry.dispose();
      l.innerRing.geometry.dispose();
      (l.outerRing.material as THREE.Material).dispose();
      (l.innerRing.material as THREE.Material).dispose();
      if (l.boltMesh) {
        this.scene.remove(l.boltMesh);
        l.boltMesh.geometry.dispose();
        (l.boltMesh.material as THREE.Material).dispose();
      }
    }
    this.lightnings.length = 0;
  }

  private sampleFlightPath(t: number, out: THREE.Vector3): void {
    const rx = 88 + Math.sin(t * 0.34) * 20;
    const rz = 84 + Math.cos(t * 0.28) * 18;
    const angle = t * 0.34;
    out.set(
      Math.cos(angle) * rx,
      58 + Math.sin(t * 0.9) * 14 + Math.cos(angle * 2) * 8,
      Math.sin(angle) * rz
    );
  }

  private updateDragonPose(dt: number): void {
    this.flightTime += dt;
    this.wingPhase += dt * 3.6;

    this.sampleFlightPath(this.flightTime, this.tmpPos);
    this.sampleFlightPath(this.flightTime + 0.1, this.tmpNextPos);

    this.bossRoot.position.copy(this.tmpPos);
    this.bossRoot.lookAt(this.tmpNextPos);
    // Natural aerodynamic wing bank into the circling turn
    this.bodyRig.rotation.z = -0.26 + Math.sin(this.flightTime * 0.7) * 0.08;
    this.bodyRig.position.y = Math.sin(this.wingPhase - 0.6) * 1.4; // body rises slightly on downstroke!

    this.store.updateBossPosition(this.tmpPos);

    // Majestic articulated double-joint wingbeats (outer wingtip lags naturally behind inner arm!)
    const innerFlap = Math.sin(this.wingPhase) * 0.56;
    const outerLag = Math.sin(this.wingPhase - 0.85) * 0.42;

    this.leftWingInner.rotation.z = -innerFlap;
    this.leftWingOuter.rotation.z = -outerLag;
    this.rightWingInner.rotation.z = innerFlap;
    this.rightWingOuter.rotation.z = outerLag;

    // Breathing jaw & graceful neck/tail motion
    this.neckPivot.rotation.x = Math.sin(this.wingPhase * 0.5) * 0.1;
    this.jawPivot.rotation.x = 0.22 + Math.sin(this.flightTime * 2.5) * 0.1;

    for (let i = 0; i < this.tailSegments.length; i++) {
      this.tailSegments[i].rotation.y = Math.sin(this.flightTime * 2.6 - i * 0.55) * 0.16;
      this.tailSegments[i].rotation.x = Math.cos(this.wingPhase - i * 0.45) * 0.08;
    }

    for (const wp of this.weakPoints.values()) {
      if (wp.destroyed) continue;
      if (wp.flashTimer > 0) {
        wp.flashTimer -= dt;
        if (wp.flashTimer <= 0) {
          wp.coreMaterials[0].emissive.setHex(wp.baseEmissive);
        }
      }
    }
  }

  public update(dt: number, playerPos: THREE.Vector3, playerFeetY: number): void {
    this.updateFireballs(dt, playerPos);
    this.updateLightnings(dt, playerPos);
    this.updateExplosions(dt);

    if (!this.active || this.store.getPhase() !== 'playing') return;

    this.updateDragonPose(dt);

    if (this.bodyFlashTimer > 0) {
      this.bodyFlashTimer -= dt;
      if (this.bodyFlashTimer <= 0) {
        this.scaleMat.emissive.setHex(0x000000);
        this.scaleMat.emissiveIntensity = 0;
      }
    }

    // Attack 1: Flame Breath Volley
    this.breathTimer -= dt;
    if (this.breathTimer <= 0) {
      this.fireDragonBreath(playerPos);
      this.breathTimer = 3.5;
    }

    // Attack 2: Storm Lightning Telegraph Circle on stone courtyard / bridges
    this.lightningTimer -= dt;
    if (this.lightningTimer <= 0) {
      this.spawnStormLightningTelegraph(playerPos, playerFeetY);
      this.lightningTimer = 6.2;
    }
  }

  private fireDragonBreath(playerPos: THREE.Vector3): void {
    const origin = new THREE.Vector3();
    this.headGroup.getWorldPosition(origin);
    const baseDir = new THREE.Vector3().subVectors(playerPos, origin).normalize();

    for (const spread of [-0.075, 0, 0.075]) {
      const dir = baseDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), spread);
      const mesh = new THREE.Mesh(this.breathGeo, this.breathMat);
      mesh.position.copy(origin);
      this.scene.add(mesh);
      this.fireballs.push({
        mesh,
        velocity: dir.multiplyScalar(46),
        age: 0,
        damage: 14
      });
    }
  }

  private spawnStormLightningTelegraph(playerPos: THREE.Vector3, playerFeetY: number): void {
    const offsets = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3((Math.random() - 0.5) * 18, 0, (Math.random() - 0.5) * 18)
    ];
    const strikeY = Math.max(-18, playerFeetY + 0.14);

    for (const off of offsets) {
      const center = new THREE.Vector3(playerPos.x + off.x, strikeY, playerPos.z + off.z);
      const radius = 7.8;

      const outerRing = new THREE.Mesh(
        new THREE.RingGeometry(radius - 0.5, radius, 36),
        new THREE.MeshBasicMaterial({
          color: 0xff5a22,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.9
        })
      );
      outerRing.rotation.x = -Math.PI / 2;
      outerRing.position.copy(center);

      const innerRing = new THREE.Mesh(
        new THREE.CircleGeometry(radius, 32),
        new THREE.MeshBasicMaterial({
          color: 0xff3b18,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.24,
          depthWrite: false
        })
      );
      innerRing.rotation.x = -Math.PI / 2;
      innerRing.position.copy(center).add(new THREE.Vector3(0, 0.03, 0));
      innerRing.scale.setScalar(0.05);

      this.scene.add(outerRing, innerRing);
      this.lightnings.push({
        center,
        radius,
        outerRing,
        innerRing,
        boltMesh: null,
        age: 0,
        strikeDelay: 2.1,
        struck: false,
        postStrikeAge: 0
      });
    }
  }

  private updateFireballs(dt: number, playerPos: THREE.Vector3): void {
    for (let i = this.fireballs.length - 1; i >= 0; i--) {
      const f = this.fireballs[i];
      f.age += dt;
      f.mesh.position.addScaledVector(f.velocity, dt);
      if (f.mesh.position.distanceTo(playerPos) < 2.2) {
        this.store.damagePlayer(f.damage);
        this.sound.playPlayerHit();
        this.scene.remove(f.mesh);
        this.fireballs.splice(i, 1);
      } else if (f.mesh.position.y < -35 || f.age > 6.0) {
        this.scene.remove(f.mesh);
        this.fireballs.splice(i, 1);
      }
    }
  }

  private updateLightnings(dt: number, playerPos: THREE.Vector3): void {
    for (let i = this.lightnings.length - 1; i >= 0; i--) {
      const l = this.lightnings[i];
      if (!l.struck) {
        l.age += dt;
        const p = Math.min(1, l.age / l.strikeDelay);
        l.innerRing.scale.setScalar(0.05 + p * 0.95);
        (l.innerRing.material as THREE.MeshBasicMaterial).opacity = 0.2 + p * 0.42;

        if (l.age >= l.strikeDelay) {
          l.struck = true;
          this.sound.playLightningStrike();
          const boltGeo = new THREE.CylinderGeometry(1.1, 1.9, 180, 8, 1, true);
          const boltMat = new THREE.MeshBasicMaterial({
            color: 0xffd09a,
            transparent: true,
            opacity: 0.92,
            blending: THREE.AdditiveBlending,
            depthWrite: false
          });
          l.boltMesh = new THREE.Mesh(boltGeo, boltMat);
          l.boltMesh.position.set(l.center.x, l.center.y + 90, l.center.z);
          this.scene.add(l.boltMesh);

          const horizDist = Math.hypot(playerPos.x - l.center.x, playerPos.z - l.center.z);
          if (horizDist <= l.radius && playerPos.y >= l.center.y - 4 && playerPos.y <= l.center.y + 120) {
            this.store.damagePlayer(24);
            this.sound.playPlayerHit();
          }
        }
      } else {
        l.postStrikeAge += dt;
        const fade = Math.max(0, 1 - l.postStrikeAge / 0.45);
        if (l.boltMesh) {
          (l.boltMesh.material as THREE.MeshBasicMaterial).opacity = fade;
        }
        (l.outerRing.material as THREE.MeshBasicMaterial).opacity = fade;
        (l.innerRing.material as THREE.MeshBasicMaterial).opacity = fade * 0.5;

        if (l.postStrikeAge >= 0.45) {
          this.scene.remove(l.outerRing, l.innerRing);
          l.outerRing.geometry.dispose();
          l.innerRing.geometry.dispose();
          (l.outerRing.material as THREE.Material).dispose();
          (l.innerRing.material as THREE.Material).dispose();
          if (l.boltMesh) {
            this.scene.remove(l.boltMesh);
            l.boltMesh.geometry.dispose();
            (l.boltMesh.material as THREE.Material).dispose();
          }
          this.lightnings.splice(i, 1);
        }
      }
    }
  }

  private spawnExplosion(pos: THREE.Vector3, color: number, maxRadius: number): void {
    const mesh = new THREE.Mesh(
      this.explosionGeo,
      new THREE.MeshBasicMaterial({
        color,
        wireframe: true,
        transparent: true,
        opacity: 0.9
      })
    );
    mesh.position.copy(pos);
    mesh.userData.maxRadius = maxRadius;
    this.scene.add(mesh);
    this.explosions.push({ mesh, age: 0, maxAge: 0.65 });
  }

  private updateExplosions(dt: number): void {
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.age += dt;
      const t = ex.age / ex.maxAge;
      if (t >= 1) {
        this.scene.remove(ex.mesh);
        (ex.mesh.material as THREE.Material).dispose();
        this.explosions.splice(i, 1);
      } else {
        const maxR = Number(ex.mesh.userData.maxRadius) || 10;
        ex.mesh.scale.setScalar(1 + t * maxR);
        ex.mesh.rotation.y += dt * 4;
        (ex.mesh.material as THREE.MeshBasicMaterial).opacity = 1 - t;
      }
    }
  }

  public dispose(): void {
    this.reset();
    this.scene.remove(this.bossRoot);
    for (const g of this.disposableGeometries) g.dispose();
    for (const m of this.disposableMaterials) m.dispose();
    for (const t of this.disposableTextures) t.dispose();
    this.disposableGeometries.length = 0;
    this.disposableMaterials.length = 0;
    this.disposableTextures.length = 0;
  }
}
