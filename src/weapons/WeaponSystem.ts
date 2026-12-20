import * as THREE from 'three';
import type { GameStateStore, WeaponId } from '../state/GameStateStore';
import type { SoundEngine } from '../audio/SoundEngine';

export interface HitTargetResult {
  kind: 'enemy' | 'boss' | 'world';
  enemyId?: string;
  weakPointId?: string;
  point: THREE.Vector3;
}

export interface CombatTargetProvider {
  getShootableTargets(): THREE.Object3D[];
  applyHitDamage(hit: HitTargetResult, damage: number): void;
  applyAreaDamage(center: THREE.Vector3, radius: number, maxDamage: number): void;
  getWorldColliders(): readonly THREE.Box3[];
}

export interface MotionTelemetry {
  lookDx: number;
  lookDy: number;
  moveSpeed: number;
  isGrounded: boolean;
}

interface ArrowSpec {
  id: WeaponId;
  name: string;
  shortLabel: string;
  baseDamage: number;
  drawTime: number;
  reloadTime: number;
  minSpeed: number;
  maxSpeed: number;
  gravity: number;
  piercing: boolean;
  explosive: boolean;
  autoReleaseOnFull: boolean;
  fletchingColor: number;
  glowColor: number;
}

interface ArrowTrail {
  weapon: WeaponId;
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  positions: Float32Array;
  colors: Float32Array;
  spine: THREE.Vector3[];
  helixLine: THREE.Line | null;
  helixGeo: THREE.BufferGeometry | null;
  helixPositions: Float32Array | null;
  phase: number;
  fadeAge: number;
  fadeDuration: number;
  detached: boolean;
}

interface FlyingArrow {
  weapon: WeaponId;
  mesh: THREE.Group;
  flameCore: THREE.Group | null;
  trail: ArrowTrail;
  velocity: THREE.Vector3;
  gravity: number;
  damage: number;
  piercing: boolean;
  explosive: boolean;
  hitEntities: Set<string>;
  sparkTimer: number;
  age: number;
}

interface StuckArrow {
  mesh: THREE.Group;
  flameCore: THREE.Group | null;
  tipWorldPos: THREE.Vector3;
  isBurning: boolean;
  smokeTimer: number;
  emberTimer: number;
  age: number;
  maxAge: number;
}

interface FireExplosionEffect {
  fireSphere: THREE.Mesh;
  ring: THREE.Mesh;
  smokePuffs: Array<{ mesh: THREE.Mesh; vel: THREE.Vector3 }>;
  age: number;
  maxAge: number;
  maxRadius: number;
}

interface SparkSlot {
  active: boolean;
  age: number;
  maxAge: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  drag: number;
  gravity: number;
  r: number;
  g: number;
  b: number;
}

interface SmokeWispSlot {
  active: boolean;
  age: number;
  maxAge: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export const WEAPON_SPECS: Record<WeaponId, ArrowSpec> = {
  ar: {
    id: 'ar',
    name: '速射矢 — Quick Arrow',
    shortLabel: '1: 速射',
    baseDamage: 42,
    drawTime: 0.28,
    reloadTime: 0.24,
    minSpeed: 58,
    maxSpeed: 108,
    gravity: 11.5,
    piercing: false,
    explosive: false,
    autoReleaseOnFull: true,
    fletchingColor: 0xe6ece8,
    glowColor: 0x5eead4
  },
  rail: {
    id: 'rail',
    name: '貫通の剛矢 — Piercing Arrow',
    shortLabel: '2: 剛矢',
    baseDamage: 158,
    drawTime: 0.78,
    reloadTime: 0.42,
    minSpeed: 74,
    maxSpeed: 185,
    gravity: 2.2,
    piercing: true,
    explosive: false,
    autoReleaseOnFull: false,
    fletchingColor: 0xd9a848,
    glowColor: 0xffdc7a
  },
  rocket: {
    id: 'rocket',
    name: '爆裂の火矢 — Fire Arrow',
    shortLabel: '3: 火矢',
    baseDamage: 126,
    drawTime: 0.64,
    reloadTime: 0.44,
    minSpeed: 48,
    maxSpeed: 96,
    gravity: 12.8,
    piercing: false,
    explosive: true,
    autoReleaseOnFull: false,
    fletchingColor: 0xc9422e,
    glowColor: 0xff7b29
  }
};

const WEAPON_ORDER: WeaponId[] = ['ar', 'rail', 'rocket'];
const TRAIL_NODES = 14;
const HELIX_NODES = 22;
const MAX_SPARKS = 280;
const MAX_SMOKE_WISPS = 72;
const MAX_STUCK_ARROWS = 12;

type BowState = 'idle' | 'drawing' | 'reloading';

/**
 * Precision First-Person Wooden Longbow & Hierarchical Archer Arms Rig
 * with 3-Layer Differentiated Arrow VFX:
 * - Fire Arrow (3): flickering flame core (nocked + in-flight + lingering stuck flame),
 *   additive yellow-orange-red ribbon trail, pooled air-drag ember sparks, thin lingering smoke,
 *   and radial explosion spark burst + billowing gunpowder smoke.
 * - Quick Arrow (1): crisp white-to-teal aerodynamic wind ribbon trail.
 * - Piercing Arrow (2): luminous gold-to-white light ribbon + spiraling wind-pressure helix.
 * - All flame/spark/smoke geometries & materials are shared or object-pooled for 60FPS & zero leaks.
 */
export class WeaponSystem {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly store: GameStateStore;
  private readonly sound: SoundEngine;
  private readonly combat: CombatTargetProvider;

  // Hierarchical First-Person Rig
  private readonly rigRoot = new THREE.Group();
  private readonly leftShoulder = new THREE.Group();
  private readonly leftForearm = new THREE.Group();
  private readonly leftWrist = new THREE.Group();
  private readonly bowGroup = new THREE.Group();
  private readonly upperLimbPivot = new THREE.Group();
  private readonly lowerLimbPivot = new THREE.Group();
  private readonly upperTipMarker = new THREE.Object3D();
  private readonly lowerTipMarker = new THREE.Object3D();

  private readonly rightShoulder = new THREE.Group();
  private readonly rightForearm = new THREE.Group();
  private readonly rightWrist = new THREE.Group();

  // Live 3-vertex Bowstring
  private readonly bowStringGeo: THREE.BufferGeometry;
  private readonly bowStringPositions = new Float32Array(9);
  private readonly bowStringLine: THREE.Line;

  // Visible Arrow on Bow + Arrow in Right Hand during Quiver Reload
  private readonly nockedArrowGroup = new THREE.Group();
  private readonly nockedFireFlame = new THREE.Group();
  private readonly quiverArrowGroup = new THREE.Group();
  private readonly arrowTipGlowLight: THREE.PointLight;
  private readonly arrowTipVariants: Record<WeaponId, THREE.Object3D>;
  private readonly arrowFletchMat: THREE.MeshStandardMaterial;
  private readonly fireTipEmissiveMat: THREE.MeshStandardMaterial;
  private readonly piercingTipEmissiveMat: THREE.MeshStandardMaterial;

  // Bow Animation & Charge State
  private bowState: BowState = 'idle';
  private drawAmount = 0;
  private reloadTimer = 0;
  private reloadDuration = 0.32;
  private wasTriggerHeld = false;
  private fullHoldTimer = 0;
  private nockedSparkTimer = 0;

  // Physical spring/oscillation timers
  private animTime = 0;
  private walkBobPhase = 0;
  private swayX = 0;
  private swayY = 0;
  private recoilKick = 0;
  private recoilPitch = 0;
  private stringVibTime = 99;

  // Active projectiles, detached fading trails, stuck arrows & blast VFX
  private readonly arrows: FlyingArrow[] = [];
  private readonly fadingTrails: ArrowTrail[] = [];
  private readonly stuckArrows: StuckArrow[] = [];
  private readonly explosions: FireExplosionEffect[] = [];

  // Shared GPU Object Pools (1 draw call each — zero GC, zero leaks!)
  private readonly sparkSlots: SparkSlot[] = [];
  private readonly sparkPosArray = new Float32Array(MAX_SPARKS * 3);
  private readonly sparkColArray = new Float32Array(MAX_SPARKS * 3);
  private readonly sparkGeo: THREE.BufferGeometry;
  private readonly sparkPoints: THREE.Points;
  private sparkCursor = 0;

  private readonly wispSlots: SmokeWispSlot[] = [];
  private readonly wispPosArray = new Float32Array(MAX_SMOKE_WISPS * 3);
  private readonly wispGeo: THREE.BufferGeometry;
  private readonly wispPoints: THREE.Points;
  private wispCursor = 0;

  private readonly raycaster = new THREE.Raycaster();
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly disposableTextures: THREE.Texture[] = [];

  // Shared projectile & VFX geometries/materials
  private readonly sharedArrowShaftGeo: THREE.BufferGeometry;
  private readonly sharedArrowHeadGeo: THREE.BufferGeometry;
  private readonly sharedArrowFletchGeo: THREE.BufferGeometry;
  private readonly sharedFlamePlaneGeo: THREE.BufferGeometry;
  private readonly sharedFlameCoreMat: THREE.MeshBasicMaterial;
  private readonly sharedTrailMat: THREE.MeshBasicMaterial;
  private readonly sharedHelixMat: THREE.LineBasicMaterial;
  private readonly sharedWoodArrowMat: THREE.MeshStandardMaterial;
  private readonly sharedIronMat: THREE.MeshStandardMaterial;
  private readonly sharedFireSphereGeo: THREE.BufferGeometry;
  private readonly sharedSmokeGeo: THREE.BufferGeometry;
  private readonly sharedRingGeo: THREE.BufferGeometry;

  private readonly tmpUpperTip = new THREE.Vector3();
  private readonly tmpLowerTip = new THREE.Vector3();
  private readonly tmpNockPos = new THREE.Vector3();
  private readonly tmpWorldTip = new THREE.Vector3();
  private readonly tmpTangent = new THREE.Vector3();
  private readonly tmpSide = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    store: GameStateStore,
    sound: SoundEngine,
    combat: CombatTargetProvider
  ) {
    this.scene = scene;
    this.camera = camera;
    this.store = store;
    this.sound = sound;
    this.combat = combat;

    const woodTex = this.createYewWoodTexture();
    const leatherTex = this.createLeatherTexture();
    const clothTex = this.createTunicClothTexture();
    const flameTex = this.createFlameCoreTexture();
    const sparkTex = this.createRadialGlowTexture('#fff8d6', '#ff8c28');
    const smokeWispTex = this.createRadialGlowTexture('#7c7672', '#262321');

    const bowWoodMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: woodTex,
        roughness: 0.68,
        metalness: 0.06
      })
    );
    const leatherDarkMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: leatherTex,
        color: 0x5c3e26,
        roughness: 0.78,
        metalness: 0.08
      })
    );
    const leatherGloveMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: leatherTex,
        color: 0x452d1c,
        roughness: 0.74,
        metalness: 0.1
      })
    );
    const sleeveMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: clothTex,
        color: 0x3b4d3f,
        roughness: 0.9,
        metalness: 0.0
      })
    );
    const hornTipMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x2a231c,
        roughness: 0.45,
        metalness: 0.2
      })
    );
    this.sharedIronMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x7d848a,
        roughness: 0.36,
        metalness: 0.82
      })
    );
    this.sharedWoodArrowMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: woodTex,
        color: 0xc29b68,
        roughness: 0.72,
        metalness: 0.04
      })
    );
    this.arrowFletchMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe6ece8,
        roughness: 0.85,
        side: THREE.DoubleSide
      })
    );
    this.piercingTipEmissiveMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc8a858,
        roughness: 0.26,
        metalness: 0.88,
        emissive: new THREE.Color(0xffcf66),
        emissiveIntensity: 0
      })
    );
    this.fireTipEmissiveMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x6b2c1a,
        roughness: 0.65,
        metalness: 0.12,
        emissive: new THREE.Color(0xff5a18),
        emissiveIntensity: 0.35
      })
    );

    // Shared Flame Core, Additive Trail Ribbon, and Piercing Wind Helix Materials
    this.sharedFlamePlaneGeo = this.trackGeo(new THREE.PlaneGeometry(0.42, 0.72));
    this.sharedFlameCoreMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: flameTex,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide
      })
    );
    this.sharedTrailMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.88,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide
      })
    );
    this.sharedHelixMat = this.trackMat(
      new THREE.LineBasicMaterial({
        color: 0xffe89e,
        transparent: true,
        opacity: 0.82,
        blending: THREE.AdditiveBlending
      })
    );

    // Shared projectile & VFX geometries
    this.sharedArrowShaftGeo = this.trackGeo(new THREE.CylinderGeometry(0.022, 0.022, 1.35, 6));
    this.sharedArrowShaftGeo.rotateX(Math.PI / 2);
    this.sharedArrowHeadGeo = this.trackGeo(new THREE.ConeGeometry(0.055, 0.24, 5));
    this.sharedArrowHeadGeo.rotateX(-Math.PI / 2);
    this.sharedArrowFletchGeo = this.trackGeo(new THREE.PlaneGeometry(0.11, 0.28));

    this.sharedFireSphereGeo = this.trackGeo(new THREE.SphereGeometry(1, 12, 10));
    this.sharedSmokeGeo = this.trackGeo(new THREE.DodecahedronGeometry(1, 1));
    this.sharedRingGeo = this.trackGeo(new THREE.RingGeometry(0.72, 1.0, 28));

    // --- INITIALIZE POOLED SPARK PARTICLE SYSTEM (1 Draw Call!) ---
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparkSlots.push({
        active: false,
        age: 0,
        maxAge: 0.4,
        x: 0,
        y: -9999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        drag: 2.2,
        gravity: 3.0,
        r: 1,
        g: 0.5,
        b: 0.1
      });
      this.sparkPosArray[i * 3 + 1] = -9999;
    }
    this.sparkGeo = this.trackGeo(new THREE.BufferGeometry());
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPosArray, 3));
    this.sparkGeo.setAttribute('color', new THREE.BufferAttribute(this.sparkColArray, 3));
    const sparkMat = this.trackMat(
      new THREE.PointsMaterial({
        size: 0.55,
        map: sparkTex,
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    this.sparkPoints = new THREE.Points(this.sparkGeo, sparkMat);
    this.sparkPoints.frustumCulled = false;
    this.scene.add(this.sparkPoints);

    // --- INITIALIZE POOLED LINGERING SMOKE WISP SYSTEM (1 Draw Call!) ---
    for (let i = 0; i < MAX_SMOKE_WISPS; i++) {
      this.wispSlots.push({
        active: false,
        age: 0,
        maxAge: 0.9,
        x: 0,
        y: -9999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0
      });
      this.wispPosArray[i * 3 + 1] = -9999;
    }
    this.wispGeo = this.trackGeo(new THREE.BufferGeometry());
    this.wispGeo.setAttribute('position', new THREE.BufferAttribute(this.wispPosArray, 3));
    const wispMat = this.trackMat(
      new THREE.PointsMaterial({
        size: 0.72,
        map: smokeWispTex,
        color: 0x6b6662,
        transparent: true,
        opacity: 0.34,
        depthWrite: false
      })
    );
    this.wispPoints = new THREE.Points(this.wispGeo, wispMat);
    this.wispPoints.frustumCulled = false;
    this.scene.add(this.wispPoints);

    // --- BUILD HIERARCHICAL LEFT ARM + WOODEN LONGBOW ---
    this.leftShoulder.position.set(-0.36, -0.34, -0.22);

    const leftSleeve = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.058, 0.068, 0.34, 8)),
      sleeveMat
    );
    leftSleeve.rotation.x = Math.PI / 2;
    leftSleeve.position.set(0.06, -0.02, -0.14);

    const leftBracer = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.044, 0.055, 0.22, 8)),
      leatherDarkMat
    );
    leftBracer.rotation.x = Math.PI / 2;
    leftBracer.position.set(0.14, 0.04, -0.36);

    this.leftForearm.add(leftSleeve, leftBracer);
    this.leftShoulder.add(this.leftForearm);

    this.leftWrist.position.set(0.18, 0.07, -0.49);
    const leftPalm = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.072, 0.088, 0.082)),
      leatherGloveMat
    );
    const leftThumb = new THREE.Mesh(
      this.trackGeo(new THREE.CapsuleGeometry(0.015, 0.045, 4, 6)),
      leatherGloveMat
    );
    leftThumb.position.set(0.036, 0.025, -0.02);
    leftThumb.rotation.z = -0.5;
    this.leftWrist.add(leftPalm, leftThumb);
    this.leftForearm.add(this.leftWrist);

    this.bowGroup.position.set(0.02, 0.02, -0.03);
    this.bowGroup.rotation.z = -0.18;

    const riser = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.024, 0.026, 0.24, 8)),
      leatherDarkMat
    );
    const shelf = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.045, 0.016, 0.04)),
      bowWoodMat
    );
    shelf.position.set(0.024, 0.06, 0.0);
    this.bowGroup.add(riser, shelf);

    this.upperLimbPivot.position.set(0, 0.11, 0);
    this.buildBowLimb(this.upperLimbPivot, 1, bowWoodMat, hornTipMat, this.upperTipMarker);
    this.bowGroup.add(this.upperLimbPivot);

    this.lowerLimbPivot.position.set(0, -0.11, 0);
    this.buildBowLimb(this.lowerLimbPivot, -1, bowWoodMat, hornTipMat, this.lowerTipMarker);
    this.bowGroup.add(this.lowerLimbPivot);

    this.bowStringGeo = this.trackGeo(new THREE.BufferGeometry());
    this.bowStringGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.bowStringPositions, 3)
    );
    const stringMat = this.trackMat(new THREE.LineBasicMaterial({ color: 0xe8dec8 }));
    this.bowStringLine = new THREE.Line(this.bowStringGeo, stringMat);
    this.bowStringLine.frustumCulled = false;
    this.bowGroup.add(this.bowStringLine);

    this.arrowTipVariants = this.buildNockedArrowVisual(this.nockedArrowGroup);
    // Attach flickering flame core to the nocked Fire Arrow tip (scales down cleanly for 1st-person view)
    this.populateFlameCoreGroup(this.nockedFireFlame, 0.24);
    this.nockedFireFlame.position.set(0, 0.018, -0.43);
    this.nockedFireFlame.visible = false;
    this.nockedArrowGroup.add(this.nockedFireFlame);

    this.nockedArrowGroup.position.set(0.028, 0.075, -0.22);
    this.bowGroup.add(this.nockedArrowGroup);

    this.arrowTipGlowLight = new THREE.PointLight(0xffb450, 0, 2.5);
    this.arrowTipGlowLight.position.set(0.028, 0.075, -0.68);
    this.bowGroup.add(this.arrowTipGlowLight);

    this.leftWrist.add(this.bowGroup);

    // --- BUILD HIERARCHICAL RIGHT ARM ---
    this.rightShoulder.position.set(0.42, -0.36, -0.14);

    const rightSleeve = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.056, 0.068, 0.34, 8)),
      sleeveMat
    );
    rightSleeve.rotation.x = Math.PI / 2;
    rightSleeve.position.set(0.02, -0.02, 0.16);

    const rightCuff = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.044, 0.054, 0.16, 8)),
      leatherDarkMat
    );
    rightCuff.rotation.x = Math.PI / 2;
    rightCuff.position.set(0, 0, -0.05);

    this.rightForearm.add(rightSleeve, rightCuff);
    this.rightShoulder.add(this.rightForearm);

    this.rightWrist.position.set(0, 0, -0.14);
    const rightPalm = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.068, 0.078, 0.08)),
      leatherGloveMat
    );
    const fingerGeo = this.trackGeo(new THREE.CapsuleGeometry(0.011, 0.036, 4, 6));
    for (let f = -1; f <= 1; f++) {
      const finger = new THREE.Mesh(fingerGeo, leatherGloveMat);
      finger.position.set(-0.028, f * 0.018, -0.042);
      finger.rotation.z = Math.PI / 2;
      this.rightWrist.add(finger);
    }
    this.rightWrist.add(rightPalm);

    this.buildQuiverArrowVisual(this.quiverArrowGroup);
    this.quiverArrowGroup.visible = false;
    this.rightWrist.add(this.quiverArrowGroup);
    this.rightForearm.add(this.rightWrist);

    this.rigRoot.position.set(0.18, -0.04, 0.0);
    this.rigRoot.add(this.leftShoulder, this.rightShoulder);
    this.camera.add(this.rigRoot);

    this.syncArrowAppearance();
    this.updateBowStringGeometry(0, 0);
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.disposableGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.disposableMaterials.push(mat);
    return mat;
  }

  private createFlameCoreTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 128);

    // Outer crimson-orange flame tongue
    const outer = ctx.createRadialGradient(64, 84, 6, 64, 64, 58);
    outer.addColorStop(0.0, 'rgba(255, 252, 210, 1.0)');
    outer.addColorStop(0.28, 'rgba(255, 190, 62, 0.94)');
    outer.addColorStop(0.62, 'rgba(255, 78, 18, 0.68)');
    outer.addColorStop(1.0, 'rgba(180, 18, 8, 0.0)');
    ctx.fillStyle = outer;
    ctx.beginPath();
    ctx.moveTo(64, 8);
    ctx.bezierCurveTo(108, 44, 114, 96, 64, 118);
    ctx.bezierCurveTo(14, 96, 20, 44, 64, 8);
    ctx.fill();

    // Inner incandescent white-yellow heart
    const inner = ctx.createRadialGradient(64, 88, 2, 64, 82, 26);
    inner.addColorStop(0, 'rgba(255, 255, 240, 1)');
    inner.addColorStop(0.6, 'rgba(255, 224, 110, 0.85)');
    inner.addColorStop(1, 'rgba(255, 140, 30, 0)');
    ctx.fillStyle = inner;
    ctx.beginPath();
    ctx.arc(64, 84, 28, 0, Math.PI * 2);
    ctx.fill();

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.disposableTextures.push(tex);
    return tex;
  }

  private createRadialGlowTexture(innerHex: string, outerHex: string): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, innerHex);
    g.addColorStop(0.45, outerHex);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.disposableTextures.push(tex);
    return tex;
  }

  private createYewWoodTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#754d2d';
    ctx.fillRect(0, 0, 128, 256);
    for (let x = 0; x < 128; x += 2) {
      const shade = 95 + ((x * 23) % 34);
      ctx.fillStyle = `rgb(${shade + 18}, ${Math.floor(shade * 0.72)}, ${Math.floor(shade * 0.44)})`;
      ctx.fillRect(x, 0, 2, 256);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    this.disposableTextures.push(tex);
    return tex;
  }

  private createLeatherTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#7a5a42';
    ctx.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 600; i++) {
      const x = (i * 47) % 128;
      const y = (i * 83) % 128;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(30,18,10,0.22)' : 'rgba(190,150,115,0.16)';
      ctx.fillRect(x, y, 2, 2);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    this.disposableTextures.push(tex);
    return tex;
  }

  private createTunicClothTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#5a6b5c';
    ctx.fillRect(0, 0, 128, 128);
    ctx.strokeStyle = 'rgba(20,28,22,0.22)';
    for (let i = 0; i < 128; i += 4) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 128);
      ctx.moveTo(0, i);
      ctx.lineTo(128, i);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    this.disposableTextures.push(tex);
    return tex;
  }

  /**
   * Populates a crossed 2-plane volumetric flame core using shared geometry & additive material.
   */
  private populateFlameCoreGroup(target: THREE.Group, scale = 1.0): void {
    const p1 = new THREE.Mesh(this.sharedFlamePlaneGeo, this.sharedFlameCoreMat);
    const p2 = new THREE.Mesh(this.sharedFlamePlaneGeo, this.sharedFlameCoreMat);
    p2.rotation.y = Math.PI / 2;
    target.add(p1, p2);
    target.scale.setScalar(scale);
  }

  private spawnSpark(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number,
    r: number,
    g: number,
    b: number,
    drag = 2.4,
    gravity = 3.2
  ): void {
    const slot = this.sparkSlots[this.sparkCursor];
    this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS;
    slot.active = true;
    slot.age = 0;
    slot.maxAge = maxAge;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.vx = vx;
    slot.vy = vy;
    slot.vz = vz;
    slot.drag = drag;
    slot.gravity = gravity;
    slot.r = r;
    slot.g = g;
    slot.b = b;
  }

  private spawnRadialSparkBurst(
    center: THREE.Vector3,
    count: number,
    speedMin: number,
    speedMax: number,
    r: number,
    g: number,
    b: number
  ): void {
    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const sp = speedMin + Math.random() * (speedMax - speedMin);
      this.spawnSpark(
        center.x + (Math.random() - 0.5) * 0.4,
        center.y + (Math.random() - 0.5) * 0.4,
        center.z + (Math.random() - 0.5) * 0.4,
        Math.sin(phi) * Math.cos(theta) * sp,
        Math.cos(phi) * sp + 2.5,
        Math.sin(phi) * Math.sin(theta) * sp,
        0.3 + Math.random() * 0.28,
        r,
        g * (0.75 + Math.random() * 0.4),
        b,
        2.8,
        7.5
      );
    }
  }

  private spawnSmokeWisp(x: number, y: number, z: number): void {
    const slot = this.wispSlots[this.wispCursor];
    this.wispCursor = (this.wispCursor + 1) % MAX_SMOKE_WISPS;
    slot.active = true;
    slot.age = 0;
    slot.maxAge = 0.8 + Math.random() * 0.5;
    slot.x = x + (Math.random() - 0.5) * 0.14;
    slot.y = y + 0.08;
    slot.z = z + (Math.random() - 0.5) * 0.14;
    slot.vx = (Math.random() - 0.5) * 0.55;
    slot.vy = 1.45 + Math.random() * 0.9;
    slot.vz = (Math.random() - 0.5) * 0.55;
  }

  private buildBowLimb(
    pivot: THREE.Group,
    dirY: 1 | -1,
    woodMat: THREE.Material,
    hornMat: THREE.Material,
    tipMarker: THREE.Object3D
  ): void {
    const seg1 = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.019, 0.023, 0.24, 7)),
      woodMat
    );
    seg1.position.set(0, dirY * 0.12, 0.015);
    seg1.rotation.x = dirY * 0.14;

    const seg2 = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.014, 0.019, 0.25, 7)),
      woodMat
    );
    seg2.position.set(0, dirY * 0.34, 0.068);
    seg2.rotation.x = dirY * 0.32;

    const seg3 = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.009, 0.014, 0.22, 7)),
      woodMat
    );
    seg3.position.set(0, dirY * 0.53, 0.155);
    seg3.rotation.x = dirY * 0.52;

    const hornNock = new THREE.Mesh(
      this.trackGeo(new THREE.ConeGeometry(0.012, 0.045, 6)),
      hornMat
    );
    hornNock.position.set(0, dirY * 0.625, 0.205);
    hornNock.rotation.x = dirY > 0 ? 0.55 : Math.PI - 0.55;

    tipMarker.position.set(0, dirY * 0.61, 0.195);
    pivot.add(seg1, seg2, seg3, hornNock, tipMarker);
  }

  private buildNockedArrowVisual(parent: THREE.Group): Record<WeaponId, THREE.Object3D> {
    const shaft = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.007, 0.007, 0.78, 6)),
      this.sharedWoodArrowMat
    );
    shaft.rotation.x = Math.PI / 2;
    parent.add(shaft);

    const featherGeo = this.trackGeo(new THREE.PlaneGeometry(0.042, 0.12));
    for (let i = 0; i < 3; i++) {
      const f = new THREE.Mesh(featherGeo, this.arrowFletchMat);
      const a = (i / 3) * Math.PI * 2;
      f.position.set(Math.cos(a) * 0.018, Math.sin(a) * 0.018, 0.31);
      f.rotation.x = Math.PI / 2;
      f.rotation.y = a;
      parent.add(f);
    }

    const quickTip = new THREE.Mesh(
      this.trackGeo(new THREE.ConeGeometry(0.018, 0.085, 5)),
      this.sharedIronMat
    );
    quickTip.rotation.x = -Math.PI / 2;
    quickTip.position.z = -0.42;

    const piercingTip = new THREE.Group();
    const pCore = new THREE.Mesh(
      this.trackGeo(new THREE.ConeGeometry(0.024, 0.12, 4)),
      this.piercingTipEmissiveMat
    );
    pCore.rotation.x = -Math.PI / 2;
    const pWing = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.068, 0.008, 0.08)),
      this.piercingTipEmissiveMat
    );
    pWing.position.z = 0.025;
    piercingTip.add(pCore, pWing);
    piercingTip.position.z = -0.43;

    const fireTip = new THREE.Group();
    const pouch = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.032, 8, 6)),
      this.fireTipEmissiveMat
    );
    pouch.scale.set(0.95, 0.95, 1.35);
    pouch.position.z = 0.04;
    const fPoint = new THREE.Mesh(
      this.trackGeo(new THREE.ConeGeometry(0.02, 0.075, 5)),
      this.sharedIronMat
    );
    fPoint.rotation.x = -Math.PI / 2;
    fPoint.position.z = -0.025;
    fireTip.add(pouch, fPoint);
    fireTip.position.z = -0.41;

    parent.add(quickTip, piercingTip, fireTip);
    return { ar: quickTip, rail: piercingTip, rocket: fireTip };
  }

  private buildQuiverArrowVisual(parent: THREE.Group): void {
    const shaft = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.007, 0.007, 0.72, 6)),
      this.sharedWoodArrowMat
    );
    shaft.rotation.x = Math.PI / 2;
    shaft.position.set(-0.02, 0.02, -0.26);
    const tip = new THREE.Mesh(
      this.trackGeo(new THREE.ConeGeometry(0.018, 0.08, 5)),
      this.sharedIronMat
    );
    tip.rotation.x = -Math.PI / 2;
    tip.position.set(-0.02, 0.02, -0.64);
    parent.add(shaft, tip);
  }

  public setVisible(visible: boolean): void {
    this.rigRoot.visible = visible;
  }

  public getDrawRatio(): number {
    return this.drawAmount;
  }

  public selectBySlot(slot: 1 | 2 | 3): void {
    const id = WEAPON_ORDER[slot - 1];
    this.store.selectWeapon(id);
    this.syncArrowAppearance();
  }

  public cycleWeapon(direction: number): void {
    const current = this.store.getPlayer().weapon;
    const idx = WEAPON_ORDER.indexOf(current);
    const nextIdx = (idx + direction + WEAPON_ORDER.length) % WEAPON_ORDER.length;
    this.store.selectWeapon(WEAPON_ORDER[nextIdx]);
    this.syncArrowAppearance();
  }

  private syncArrowAppearance(): void {
    const active = this.store.getPlayer().weapon;
    const spec = WEAPON_SPECS[active];
    this.arrowTipVariants.ar.visible = active === 'ar';
    this.arrowTipVariants.rail.visible = active === 'rail';
    this.arrowTipVariants.rocket.visible = active === 'rocket';
    this.nockedFireFlame.visible = active === 'rocket' && this.nockedArrowGroup.visible;
    this.arrowFletchMat.color.setHex(spec.fletchingColor);
    this.arrowTipGlowLight.color.setHex(spec.glowColor);
  }

  public reset(): void {
    this.bowState = 'idle';
    this.drawAmount = 0;
    this.reloadTimer = 0;
    this.wasTriggerHeld = false;
    this.fullHoldTimer = 0;
    this.recoilKick = 0;
    this.recoilPitch = 0;
    this.stringVibTime = 99;
    this.nockedArrowGroup.visible = true;
    this.quiverArrowGroup.visible = false;
    this.syncArrowAppearance();
    this.clearEffects();
  }

  public clearEffects(): void {
    for (const a of this.arrows) {
      this.scene.remove(a.mesh);
      this.disposeTrail(a.trail);
    }
    this.arrows.length = 0;

    for (const t of this.fadingTrails) {
      this.disposeTrail(t);
    }
    this.fadingTrails.length = 0;

    for (const s of this.stuckArrows) {
      this.scene.remove(s.mesh);
    }
    this.stuckArrows.length = 0;

    for (const ex of this.explosions) {
      this.scene.remove(ex.fireSphere, ex.ring);
      (ex.fireSphere.material as THREE.Material).dispose();
      (ex.ring.material as THREE.Material).dispose();
      for (const s of ex.smokePuffs) {
        this.scene.remove(s.mesh);
        (s.mesh.material as THREE.Material).dispose();
      }
    }
    this.explosions.length = 0;

    // Reset pooled sparks & smoke wisps offscreen
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparkSlots[i].active = false;
      this.sparkPosArray[i * 3 + 1] = -9999;
      this.sparkColArray[i * 3] = 0;
      this.sparkColArray[i * 3 + 1] = 0;
      this.sparkColArray[i * 3 + 2] = 0;
    }
    this.sparkGeo.attributes.position.needsUpdate = true;
    this.sparkGeo.attributes.color.needsUpdate = true;

    for (let i = 0; i < MAX_SMOKE_WISPS; i++) {
      this.wispSlots[i].active = false;
      this.wispPosArray[i * 3 + 1] = -9999;
    }
    this.wispGeo.attributes.position.needsUpdate = true;
  }

  private disposeTrail(trail: ArrowTrail): void {
    this.scene.remove(trail.mesh);
    trail.geo.dispose();
    if (trail.helixLine) {
      this.scene.remove(trail.helixLine);
    }
    if (trail.helixGeo) {
      trail.helixGeo.dispose();
    }
  }

  public update(dt: number, firingHeld: boolean, telemetry?: MotionTelemetry): void {
    this.syncArrowAppearance();
    this.animTime += dt;
    this.stringVibTime += dt;

    const player = this.store.getPlayer();
    const spec = WEAPON_SPECS[player.weapon];
    const speedScale = 1 + (player.weaponLevel - 1) * 0.14;
    const effectiveDrawTime = Math.max(0.14, spec.drawTime / speedScale);
    const effectiveReloadTime = Math.max(0.16, spec.reloadTime / speedScale);

    // --- 1. BOW STATE MACHINE ---
    if (this.store.getPhase() === 'playing') {
      if (this.bowState === 'reloading') {
        this.reloadTimer += dt;
        if (this.reloadTimer >= this.reloadDuration) {
          this.bowState = 'idle';
          this.reloadTimer = 0;
          this.nockedArrowGroup.visible = true;
          this.quiverArrowGroup.visible = false;
        }
      } else if (this.bowState === 'idle') {
        this.drawAmount = Math.max(0, this.drawAmount - dt * 6);
        if (firingHeld) {
          this.bowState = 'drawing';
          this.fullHoldTimer = 0;
          this.sound.playBowDraw();
        }
      } else if (this.bowState === 'drawing') {
        if (firingHeld) {
          this.drawAmount = Math.min(1, this.drawAmount + dt / effectiveDrawTime);
          if (this.drawAmount >= 1) {
            this.fullHoldTimer += dt;
            if (spec.autoReleaseOnFull && this.fullHoldTimer >= 0.04) {
              this.releaseArrow(effectiveReloadTime);
            }
          }
        } else {
          if (this.drawAmount >= 0.22 || this.wasTriggerHeld) {
            this.releaseArrow(effectiveReloadTime);
          } else {
            this.bowState = 'idle';
          }
        }
      }
    }
    this.wasTriggerHeld = firingHeld;

    if (this.bowState === 'reloading') {
      this.store.setWeaponCooldownRatio(1 - this.reloadTimer / this.reloadDuration);
    } else if (this.bowState === 'drawing') {
      this.store.setWeaponCooldownRatio(1 - this.drawAmount);
    } else {
      this.store.setWeaponCooldownRatio(0);
    }

    // --- 2. PROCEDURAL KINEMATICS + NOCKED FLAME & SPARKS ---
    this.updateFirstPersonKinematics(dt, telemetry);

    // --- 3. UPDATE FLYING ARROWS, TRAILS, STUCK ARROWS, EXPLOSIONS & POOLS ---
    this.updateArrows(dt);
    this.updateFadingTrails(dt);
    this.updateStuckArrows(dt);
    this.updateExplosions(dt);
    this.updateSparkPool(dt);
    this.updateSmokeWispPool(dt);
  }

  private updateFirstPersonKinematics(dt: number, telemetry?: MotionTelemetry): void {
    const moveSpeed = telemetry?.moveSpeed ?? 0;
    const grounded = telemetry?.isGrounded ?? true;
    const lookDx = telemetry?.lookDx ?? 0;
    const lookDy = telemetry?.lookDy ?? 0;

    const targetSwayX = THREE.MathUtils.clamp(-lookDx * 0.9, -0.065, 0.065);
    const targetSwayY = THREE.MathUtils.clamp(lookDy * 0.9, -0.055, 0.055);
    const swayLerp = 1 - Math.exp(-9.5 * dt);
    this.swayX = THREE.MathUtils.lerp(this.swayX, targetSwayX, swayLerp);
    this.swayY = THREE.MathUtils.lerp(this.swayY, targetSwayY, swayLerp);

    const drawStability = 1 - this.drawAmount * 0.62;
    const breathY = Math.sin(this.animTime * 2.1) * 0.006 * drawStability;
    const breathX = Math.cos(this.animTime * 1.05) * 0.003 * drawStability;

    if (grounded && moveSpeed > 0.6) {
      this.walkBobPhase += dt * Math.min(13, 5.5 + moveSpeed * 0.35);
    }
    const walkAmp = grounded ? Math.min(1, moveSpeed / 14) * 0.016 * drawStability : 0;
    const walkX = Math.cos(this.walkBobPhase) * walkAmp;
    const walkY = Math.abs(Math.sin(this.walkBobPhase)) * walkAmp * 1.25;

    const recoilDecay = 1 - Math.exp(-14 * dt);
    this.recoilKick = THREE.MathUtils.lerp(this.recoilKick, 0, recoilDecay);
    this.recoilPitch = THREE.MathUtils.lerp(this.recoilPitch, 0, recoilDecay);

    let tremorX = 0;
    let tremorY = 0;
    if (this.bowState === 'drawing' && this.drawAmount >= 0.94) {
      const intensity = 0.0028 * Math.min(1.6, 0.8 + this.fullHoldTimer * 0.45);
      tremorX = Math.sin(this.animTime * 48) * intensity;
      tremorY = Math.cos(this.animTime * 57) * intensity;
    }

    const aimBlend = this.drawAmount;
    this.rigRoot.position.set(
      THREE.MathUtils.lerp(0.18, 0.07, aimBlend) + this.swayX + breathX + walkX + tremorX * 0.4,
      THREE.MathUtils.lerp(-0.05, 0.01, aimBlend) + this.swayY + breathY - walkY + tremorY * 0.4,
      this.recoilKick
    );
    this.rigRoot.rotation.set(
      this.recoilPitch + this.swayY * 0.5,
      this.swayX * 0.65,
      -this.swayX * 0.35
    );

    this.bowGroup.rotation.z = THREE.MathUtils.lerp(-0.16, -0.34, aimBlend);
    this.bowGroup.rotation.x = this.recoilPitch * 0.7;

    const limbFlex = this.drawAmount * 0.32;
    this.upperLimbPivot.rotation.x = limbFlex;
    this.lowerLimbPivot.rotation.x = -limbFlex;

    const vib =
      this.stringVibTime < 0.45
        ? Math.sin(this.stringVibTime * 72) * Math.exp(-this.stringVibTime * 12) * 0.075
        : 0;

    const pullBackZ = this.drawAmount * 0.36;
    this.updateBowStringGeometry(pullBackZ, vib);
    this.nockedArrowGroup.position.set(0.028, 0.075, -0.22 + pullBackZ);

    // --- PRE-FIRE NOCKED FIRE ARROW FLAME & RISING SPARKS ---
    const active = this.store.getPlayer().weapon;
    const isFireNocked = active === 'rocket' && this.nockedArrowGroup.visible;
    this.nockedFireFlame.visible = isFireNocked;

    if (isFireNocked) {
      const baseScale = 0.2 + this.drawAmount * 0.14;
      const fx = 0.85 + Math.sin(this.animTime * 29) * 0.18;
      const fy = 0.95 + Math.sin(this.animTime * 37 + 1.1) * 0.25;
      this.nockedFireFlame.scale.set(baseScale * fx, baseScale * fy, baseScale * fx);
      this.nockedFireFlame.rotation.y = Math.sin(this.animTime * 12) * 0.45;

      // Occasional tiny rising sparks drifting gently from the nocked fire arrowhead!
      this.nockedSparkTimer -= dt;
      if (this.nockedSparkTimer <= 0 && this.store.getPhase() === 'playing') {
        this.nockedFireFlame.getWorldPosition(this.tmpWorldTip);
        this.spawnSpark(
          this.tmpWorldTip.x + (Math.random() - 0.5) * 0.04,
          this.tmpWorldTip.y + 0.03,
          this.tmpWorldTip.z + (Math.random() - 0.5) * 0.04,
          (Math.random() - 0.5) * 0.65,
          0.95 + Math.random() * 0.85,
          (Math.random() - 0.5) * 0.65,
          0.32 + Math.random() * 0.18,
          1.0,
          0.55 + Math.random() * 0.3,
          0.12,
          1.4,
          -0.6 // embers drift gently upward!
        );
        this.nockedSparkTimer = this.bowState === 'drawing' ? 0.065 : 0.15;
      }
    }

    if (this.bowState === 'drawing' && this.drawAmount > 0.35) {
      const chargeGlow = (this.drawAmount - 0.35) / 0.65;
      const flicker = active === 'rocket' ? 0.85 + Math.sin(this.animTime * 36) * 0.25 : 1.0;
      this.arrowTipGlowLight.intensity = chargeGlow * (active === 'ar' ? 0.45 : 1.55) * flicker;
      this.piercingTipEmissiveMat.emissiveIntensity = active === 'rail' ? chargeGlow * 1.15 : 0;
      this.fireTipEmissiveMat.emissiveIntensity =
        active === 'rocket' ? 0.45 + chargeGlow * 1.4 * flicker : 0.2;
    } else {
      this.arrowTipGlowLight.intensity = isFireNocked ? 0.55 + Math.sin(this.animTime * 28) * 0.15 : 0;
      this.piercingTipEmissiveMat.emissiveIntensity = 0;
      this.fireTipEmissiveMat.emissiveIntensity = isFireNocked ? 0.45 : 0.15;
    }

    if (this.bowState === 'reloading') {
      const p = Math.min(1, this.reloadTimer / this.reloadDuration);
      if (p < 0.45) {
        const t = p / 0.45;
        const ease = t * t * (3 - 2 * t);
        this.rightShoulder.position.set(
          THREE.MathUtils.lerp(0.14, 0.48, ease),
          THREE.MathUtils.lerp(-0.18, -0.58, ease),
          THREE.MathUtils.lerp(-0.22, -0.05, ease)
        );
        this.rightShoulder.rotation.set(ease * 0.55, -ease * 0.35, 0);
        this.quiverArrowGroup.visible = false;
      } else {
        const t = (p - 0.45) / 0.55;
        const ease = 1 - Math.pow(1 - t, 3);
        this.quiverArrowGroup.visible = true;
        this.rightShoulder.position.set(
          THREE.MathUtils.lerp(0.48, 0.08, ease),
          THREE.MathUtils.lerp(-0.58, -0.22, ease),
          THREE.MathUtils.lerp(-0.05, -0.42, ease)
        );
        this.rightShoulder.rotation.set(
          THREE.MathUtils.lerp(0.55, 0.08, ease),
          THREE.MathUtils.lerp(-0.35, 0.12, ease),
          0
        );
      }
    } else {
      const followBack = this.recoilKick * 0.9;
      this.rightShoulder.position.set(
        THREE.MathUtils.lerp(0.08, 0.11, aimBlend) + tremorX * 1.4,
        THREE.MathUtils.lerp(-0.22, -0.17, aimBlend) + tremorY * 1.4,
        THREE.MathUtils.lerp(-0.42, -0.12, aimBlend) + followBack
      );
      this.rightShoulder.rotation.set(
        THREE.MathUtils.lerp(0.08, -0.04, aimBlend),
        THREE.MathUtils.lerp(0.12, 0.22, aimBlend),
        0
      );
    }
  }

  private updateBowStringGeometry(pullBackZ: number, vibOffset: number): void {
    this.bowGroup.updateMatrixWorld(true);
    const invBow = this.bowGroup.matrixWorld.clone().invert();

    this.upperTipMarker.getWorldPosition(this.tmpUpperTip).applyMatrix4(invBow);
    this.lowerTipMarker.getWorldPosition(this.tmpLowerTip).applyMatrix4(invBow);

    this.tmpNockPos.set(
      0.0,
      0.06,
      (this.tmpUpperTip.z + this.tmpLowerTip.z) * 0.5 + pullBackZ + vibOffset
    );

    this.bowStringPositions[0] = this.tmpUpperTip.x;
    this.bowStringPositions[1] = this.tmpUpperTip.y;
    this.bowStringPositions[2] = this.tmpUpperTip.z;
    this.bowStringPositions[3] = this.tmpNockPos.x;
    this.bowStringPositions[4] = this.tmpNockPos.y;
    this.bowStringPositions[5] = this.tmpNockPos.z;
    this.bowStringPositions[6] = this.tmpLowerTip.x;
    this.bowStringPositions[7] = this.tmpLowerTip.y;
    this.bowStringPositions[8] = this.tmpLowerTip.z;

    this.bowStringGeo.attributes.position.needsUpdate = true;
  }

  private releaseArrow(reloadDuration: number): void {
    const player = this.store.getPlayer();
    const spec = WEAPON_SPECS[player.weapon];
    const charge = Math.max(0.25, this.drawAmount);
    const lvlScale = 1 + (player.weaponLevel - 1) * 0.25;

    const damage = spec.baseDamage * (0.4 + charge * 0.6) * lvlScale;
    const speed = THREE.MathUtils.lerp(spec.minSpeed, spec.maxSpeed, charge);

    if (player.weapon === 'ar') this.sound.playARShot();
    else if (player.weapon === 'rail') this.sound.playRailShot();
    else this.sound.playRocketShot();

    const spawnPos = new THREE.Vector3(0.08, -0.04, -0.75).applyMatrix4(this.camera.matrixWorld);
    const aimDir = new THREE.Vector3();
    this.camera.getWorldDirection(aimDir);
    aimDir.y += spec.piercing ? 0.008 : 0.022;
    aimDir.normalize();

    const { group: arrowMesh, flameCore } = this.createFlyingArrowMesh(player.weapon);
    arrowMesh.position.copy(spawnPos);
    arrowMesh.lookAt(spawnPos.clone().add(aimDir));
    this.scene.add(arrowMesh);

    const trail = this.createArrowTrail(player.weapon, spawnPos);

    this.arrows.push({
      weapon: player.weapon,
      mesh: arrowMesh,
      flameCore,
      trail,
      velocity: aimDir.multiplyScalar(speed),
      gravity: spec.gravity,
      damage,
      piercing: spec.piercing,
      explosive: spec.explosive,
      hitEntities: new Set<string>(),
      sparkTimer: 0,
      age: 0
    });

    this.recoilKick = 0.09 + charge * 0.08;
    this.recoilPitch = 0.09 + charge * 0.07;
    this.stringVibTime = 0;
    this.drawAmount = 0;
    this.fullHoldTimer = 0;
    this.bowState = 'reloading';
    this.reloadTimer = 0;
    this.reloadDuration = reloadDuration;
    this.nockedArrowGroup.visible = false;
    this.nockedFireFlame.visible = false;
  }

  private createFlyingArrowMesh(weapon: WeaponId): {
    group: THREE.Group;
    flameCore: THREE.Group | null;
  } {
    const g = new THREE.Group();
    const shaft = new THREE.Mesh(this.sharedArrowShaftGeo, this.sharedWoodArrowMat);
    const headMat =
      weapon === 'rail'
        ? this.piercingTipEmissiveMat
        : weapon === 'rocket'
          ? this.fireTipEmissiveMat
          : this.sharedIronMat;
    const head = new THREE.Mesh(this.sharedArrowHeadGeo, headMat);
    head.position.z = 0.72;
    head.rotation.x = Math.PI / 2;

    const fletch = new THREE.Mesh(this.sharedArrowFletchGeo, this.arrowFletchMat);
    fletch.position.z = -0.52;
    fletch.rotation.x = Math.PI / 2;
    const fletch2 = fletch.clone();
    fletch2.rotation.z = Math.PI / 2;

    g.add(shaft, head, fletch, fletch2);

    let flameCore: THREE.Group | null = null;
    if (weapon === 'rocket') {
      flameCore = new THREE.Group();
      this.populateFlameCoreGroup(flameCore, 1.05);
      // Orient teardrop flame streaming backward from arrowhead in local +Z flight direction
      flameCore.rotation.x = -Math.PI / 2;
      flameCore.position.set(0, 0, 0.56);
      g.add(flameCore);
    }

    return { group: g, flameCore };
  }

  /**
   * Builds a 360-degree crossed-X additive ribbon trail (visible from any camera angle
   * against bright blue daylight sky or dark crimson storm sky), plus a spiraling wind-pressure
   * helix specifically for the Piercing Heavy Arrow!
   */
  private createArrowTrail(weapon: WeaponId, startPos: THREE.Vector3): ArrowTrail {
    const vertCount = TRAIL_NODES * 4; // 2 crossed ribbons x 2 edges per node
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const indices: number[] = [];

    for (let i = 0; i < TRAIL_NODES - 1; i++) {
      // Ribbon A (horizontal cross-section)
      const a0 = i * 4;
      const a1 = a0 + 1;
      const a2 = (i + 1) * 4;
      const a3 = a2 + 1;
      indices.push(a0, a2, a1, a1, a2, a3);

      // Ribbon B (vertical cross-section)
      const b0 = i * 4 + 2;
      const b1 = b0 + 1;
      const b2 = (i + 1) * 4 + 2;
      const b3 = b2 + 1;
      indices.push(b0, b2, b1, b1, b2, b3);
    }

    const spine: THREE.Vector3[] = [];
    for (let i = 0; i < TRAIL_NODES; i++) {
      spine.push(startPos.clone());
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(indices);

    const mesh = new THREE.Mesh(geo, this.sharedTrailMat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);

    // Piercing Arrow gets an additional spiraling golden wind-pressure helix!
    let helixLine: THREE.Line | null = null;
    let helixGeo: THREE.BufferGeometry | null = null;
    let helixPositions: Float32Array | null = null;
    if (weapon === 'rail') {
      helixPositions = new Float32Array(HELIX_NODES * 3);
      helixGeo = new THREE.BufferGeometry();
      helixGeo.setAttribute('position', new THREE.BufferAttribute(helixPositions, 3));
      helixLine = new THREE.Line(helixGeo, this.sharedHelixMat);
      helixLine.frustumCulled = false;
      this.scene.add(helixLine);
    }

    return {
      weapon,
      mesh,
      geo,
      positions,
      colors,
      spine,
      helixLine,
      helixGeo,
      helixPositions,
      phase: Math.random() * Math.PI * 2,
      fadeAge: 0,
      fadeDuration: 0.24,
      detached: false
    };
  }

  private updateTrailGeometry(trail: ArrowTrail, headPos: THREE.Vector3 | null, fadeMult: number): void {
    if (headPos) {
      for (let i = TRAIL_NODES - 1; i > 0; i--) {
        trail.spine[i].copy(trail.spine[i - 1]);
      }
      trail.spine[0].copy(headPos);
    }

    const baseHalfW =
      trail.weapon === 'rocket' ? 0.24 : trail.weapon === 'rail' ? 0.16 : 0.1;

    for (let i = 0; i < TRAIL_NODES; i++) {
      const t = i / (TRAIL_NODES - 1); // 0 = arrowhead, 1 = tail end
      const curr = trail.spine[i];
      const next = trail.spine[Math.min(TRAIL_NODES - 1, i + 1)];
      const prev = trail.spine[Math.max(0, i - 1)];

      this.tmpTangent.subVectors(prev, next);
      if (this.tmpTangent.lengthSq() < 1e-6) this.tmpTangent.set(0, 0, -1);
      else this.tmpTangent.normalize();

      this.tmpSide.crossVectors(this.tmpTangent, this.worldUp);
      if (this.tmpSide.lengthSq() < 1e-4) this.tmpSide.set(1, 0, 0);
      else this.tmpSide.normalize();
      this.tmpUp.crossVectors(this.tmpSide, this.tmpTangent).normalize();

      // Taper ribbon width smoothly toward tail, with slight flame flicker on Fire Arrow
      const flutter =
        trail.weapon === 'rocket' ? 1 + Math.sin(this.animTime * 40 - i * 1.1) * 0.22 : 1;
      const hw = baseHalfW * (1 - t * 0.85) * flutter;

      const vBase = i * 4 * 3;
      // Ribbon A (+/- side)
      trail.positions[vBase] = curr.x + this.tmpSide.x * hw;
      trail.positions[vBase + 1] = curr.y + this.tmpSide.y * hw;
      trail.positions[vBase + 2] = curr.z + this.tmpSide.z * hw;
      trail.positions[vBase + 3] = curr.x - this.tmpSide.x * hw;
      trail.positions[vBase + 4] = curr.y - this.tmpSide.y * hw;
      trail.positions[vBase + 5] = curr.z - this.tmpSide.z * hw;
      // Ribbon B (+/- up)
      trail.positions[vBase + 6] = curr.x + this.tmpUp.x * hw;
      trail.positions[vBase + 7] = curr.y + this.tmpUp.y * hw;
      trail.positions[vBase + 8] = curr.z + this.tmpUp.z * hw;
      trail.positions[vBase + 9] = curr.x - this.tmpUp.x * hw;
      trail.positions[vBase + 10] = curr.y - this.tmpUp.y * hw;
      trail.positions[vBase + 11] = curr.z - this.tmpUp.z * hw;

      // Per-arrow-type additive color ramp fading smoothly to (0,0,0) = transparent!
      const intensity = Math.pow(1 - t, 1.55) * fadeMult;
      let r = 0;
      let g = 0;
      let b = 0;
      if (trail.weapon === 'rocket') {
        // Yellow-Orange -> Deep Crimson Red
        r = intensity * 1.0;
        g = intensity * THREE.MathUtils.lerp(0.84, 0.12, t);
        b = intensity * THREE.MathUtils.lerp(0.32, 0.02, t);
      } else if (trail.weapon === 'rail') {
        // Luminous White-Gold -> Warm Amber Gold
        r = intensity * 1.0;
        g = intensity * THREE.MathUtils.lerp(0.96, 0.72, t);
        b = intensity * THREE.MathUtils.lerp(0.86, 0.28, t);
      } else {
        // Crisp White -> Soft Teal Wind Trail
        r = intensity * THREE.MathUtils.lerp(0.92, 0.18, t);
        g = intensity * THREE.MathUtils.lerp(1.0, 0.85, t);
        b = intensity * THREE.MathUtils.lerp(0.98, 0.78, t);
      }

      for (let v = 0; v < 4; v++) {
        trail.colors[vBase + v * 3] = r;
        trail.colors[vBase + v * 3 + 1] = g;
        trail.colors[vBase + v * 3 + 2] = b;
      }
    }

    trail.geo.attributes.position.needsUpdate = true;
    trail.geo.attributes.color.needsUpdate = true;

    // Update Piercing Arrow's spiraling golden wind-pressure helix!
    if (trail.helixPositions && trail.helixGeo && trail.helixLine) {
      for (let h = 0; h < HELIX_NODES; h++) {
        const u = h / (HELIX_NODES - 1);
        const fIdx = u * (TRAIL_NODES - 1);
        const i0 = Math.floor(fIdx);
        const i1 = Math.min(TRAIL_NODES - 1, i0 + 1);
        const frac = fIdx - i0;

        const cx = THREE.MathUtils.lerp(trail.spine[i0].x, trail.spine[i1].x, frac);
        const cy = THREE.MathUtils.lerp(trail.spine[i0].y, trail.spine[i1].y, frac);
        const cz = THREE.MathUtils.lerp(trail.spine[i0].z, trail.spine[i1].z, frac);

        this.tmpTangent.subVectors(trail.spine[Math.max(0, i0 - 1)], trail.spine[i1]);
        if (this.tmpTangent.lengthSq() < 1e-6) this.tmpTangent.set(0, 0, -1);
        else this.tmpTangent.normalize();
        this.tmpSide.crossVectors(this.tmpTangent, this.worldUp);
        if (this.tmpSide.lengthSq() < 1e-4) this.tmpSide.set(1, 0, 0);
        else this.tmpSide.normalize();
        this.tmpUp.crossVectors(this.tmpSide, this.tmpTangent).normalize();

        const angle = u * Math.PI * 5.2 - this.animTime * 22 + trail.phase;
        const radius = (0.14 + Math.sin(u * Math.PI) * 0.24) * fadeMult;
        const cosA = Math.cos(angle) * radius;
        const sinA = Math.sin(angle) * radius;

        trail.helixPositions[h * 3] = cx + this.tmpSide.x * cosA + this.tmpUp.x * sinA;
        trail.helixPositions[h * 3 + 1] = cy + this.tmpSide.y * cosA + this.tmpUp.y * sinA;
        trail.helixPositions[h * 3 + 2] = cz + this.tmpSide.z * cosA + this.tmpUp.z * sinA;
      }
      trail.helixGeo.attributes.position.needsUpdate = true;
    }
  }

  private extractHitMetadata(
    obj: THREE.Object3D
  ): { kind: 'enemy' | 'boss' | 'world'; enemyId?: string; weakPointId?: string } | null {
    let curr: THREE.Object3D | null = obj;
    while (curr) {
      if (curr.userData.enemyId) {
        return { kind: 'enemy', enemyId: String(curr.userData.enemyId) };
      }
      if (curr.userData.isBossWeakPoint) {
        return { kind: 'boss', weakPointId: String(curr.userData.weakPointId) };
      }
      if (curr.userData.isBossBody) {
        return { kind: 'boss' };
      }
      if (curr.userData.isBuilding || curr.name === 'ground-plane') {
        return { kind: 'world' };
      }
      curr = curr.parent;
    }
    return null;
  }

  private updateArrows(dt: number): void {
    const targets = this.combat.getShootableTargets();

    for (let i = this.arrows.length - 1; i >= 0; i--) {
      const a = this.arrows[i];
      a.age += dt;
      a.velocity.y -= a.gravity * dt;

      // Layer 1: Flickering flame core animation on flying Fire Arrows
      if (a.flameCore) {
        const t = this.animTime * 38 + i * 2.1;
        const sx = 0.85 + Math.sin(t) * 0.22;
        const sy = 1.05 + Math.sin(t * 1.37 + 1.1) * 0.34;
        a.flameCore.scale.set(sx, sy, sx);
        a.flameCore.rotation.z = Math.sin(t * 0.7) * 0.35;
      }

      // Layer 3: Pooled spark particles streaming behind flying Fire & Piercing Arrows
      a.sparkTimer -= dt;
      if (a.sparkTimer <= 0) {
        const backVel = a.velocity.clone().multiplyScalar(-0.12);
        if (a.weapon === 'rocket') {
          this.spawnSpark(
            a.mesh.position.x + (Math.random() - 0.5) * 0.22,
            a.mesh.position.y + (Math.random() - 0.5) * 0.22,
            a.mesh.position.z + (Math.random() - 0.5) * 0.22,
            backVel.x + (Math.random() - 0.5) * 4.5,
            backVel.y + (Math.random() - 0.5) * 3.5 + 1.2,
            backVel.z + (Math.random() - 0.5) * 4.5,
            0.3 + Math.random() * 0.22,
            1.0,
            0.38 + Math.random() * 0.38,
            0.08,
            2.6,
            4.0
          );
          a.sparkTimer = 0.014;
        } else if (a.weapon === 'rail') {
          this.spawnSpark(
            a.mesh.position.x,
            a.mesh.position.y,
            a.mesh.position.z,
            (Math.random() - 0.5) * 2.5,
            (Math.random() - 0.5) * 2.5,
            (Math.random() - 0.5) * 2.5,
            0.25 + Math.random() * 0.15,
            1.0,
            0.9,
            0.48,
            3.2,
            0.8
          );
          a.sparkTimer = 0.024;
        } else {
          a.sparkTimer = 0.08;
        }
      }

      const step = a.velocity.clone().multiplyScalar(dt);
      const stepLen = step.length();
      const stepDir =
        stepLen > 1e-5 ? step.clone().divideScalar(stepLen) : new THREE.Vector3(0, 0, -1);

      this.raycaster.set(a.mesh.position, stepDir);
      this.raycaster.far = stepLen + 0.65;
      const hits = this.raycaster.intersectObjects(targets, true);

      let removeArrow = false;
      let embedded = false;
      for (const hit of hits) {
        const meta = this.extractHitMetadata(hit.object);
        if (!meta) continue;

        if (meta.kind === 'world') {
          if (a.explosive) {
            this.detonateFireArrow(hit.point, a.damage);
          } else {
            this.sound.playHit(false);
            this.spawnRadialSparkBurst(
              hit.point,
              8,
              2,
              6,
              a.weapon === 'rail' ? 1.0 : 0.7,
              a.weapon === 'rail' ? 0.85 : 0.95,
              a.weapon === 'rail' ? 0.35 : 0.9
            );
          }
          // Embed arrow into wall/ground (Fire Arrow keeps burning + thin smoke for ~3.2s!)
          this.embedStuckArrow(a, hit.point, stepDir);
          embedded = true;
          removeArrow = true;
          break;
        }

        const key =
          meta.kind === 'enemy' ? `e:${meta.enemyId}` : `b:${meta.weakPointId ?? 'body'}`;
        if (!a.hitEntities.has(key)) {
          a.hitEntities.add(key);
          if (a.explosive) {
            this.detonateFireArrow(hit.point, a.damage);
            removeArrow = true;
            break;
          }
          this.combat.applyHitDamage(
            {
              kind: meta.kind,
              enemyId: meta.enemyId,
              weakPointId: meta.weakPointId,
              point: hit.point.clone()
            },
            a.damage
          );
          // Radial hit spark burst differentiated by arrow type
          if (a.weapon === 'rail') {
            this.spawnRadialSparkBurst(hit.point, 16, 4, 12, 1.0, 0.88, 0.42);
          } else {
            this.spawnRadialSparkBurst(hit.point, 10, 3, 9, 0.4, 0.96, 0.88);
          }
          if (!a.piercing) {
            removeArrow = true;
            break;
          }
        }
      }

      if (removeArrow || a.age > 5.5 || a.mesh.position.y < -55) {
        if (!embedded) {
          this.scene.remove(a.mesh);
        }
        // Detach trail so it fades gracefully instead of popping out abruptly
        a.trail.detached = true;
        this.fadingTrails.push(a.trail);
        this.arrows.splice(i, 1);
      } else {
        a.mesh.position.add(step);
        a.mesh.lookAt(a.mesh.position.clone().add(a.velocity));
        this.updateTrailGeometry(a.trail, a.mesh.position, 1.0);
      }
    }
  }

  /**
   * Embeds a landed arrow into stone/ground. Fire Arrows burn gently with a small flame
   * and curling thin smoke wisps for ~3.2 seconds before extinguishing!
   */
  private embedStuckArrow(arrow: FlyingArrow, impactPoint: THREE.Vector3, dir: THREE.Vector3): void {
    // Re-position existing arrow mesh slightly embedded into surface (zero new geometry!)
    arrow.mesh.position.copy(impactPoint).addScaledVector(dir, -0.32);
    arrow.mesh.lookAt(impactPoint.clone().add(dir));

    if (arrow.flameCore) {
      // Turn lingering flame upright so it licks upward gently from the embedded tip
      arrow.flameCore.rotation.set(0, 0, 0);
      arrow.flameCore.scale.setScalar(0.55);
    }

    if (this.stuckArrows.length >= MAX_STUCK_ARROWS) {
      const oldest = this.stuckArrows.shift()!;
      this.scene.remove(oldest.mesh);
    }

    this.stuckArrows.push({
      mesh: arrow.mesh,
      flameCore: arrow.flameCore,
      tipWorldPos: impactPoint.clone(),
      isBurning: arrow.weapon === 'rocket',
      smokeTimer: 0.05,
      emberTimer: 0.12,
      age: 0,
      maxAge: arrow.weapon === 'rocket' ? 3.2 : 1.8
    });
  }

  private updateStuckArrows(dt: number): void {
    for (let i = this.stuckArrows.length - 1; i >= 0; i--) {
      const s = this.stuckArrows[i];
      s.age += dt;
      const t = s.age / s.maxAge;
      if (t >= 1) {
        this.scene.remove(s.mesh);
        this.stuckArrows.splice(i, 1);
      } else if (s.isBurning) {
        const lifeFade = Math.max(0, 1 - t);
        if (s.flameCore) {
          const flick = 0.8 + Math.sin(this.animTime * 28 + i * 3) * 0.25;
          const sc = (0.35 + lifeFade * 0.35) * flick;
          s.flameCore.scale.set(sc * 0.85, sc * 1.15, sc * 0.85);
        }

        // Thin curling smoke wisp rising steadily from the burning embedded arrowhead
        s.smokeTimer -= dt;
        if (s.smokeTimer <= 0 && t < 0.92) {
          this.spawnSmokeWisp(s.tipWorldPos.x, s.tipWorldPos.y, s.tipWorldPos.z);
          s.smokeTimer = 0.16;
        }

        // Occasional flickering ember spark
        s.emberTimer -= dt;
        if (s.emberTimer <= 0 && t < 0.8) {
          this.spawnSpark(
            s.tipWorldPos.x,
            s.tipWorldPos.y + 0.12,
            s.tipWorldPos.z,
            (Math.random() - 0.5) * 1.2,
            1.6 + Math.random() * 1.4,
            (Math.random() - 0.5) * 1.2,
            0.35 + Math.random() * 0.2,
            1.0,
            0.52,
            0.1,
            1.6,
            -0.5
          );
          s.emberTimer = 0.22 + Math.random() * 0.18;
        }
      }
    }
  }

  private updateFadingTrails(dt: number): void {
    for (let i = this.fadingTrails.length - 1; i >= 0; i--) {
      const tr = this.fadingTrails[i];
      tr.fadeAge += dt;
      const t = tr.fadeAge / tr.fadeDuration;
      if (t >= 1) {
        this.disposeTrail(tr);
        this.fadingTrails.splice(i, 1);
      } else {
        this.updateTrailGeometry(tr, null, 1 - t);
      }
    }
  }

  private updateSparkPool(dt: number): void {
    let anyChanged = false;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const s = this.sparkSlots[i];
      if (!s.active) continue;
      anyChanged = true;
      s.age += dt;
      const t = s.age / s.maxAge;
      if (t >= 1) {
        s.active = false;
        this.sparkPosArray[i * 3 + 1] = -9999;
        this.sparkColArray[i * 3] = 0;
        this.sparkColArray[i * 3 + 1] = 0;
        this.sparkColArray[i * 3 + 2] = 0;
      } else {
        const dragFactor = Math.max(0, 1 - s.drag * dt);
        s.vx *= dragFactor;
        s.vy = s.vy * dragFactor - s.gravity * dt;
        s.vz *= dragFactor;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.z += s.vz * dt;

        this.sparkPosArray[i * 3] = s.x;
        this.sparkPosArray[i * 3 + 1] = s.y;
        this.sparkPosArray[i * 3 + 2] = s.z;

        const fade = Math.pow(1 - t, 1.4);
        this.sparkColArray[i * 3] = s.r * fade;
        this.sparkColArray[i * 3 + 1] = s.g * fade;
        this.sparkColArray[i * 3 + 2] = s.b * fade;
      }
    }
    if (anyChanged) {
      this.sparkGeo.attributes.position.needsUpdate = true;
      this.sparkGeo.attributes.color.needsUpdate = true;
    }
  }

  private updateSmokeWispPool(dt: number): void {
    let anyChanged = false;
    for (let i = 0; i < MAX_SMOKE_WISPS; i++) {
      const w = this.wispSlots[i];
      if (!w.active) continue;
      anyChanged = true;
      w.age += dt;
      if (w.age >= w.maxAge) {
        w.active = false;
        this.wispPosArray[i * 3 + 1] = -9999;
      } else {
        w.x += (w.vx + Math.sin(this.animTime * 3 + i) * 0.3) * dt;
        w.y += w.vy * dt;
        w.z += w.vz * dt;
        this.wispPosArray[i * 3] = w.x;
        this.wispPosArray[i * 3 + 1] = w.y;
        this.wispPosArray[i * 3 + 2] = w.z;
      }
    }
    if (anyChanged) {
      this.wispGeo.attributes.position.needsUpdate = true;
    }
  }

  /**
   * Explosive Fire Arrow detonation: fiery burst + radial ember shower + dark gunpowder smoke!
   */
  private detonateFireArrow(center: THREE.Vector3, maxDamage: number): void {
    const radius = 15.5;
    this.sound.playExplosion();
    this.combat.applyAreaDamage(center, radius, maxDamage);

    // Radial explosion spark burst (28 blazing orange-red sparks!)
    this.spawnRadialSparkBurst(center, 28, 6, 18, 1.0, 0.56, 0.12);

    const fireSphere = new THREE.Mesh(
      this.sharedFireSphereGeo,
      new THREE.MeshBasicMaterial({
        color: 0xff6b22,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    fireSphere.position.copy(center);
    fireSphere.scale.setScalar(1.0);

    const ring = new THREE.Mesh(
      this.sharedRingGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffb347,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.8,
        depthWrite: false
      })
    );
    ring.position.copy(center);
    ring.rotation.x = -Math.PI / 2;
    ring.scale.setScalar(1.4);

    const smokePuffs: Array<{ mesh: THREE.Mesh; vel: THREE.Vector3 }> = [];
    for (let s = 0; s < 7; s++) {
      const smokeMat = new THREE.MeshStandardMaterial({
        color: 0x24201e,
        roughness: 1.0,
        metalness: 0.0,
        transparent: true,
        opacity: 0.78
      });
      const puff = new THREE.Mesh(this.sharedSmokeGeo, smokeMat);
      puff.position.copy(center).add(
        new THREE.Vector3(
          (Math.random() - 0.5) * 2.5,
          Math.random() * 1.6,
          (Math.random() - 0.5) * 2.5
        )
      );
      puff.scale.setScalar(1.2 + Math.random() * 0.9);
      this.scene.add(puff);
      smokePuffs.push({
        mesh: puff,
        vel: new THREE.Vector3(
          (Math.random() - 0.5) * 7,
          4.5 + Math.random() * 5.5,
          (Math.random() - 0.5) * 7
        )
      });
    }

    this.scene.add(fireSphere, ring);
    this.explosions.push({
      fireSphere,
      ring,
      smokePuffs,
      age: 0,
      maxAge: 0.95,
      maxRadius: radius * 0.55
    });
  }

  private updateExplosions(dt: number): void {
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.age += dt;
      const t = ex.age / ex.maxAge;
      if (t >= 1) {
        this.scene.remove(ex.fireSphere, ex.ring);
        (ex.fireSphere.material as THREE.Material).dispose();
        (ex.ring.material as THREE.Material).dispose();
        for (const s of ex.smokePuffs) {
          this.scene.remove(s.mesh);
          (s.mesh.material as THREE.Material).dispose();
        }
        this.explosions.splice(i, 1);
      } else {
        const fireT = Math.min(1, t * 2.2);
        const ease = 1 - Math.pow(1 - fireT, 3);
        ex.fireSphere.scale.setScalar(1.0 + ease * ex.maxRadius);
        (ex.fireSphere.material as THREE.MeshBasicMaterial).opacity = Math.max(0, (1 - fireT) * 0.8);

        ex.ring.scale.setScalar(1.4 + ease * ex.maxRadius * 1.5);
        (ex.ring.material as THREE.MeshBasicMaterial).opacity = Math.max(0, (1 - fireT) * 0.75);

        for (const s of ex.smokePuffs) {
          s.mesh.position.addScaledVector(s.vel, dt);
          s.vel.multiplyScalar(Math.max(0, 1 - dt * 1.8));
          s.mesh.scale.addScalar(dt * 3.4);
          s.mesh.rotation.y += dt * 1.2;
          (s.mesh.material as THREE.MeshStandardMaterial).opacity = Math.max(0, (1 - t) * 0.72);
        }
      }
    }
  }

  public dispose(): void {
    this.clearEffects();
    this.camera.remove(this.rigRoot);
    this.scene.remove(this.sparkPoints, this.wispPoints);
    for (const g of this.disposableGeometries) g.dispose();
    for (const m of this.disposableMaterials) m.dispose();
    for (const t of this.disposableTextures) t.dispose();
    this.disposableGeometries.length = 0;
    this.disposableMaterials.length = 0;
    this.disposableTextures.length = 0;
  }
}
