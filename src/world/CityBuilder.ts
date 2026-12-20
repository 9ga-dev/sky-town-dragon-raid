import * as THREE from 'three';
import type { CitySourceMode } from '../state/GameStateStore';

export interface CityCallbacks {
  onModeChange: (mode: CitySourceMode, reason?: string) => void;
}

interface PillarSpec {
  x: number;
  z: number;
  topY: number;
  radius: number;
  kind: 'citadel' | 'village' | 'ruin' | 'watchtower' | 'distant';
}

interface InstanceTransform {
  pos: THREE.Vector3;
  scale: THREE.Vector3;
  rotX?: number;
  rotY?: number;
  rotZ?: number;
}

/**
 * Real-world inspired Western Fantasy Sky Town:
 * - Meteora (Greece): towering vertical sandstone rock monoliths rising deep out of a drifting Sea of Clouds.
 * - Civita di Bagnoregio (Italy): sunlit hilltop limestone/stucco village with terracotta pitched & hipped roofs,
 *   an Italian stone bell tower (Campanile), crumbling stone walls, long narrow arched stone viaduct bridges,
 *   cobblestone piazzas, grassy terraces, and Mediterranean cypress trees & olive shrubs.
 * - Naturalistic procedural Canvas textures (stone, terracotta tiles, rock strata, cobblestone, wood) with
 *   Sobel normal maps and matte roughness — zero neon/plastic look, instanced foliage/props for 60FPS.
 */
export class CityBuilder {
  private readonly scene: THREE.Scene;
  private readonly callbacks: CityCallbacks;

  private readonly worldGroup = new THREE.Group();
  private readonly colliders: THREE.Box3[] = [];
  private readonly raycastMeshes: THREE.Object3D[] = [];

  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly disposableTextures: THREE.Texture[] = [];

  private cliffMat!: THREE.MeshStandardMaterial;
  private stoneWallMat!: THREE.MeshStandardMaterial;
  private plasterWallMat!: THREE.MeshStandardMaterial;
  private terracottaMat!: THREE.MeshStandardMaterial;
  private cobbleMat!: THREE.MeshStandardMaterial;
  private grassMat!: THREE.MeshStandardMaterial;
  private woodMat!: THREE.MeshStandardMaterial;
  private bronzeMat!: THREE.MeshStandardMaterial;
  private cypressMat!: THREE.MeshStandardMaterial;
  private shrubMat!: THREE.MeshStandardMaterial;

  // Drifting Sea of Clouds layers
  private cloudLayers: THREE.Mesh[] = [];
  private cloudPuffs: THREE.Points | null = null;
  private cloudPuffPositions: Float32Array | null = null;
  private cloudLayerMatA: THREE.MeshStandardMaterial | null = null;
  private cloudLayerMatB: THREE.MeshStandardMaterial | null = null;
  private cloudPuffMat: THREE.PointsMaterial | null = null;

  private elapsed = 0;
  private stormBlend = 0;

  // Playable + scenic Meteora rock monolith layout
  public readonly pillars: PillarSpec[] = [
    // Central main citadel mesa (Civita hilltop town & bell tower)
    { x: 0, z: 0, topY: 0, radius: 34, kind: 'citadel' },
    // 4 connected inner Meteora pillars linked via narrow arched stone bridges
    { x: 0, z: -72, topY: 5, radius: 22, kind: 'village' },
    { x: 74, z: -12, topY: 9, radius: 21, kind: 'village' },
    { x: -72, z: -8, topY: 13, radius: 20, kind: 'watchtower' },
    { x: 8, z: 72, topY: 2, radius: 22, kind: 'ruin' },
    // 4 flanking higher Meteora spires (reachable by Wind Leap / Hookshot!)
    { x: -58, z: -68, topY: 24, radius: 17, kind: 'ruin' },
    { x: 64, z: -74, topY: 28, radius: 18, kind: 'watchtower' },
    { x: 66, z: 58, topY: 19, radius: 18, kind: 'village' },
    { x: -64, z: 56, topY: 22, radius: 17, kind: 'ruin' },
    // Distant atmospheric perspective Meteora monoliths rising out of the misty clouds
    { x: -145, z: -125, topY: 42, radius: 26, kind: 'distant' },
    { x: 148, z: -135, topY: 54, radius: 28, kind: 'distant' },
    { x: 168, z: 32, topY: 36, radius: 24, kind: 'distant' },
    { x: -162, z: 48, topY: 46, radius: 25, kind: 'distant' },
    { x: 25, z: -175, topY: 62, radius: 30, kind: 'distant' },
    { x: -35, z: 165, topY: 34, radius: 24, kind: 'distant' }
  ];

  constructor(
    scene: THREE.Scene,
    _camera: THREE.PerspectiveCamera,
    _renderer: THREE.WebGLRenderer,
    callbacks: CityCallbacks
  ) {
    this.scene = scene;
    this.callbacks = callbacks;

    this.createNaturalMaterials();
    this.buildSkyCitadelWorld();
    this.buildSeaOfClouds();

    this.scene.add(this.worldGroup);
    this.raycastMeshes.push(this.worldGroup);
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

  public initialize(): void {
    this.callbacks.onModeChange('procedural', 'メテオラ×チヴィタ天空町マップ 構築完了');
  }

  public getColliders(): readonly THREE.Box3[] {
    return this.colliders;
  }

  public getRaycastTargets(): THREE.Object3D[] {
    return this.raycastMeshes;
  }

  public getMode(): CitySourceMode {
    return 'procedural';
  }

  public tryLoadPlateau(): void {
    this.callbacks.onModeChange('procedural', '天空町マップ（メテオラ×チヴィタ）で稼働中です');
  }

  public activateProceduralFallback(reason?: string): void {
    this.callbacks.onModeChange('procedural', reason);
  }

  public setStormBlend(blend: number): void {
    this.stormBlend = blend;
  }

  public getSafeSpawnHeight(x: number, z: number): number {
    let maxY = 0;
    for (const box of this.colliders) {
      if (x >= box.min.x - 1 && x <= box.max.x + 1 && z >= box.min.z - 1 && z <= box.max.z + 1) {
        if (box.max.y > maxY && box.max.y < 100) {
          maxY = box.max.y;
        }
      }
    }
    return maxY + 2.1;
  }

  private createNormalMap(heightCanvas: HTMLCanvasElement, strength: number): THREE.CanvasTexture {
    const w = heightCanvas.width;
    const h = heightCanvas.height;
    const src = heightCanvas.getContext('2d')!.getImageData(0, 0, w, h).data;
    const normC = document.createElement('canvas');
    normC.width = w;
    normC.height = h;
    const nCtx = normC.getContext('2d')!;
    const dst = nCtx.createImageData(w, h);

    const sample = (x: number, y: number): number => {
      const wx = ((x % w) + w) % w;
      const wy = ((y % h) + h) % h;
      return src[(wy * w + wx) * 4] / 255;
    };

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx =
          sample(x + 1, y - 1) + 2 * sample(x + 1, y) + sample(x + 1, y + 1) -
          (sample(x - 1, y - 1) + 2 * sample(x - 1, y) + sample(x - 1, y + 1));
        const dy =
          sample(x - 1, y + 1) + 2 * sample(x, y + 1) + sample(x + 1, y + 1) -
          (sample(x - 1, y - 1) + 2 * sample(x, y - 1) + sample(x + 1, y - 1));
        let nx = -dx * strength;
        let ny = -dy * strength;
        let nz = 1.0;
        const inv = 1 / Math.hypot(nx, ny, nz);
        nx *= inv;
        ny *= inv;
        nz *= inv;

        const i = (y * w + x) * 4;
        dst.data[i] = Math.round((nx * 0.5 + 0.5) * 255);
        dst.data[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        dst.data[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        dst.data[i + 3] = 255;
      }
    }

    nCtx.putImageData(dst, 0, 0);
    const tex = this.trackTex(new THREE.CanvasTexture(normC));
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  private createNaturalMaterials(): void {
    // 1. Meteora Sandstone Cliff Strata
    const cliffTex = this.generateCliffRockTextures();
    this.cliffMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: cliffTex.color,
        normalMap: cliffTex.normal,
        normalScale: new THREE.Vector2(1.4, 1.4),
        roughness: 0.9,
        metalness: 0.04
      })
    );

    // 2. Weathered Italian Limestone Masonry
    const stoneTex = this.generateStoneMasonryTextures();
    this.stoneWallMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: stoneTex.color,
        normalMap: stoneTex.normal,
        normalScale: new THREE.Vector2(1.15, 1.15),
        roughness: 0.88,
        metalness: 0.03
      })
    );

    // 3. Sun-Baked Tuscan Plaster / Stucco Wall
    const plasterTex = this.generatePlasterTextures();
    this.plasterWallMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: plasterTex.color,
        normalMap: plasterTex.normal,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughness: 0.85,
        metalness: 0.02
      })
    );

    // 4. Mediterranean Terracotta Clay Roof Tiles
    const tileTex = this.generateTerracottaTileTextures();
    this.terracottaMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: tileTex.color,
        normalMap: tileTex.normal,
        normalScale: new THREE.Vector2(1.3, 1.3),
        roughness: 0.78,
        metalness: 0.04
      })
    );

    // 5. Cobblestone Piazza
    const cobbleTex = this.generateCobblestoneTextures();
    this.cobbleMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: cobbleTex.color,
        normalMap: cobbleTex.normal,
        normalScale: new THREE.Vector2(1.1, 1.1),
        roughness: 0.88,
        metalness: 0.03
      })
    );

    // 6. Sun-Warmed Mediterranean Grass & Earth
    const grassTex = this.generateGrassTextures();
    this.grassMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: grassTex.color,
        normalMap: grassTex.normal,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughness: 0.94,
        metalness: 0.0
      })
    );

    // 7. Weathered Oak Wood
    const woodTex = this.generateWoodTextures();
    this.woodMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: woodTex.color,
        normalMap: woodTex.normal,
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughness: 0.82,
        metalness: 0.05
      })
    );

    this.bronzeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x6f6246,
        roughness: 0.42,
        metalness: 0.78
      })
    );

    this.cypressMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x2f4729,
        roughness: 0.9,
        metalness: 0.0
      })
    );

    this.shrubMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x4d6239,
        roughness: 0.92,
        metalness: 0.0
      })
    );
  }

  private generateCliffRockTextures(): { color: THREE.CanvasTexture; normal: THREE.CanvasTexture } {
    const s = 256;
    const colC = document.createElement('canvas');
    const hC = document.createElement('canvas');
    colC.width = hC.width = s;
    colC.height = hC.height = s;
    const cCtx = colC.getContext('2d')!;
    const hCtx = hC.getContext('2d')!;

    cCtx.fillStyle = '#73685c';
    cCtx.fillRect(0, 0, s, s);
    hCtx.fillStyle = '#808080';
    hCtx.fillRect(0, 0, s, s);

    // Horizontal eroded sandstone strata
    for (let y = 0; y < s; y += 6) {
      const tone = 92 + ((y * 17) % 34);
      cCtx.fillStyle = `rgb(${tone + 14}, ${tone + 4}, ${tone - 8})`;
      cCtx.fillRect(0, y, s, 6);
      hCtx.fillStyle = `rgb(${105 + ((y * 13) % 55)}, ${105 + ((y * 13) % 55)}, ${105 + ((y * 13) % 55)})`;
      hCtx.fillRect(0, y, s, 6);
    }

    // Vertical Meteora water-erosion fissures & crevices
    for (let i = 0; i < 65; i++) {
      const x = (i * 41) % s;
      const w = 2 + (i % 5);
      cCtx.fillStyle = i % 3 === 0 ? 'rgba(42, 37, 32, 0.42)' : 'rgba(155, 142, 122, 0.25)';
      cCtx.fillRect(x, 0, w, s);
      hCtx.fillStyle = i % 3 === 0 ? 'rgba(20, 20, 20, 0.65)' : 'rgba(220, 220, 220, 0.35)';
      hCtx.fillRect(x, 0, w, s);
    }

    // Fine mineral grain speckles
    for (let i = 0; i < 2400; i++) {
      const x = (i * 73) % s;
      const y = (i * 131) % s;
      cCtx.fillStyle = i % 2 === 0 ? 'rgba(35,30,26,0.22)' : 'rgba(182,168,148,0.18)';
      cCtx.fillRect(x, y, 2, 2);
      hCtx.fillStyle = i % 2 === 0 ? 'rgba(40,40,40,0.35)' : 'rgba(215,215,215,0.35)';
      hCtx.fillRect(x, y, 2, 2);
    }

    const color = this.trackTex(new THREE.CanvasTexture(colC));
    color.wrapS = color.wrapT = THREE.RepeatWrapping;
    color.repeat.set(4, 5);
    color.colorSpace = THREE.SRGBColorSpace;

    const normal = this.createNormalMap(hC, 2.2);
    normal.repeat.set(4, 5);
    return { color, normal };
  }

  private generateStoneMasonryTextures(): { color: THREE.CanvasTexture; normal: THREE.CanvasTexture } {
    const s = 256;
    const colC = document.createElement('canvas');
    const hC = document.createElement('canvas');
    colC.width = hC.width = s;
    colC.height = hC.height = s;
    const cCtx = colC.getContext('2d')!;
    const hCtx = hC.getContext('2d')!;

    cCtx.fillStyle = '#5c5348'; // recessed mortar
    cCtx.fillRect(0, 0, s, s);
    hCtx.fillStyle = '#202020';
    hCtx.fillRect(0, 0, s, s);

    const rows = 10;
    const rowH = s / rows;
    for (let r = 0; r < rows; r++) {
      let x = (r % 2) * -18;
      let idx = 0;
      while (x < s + 32) {
        const bw = 28 + ((r * 13 + idx * 19) % 24);
        const shade = 152 + ((r * 29 + idx * 17) % 36);
        const warm = (r + idx) % 3 === 0 ? 12 : 4;
        cCtx.fillStyle = `rgb(${shade + warm}, ${shade - 4}, ${shade - 22})`;
        cCtx.fillRect(x + 2, r * rowH + 2, bw - 3, rowH - 3);

        hCtx.fillStyle = `rgb(${175 + ((r * 7 + idx * 11) % 55)}, ${175 + ((r * 7 + idx * 11) % 55)}, ${175 + ((r * 7 + idx * 11) % 55)})`;
        hCtx.fillRect(x + 2, r * rowH + 2, bw - 3, rowH - 3);
        x += bw;
        idx++;
      }
    }

    // Subtle limestone weathering speckles
    for (let i = 0; i < 1200; i++) {
      const gx = (i * 59) % s;
      const gy = (i * 97) % s;
      cCtx.fillStyle = i % 2 === 0 ? 'rgba(55,48,40,0.16)' : 'rgba(225,214,195,0.14)';
      cCtx.fillRect(gx, gy, 2, 2);
    }

    const color = this.trackTex(new THREE.CanvasTexture(colC));
    color.wrapS = color.wrapT = THREE.RepeatWrapping;
    color.repeat.set(2, 2);
    color.colorSpace = THREE.SRGBColorSpace;
    const normal = this.createNormalMap(hC, 1.8);
    normal.repeat.set(2, 2);
    return { color, normal };
  }

  private generatePlasterTextures(): { color: THREE.CanvasTexture; normal: THREE.CanvasTexture } {
    const s = 256;
    const colC = document.createElement('canvas');
    const hC = document.createElement('canvas');
    colC.width = hC.width = s;
    colC.height = hC.height = s;
    const cCtx = colC.getContext('2d')!;
    const hCtx = hC.getContext('2d')!;

    cCtx.fillStyle = '#cbbba0';
    cCtx.fillRect(0, 0, s, s);
    hCtx.fillStyle = '#888888';
    hCtx.fillRect(0, 0, s, s);

    // Soft Mediterranean ochre & lime stucco blotches
    for (let i = 0; i < 45; i++) {
      const px = (i * 67) % s;
      const py = (i * 113) % s;
      const pr = 14 + (i % 5) * 10;
      const g = cCtx.createRadialGradient(px, py, 2, px, py, pr);
      g.addColorStop(0, i % 2 === 0 ? 'rgba(182, 152, 114, 0.24)' : 'rgba(228, 218, 198, 0.22)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      cCtx.fillStyle = g;
      cCtx.fillRect(px - pr, py - pr, pr * 2, pr * 2);

      hCtx.fillStyle = i % 2 === 0 ? 'rgba(155,155,155,0.22)' : 'rgba(95,95,95,0.22)';
      hCtx.beginPath();
      hCtx.arc(px, py, pr * 0.6, 0, Math.PI * 2);
      hCtx.fill();
    }

    const color = this.trackTex(new THREE.CanvasTexture(colC));
    color.wrapS = color.wrapT = THREE.RepeatWrapping;
    color.colorSpace = THREE.SRGBColorSpace;
    const normal = this.createNormalMap(hC, 1.1);
    return { color, normal };
  }

  private generateTerracottaTileTextures(): { color: THREE.CanvasTexture; normal: THREE.CanvasTexture } {
    const s = 256;
    const colC = document.createElement('canvas');
    const hC = document.createElement('canvas');
    colC.width = hC.width = s;
    colC.height = hC.height = s;
    const cCtx = colC.getContext('2d')!;
    const hCtx = hC.getContext('2d')!;

    cCtx.fillStyle = '#6e2e1d';
    cCtx.fillRect(0, 0, s, s);
    hCtx.fillStyle = '#202020';
    hCtx.fillRect(0, 0, s, s);

    const cols = 10;
    const rows = 8;
    const cw = s / cols;
    const rh = s / rows;
    const tilePalette = ['#a64b31', '#943f28', '#b85a3b', '#873823', '#ad5234'];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = c * cw;
        const y = r * rh;
        const base = tilePalette[(r * 3 + c * 5) % tilePalette.length];

        const cg = cCtx.createLinearGradient(x, y, x + cw, y);
        cg.addColorStop(0, '#5a2417');
        cg.addColorStop(0.45, base);
        cg.addColorStop(0.85, '#c26948');
        cg.addColorStop(1, '#4d1e13');
        cCtx.fillStyle = cg;
        cCtx.fillRect(x, y + 2, cw - 1, rh - 2);

        const hg = hCtx.createLinearGradient(x, y, x + cw, y);
        hg.addColorStop(0, '#282828');
        hg.addColorStop(0.5, '#eaeaea');
        hg.addColorStop(1, '#282828');
        hCtx.fillStyle = hg;
        hCtx.fillRect(x, y + 2, cw - 1, rh - 3);
      }
    }

    const color = this.trackTex(new THREE.CanvasTexture(colC));
    color.wrapS = color.wrapT = THREE.RepeatWrapping;
    color.repeat.set(2.5, 2.5);
    color.colorSpace = THREE.SRGBColorSpace;
    const normal = this.createNormalMap(hC, 2.0);
    normal.repeat.set(2.5, 2.5);
    return { color, normal };
  }

  private generateCobblestoneTextures(): { color: THREE.CanvasTexture; normal: THREE.CanvasTexture } {
    const s = 256;
    const colC = document.createElement('canvas');
    const hC = document.createElement('canvas');
    colC.width = hC.width = s;
    colC.height = hC.height = s;
    const cCtx = colC.getContext('2d')!;
    const hCtx = hC.getContext('2d')!;

    cCtx.fillStyle = '#4e4c42';
    cCtx.fillRect(0, 0, s, s);
    hCtx.fillStyle = '#222222';
    hCtx.fillRect(0, 0, s, s);

    const step = 24;
    for (let y = 0; y < s; y += step) {
      const ox = ((y / step) % 2) * (step * 0.5);
      for (let x = -step; x < s + step; x += step) {
        const tone = 128 + ((x * 7 + y * 13) % 34);
        cCtx.fillStyle = `rgb(${tone + 6}, ${tone + 2}, ${tone - 6})`;
        cCtx.fillRect(x + ox + 2, y + 2, step - 4, step - 4);
        hCtx.fillStyle = `rgb(${175 + ((x + y) % 50)}, ${175 + ((x + y) % 50)}, ${175 + ((x + y) % 50)})`;
        hCtx.fillRect(x + ox + 2, y + 2, step - 4, step - 4);
      }
    }

    const color = this.trackTex(new THREE.CanvasTexture(colC));
    color.wrapS = color.wrapT = THREE.RepeatWrapping;
    color.repeat.set(8, 8);
    color.colorSpace = THREE.SRGBColorSpace;
    const normal = this.createNormalMap(hC, 1.6);
    normal.repeat.set(8, 8);
    return { color, normal };
  }

  private generateGrassTextures(): { color: THREE.CanvasTexture; normal: THREE.CanvasTexture } {
    const s = 256;
    const colC = document.createElement('canvas');
    const hC = document.createElement('canvas');
    colC.width = hC.width = s;
    colC.height = hC.height = s;
    const cCtx = colC.getContext('2d')!;
    const hCtx = hC.getContext('2d')!;

    cCtx.fillStyle = '#5f6f3e';
    cCtx.fillRect(0, 0, s, s);
    hCtx.fillStyle = '#808080';
    hCtx.fillRect(0, 0, s, s);

    for (let i = 0; i < 2200; i++) {
      const x = (i * 53) % s;
      const y = (i * 107) % s;
      cCtx.fillStyle =
        i % 3 === 0 ? '#4d5d32' : i % 3 === 1 ? '#78844c' : '#857852';
      cCtx.fillRect(x, y, 3, 2);
      hCtx.fillStyle = i % 2 === 0 ? '#a8a8a8' : '#585858';
      hCtx.fillRect(x, y, 2, 2);
    }

    const color = this.trackTex(new THREE.CanvasTexture(colC));
    color.wrapS = color.wrapT = THREE.RepeatWrapping;
    color.repeat.set(6, 6);
    color.colorSpace = THREE.SRGBColorSpace;
    const normal = this.createNormalMap(hC, 0.9);
    normal.repeat.set(6, 6);
    return { color, normal };
  }

  private generateWoodTextures(): { color: THREE.CanvasTexture; normal: THREE.CanvasTexture } {
    const s = 256;
    const colC = document.createElement('canvas');
    const hC = document.createElement('canvas');
    colC.width = hC.width = s;
    colC.height = hC.height = s;
    const cCtx = colC.getContext('2d')!;
    const hCtx = hC.getContext('2d')!;

    cCtx.fillStyle = '#6c4d32';
    cCtx.fillRect(0, 0, s, s);
    hCtx.fillStyle = '#808080';
    hCtx.fillRect(0, 0, s, s);

    for (let x = 0; x < s; x += 3) {
      const d = (x * 19) % 28;
      cCtx.fillStyle = `rgb(${95 + d}, ${66 + Math.floor(d * 0.7)}, ${42 + Math.floor(d * 0.5)})`;
      cCtx.fillRect(x, 0, 3, s);
      hCtx.fillStyle = `rgb(${110 + d * 2}, ${110 + d * 2}, ${110 + d * 2})`;
      hCtx.fillRect(x, 0, 3, s);
    }

    const color = this.trackTex(new THREE.CanvasTexture(colC));
    color.wrapS = color.wrapT = THREE.RepeatWrapping;
    color.colorSpace = THREE.SRGBColorSpace;
    const normal = this.createNormalMap(hC, 1.2);
    return { color, normal };
  }

  private createInstancedMesh(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    transforms: InstanceTransform[],
    parent: THREE.Object3D,
    castShadow = false
  ): void {
    if (transforms.length === 0) return;
    const mesh = new THREE.InstancedMesh(geo, mat, transforms.length);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < transforms.length; i++) {
      const t = transforms[i];
      dummy.position.copy(t.pos);
      dummy.scale.copy(t.scale);
      dummy.rotation.set(t.rotX ?? 0, t.rotY ?? 0, t.rotZ ?? 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    parent.add(mesh);
  }

  /**
   * Sculpted organic vertical Meteora sandstone pillar extending deep into the cloud sea.
   */
  private createRockPillarGeometry(topRadius: number, height: number, seed: number): THREE.BufferGeometry {
    const radialSegs = 14;
    const heightSegs = 8;
    const geo = new THREE.CylinderGeometry(
      topRadius,
      topRadius * 1.48,
      height,
      radialSegs,
      heightSegs,
      false
    );

    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, z);
      if (r < 0.01) continue;

      const angle = Math.atan2(z, x);
      const yNorm = (y + height / 2) / height; // 0 bottom -> 1 top
      // Preserve flat circular top rim while sculpting organic rocky ledges along the cliff face
      const edgeKeep = yNorm > 0.96 ? 0.06 : 0.22;
      const crag =
        Math.sin(angle * 3 + seed) * 0.55 +
        Math.cos(angle * 5 - yNorm * 4 + seed * 1.7) * 0.35 +
        Math.sin(yNorm * 9 + seed) * 0.2;
      const scale = 1 + crag * edgeKeep;
      pos.setX(i, x * scale);
      pos.setZ(i, z * scale);
    }

    geo.computeVertexNormals();
    return this.trackGeo(geo);
  }

  private buildSkyCitadelWorld(): void {
    const cypressTrunkT: InstanceTransform[] = [];
    const cypressCrownT: InstanceTransform[] = [];
    const shrubT: InstanceTransform[] = [];
    const parapetT: InstanceTransform[] = [];

    const pillarBottomY = -125;

    // 1. Build all Meteora Rock Pillars & Hilltop Settlements
    for (let idx = 0; idx < this.pillars.length; idx++) {
      const p = this.pillars[idx];
      const pillarH = p.topY - pillarBottomY;
      const rockGeo = this.createRockPillarGeometry(p.radius, pillarH, idx * 3.17 + 1.1);
      const rockMesh = new THREE.Mesh(rockGeo, this.cliffMat);
      rockMesh.position.set(p.x, pillarBottomY + pillarH / 2, p.z);
      rockMesh.receiveShadow = true;
      rockMesh.userData.isBuilding = true;
      this.worldGroup.add(rockMesh);

      if (p.kind === 'distant') {
        // Distant misty silhouette spires with tiny ruined chapel cap
        const cap = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(p.radius * 0.45, 7, p.radius * 0.45)),
          this.stoneWallMat
        );
        cap.position.set(p.x, p.topY + 3.5, p.z);
        const capRoof = new THREE.Mesh(
          this.trackGeo(new THREE.ConeGeometry(p.radius * 0.36, 4.5, 4)),
          this.terracottaMat
        );
        capRoof.rotation.y = Math.PI / 4;
        capRoof.position.set(p.x, p.topY + 9.2, p.z);
        this.worldGroup.add(cap, capRoof);
        continue;
      }

      // Grassy & Cobblestone summit terrace
      const grassDisc = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(p.radius * 0.99, p.radius * 1.01, 0.7, 16)),
        p.kind === 'citadel' ? this.cobbleMat : this.grassMat
      );
      grassDisc.position.set(p.x, p.topY - 0.25, p.z);
      grassDisc.receiveShadow = true;
      grassDisc.userData.isBuilding = true;
      this.worldGroup.add(grassDisc);

      // Register summit floor + cliff cylinder inscribed AABB collider (allows landing & walking!)
      const halfSpan = p.radius * 0.88;
      this.colliders.push(
        new THREE.Box3(
          new THREE.Vector3(p.x - halfSpan, pillarBottomY, p.z - halfSpan),
          new THREE.Vector3(p.x + halfSpan, p.topY + 0.08, p.z + halfSpan)
        )
      );

      // Low weathered stone parapet blocks rimming parts of the cliff edge
      const rimCount = p.kind === 'citadel' ? 14 : 9;
      for (let r = 0; r < rimCount; r++) {
        const angle = (r / rimCount) * Math.PI * 2 + 0.22;
        // Leave openings where stone bridges attach on central citadel
        if (
          p.kind === 'citadel' &&
          (Math.abs(Math.sin(angle)) < 0.22 || Math.abs(Math.cos(angle)) < 0.22)
        ) {
          continue;
        }
        const rimR = p.radius * 0.88;
        parapetT.push({
          pos: new THREE.Vector3(
            p.x + Math.cos(angle) * rimR,
            p.topY + 0.65,
            p.z + Math.sin(angle) * rimR
          ),
          scale: new THREE.Vector3(4.6, 1.25, 0.85),
          rotY: -angle + Math.PI / 2
        });
      }

      // Populate Italian hilltop architecture according to pillar type
      if (p.kind === 'citadel') {
        this.buildMainCitadelVillage(p, cypressTrunkT, cypressCrownT, shrubT);
      } else if (p.kind === 'village') {
        this.buildHilltopHamlet(p, idx, cypressTrunkT, cypressCrownT, shrubT);
      } else if (p.kind === 'watchtower') {
        this.buildStoneWatchtower(p, idx, cypressTrunkT, cypressCrownT, shrubT);
      } else if (p.kind === 'ruin') {
        this.buildCrumblingRuins(p, idx, cypressTrunkT, cypressCrownT, shrubT);
      }
    }

    // 2. Build Long Narrow Arched Stone Viaduct Bridges (Civita di Bagnoregio signature!)
    this.buildArchedStoneBridge(this.pillars[0], this.pillars[1]);
    this.buildArchedStoneBridge(this.pillars[0], this.pillars[2]);
    this.buildArchedStoneBridge(this.pillars[0], this.pillars[3]);
    this.buildArchedStoneBridge(this.pillars[0], this.pillars[4]);
    this.buildArchedStoneBridge(this.pillars[1], this.pillars[5]);
    this.buildArchedStoneBridge(this.pillars[1], this.pillars[6]);

    // 3. Flush Instanced Foliage (Mediterranean Cypress Trees & Olive Shrubs) + Parapets
    this.createInstancedMesh(
      this.trackGeo(new THREE.BoxGeometry(1, 1, 1)),
      this.stoneWallMat,
      parapetT,
      this.worldGroup,
      true
    );
    this.createInstancedMesh(
      this.trackGeo(new THREE.CylinderGeometry(0.18, 0.28, 2.2, 6)),
      this.woodMat,
      cypressTrunkT,
      this.worldGroup,
      true
    );
    this.createInstancedMesh(
      this.trackGeo(new THREE.ConeGeometry(1.15, 7.2, 7)),
      this.cypressMat,
      cypressCrownT,
      this.worldGroup,
      true
    );
    this.createInstancedMesh(
      this.trackGeo(new THREE.DodecahedronGeometry(1.0, 0)),
      this.shrubMat,
      shrubT,
      this.worldGroup,
      true
    );
  }

  private buildMainCitadelVillage(
    p: PillarSpec,
    cypressTrunkT: InstanceTransform[],
    cypressCrownT: InstanceTransform[],
    shrubT: InstanceTransform[]
  ): void {
    // Central stone fountain / plaza monument (leaving clear combat & spawn arena around (0,0,12))
    const basin = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(3.2, 3.6, 1.1, 8)),
      this.stoneWallMat
    );
    basin.position.set(0, p.topY + 0.55, -2);
    basin.castShadow = true;
    basin.receiveShadow = true;
    basin.userData.isBuilding = true;
    const obelisk = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.42, 0.72, 4.4, 6)),
      this.stoneWallMat
    );
    obelisk.position.set(0, p.topY + 2.8, -2);
    obelisk.castShadow = true;
    this.worldGroup.add(basin, obelisk);

    // Tall Italian Bell Tower (鐘楼 / Campanile) overlooking the central square
    this.buildCampanileBellTower(p.x - 13, p.topY, p.z - 13);

    // Terracotta-roofed stone houses framing the courtyard (leaving clear sightlines to all 4 bridges)
    this.buildStoneHouse(p.x + 15, p.topY, p.z - 14, 9.5, 7.6, 8.2, -0.25, 'gable', true);
    this.buildStoneHouse(p.x + 17, p.topY, p.z + 12, 8.4, 6.4, 7.5, 0.4, 'hip', false);
    this.buildStoneHouse(p.x - 17, p.topY, p.z + 11, 8.8, 6.8, 7.6, -0.35, 'gable', false);
    this.buildStoneHouse(p.x - 19, p.topY, p.z - 1, 6.8, 5.6, 6.4, 0.15, 'hip', true);

    // Cypress trees & shrubs framing the piazza edges
    const treeSpots = [
      [-23, -18], [-25, 5], [-10, 22], [11, 22],
      [24, 3], [22, -19], [9, -24], [-9, -24]
    ];
    for (let i = 0; i < treeSpots.length; i++) {
      const [tx, tz] = treeSpots[i];
      const hScale = 0.85 + (i % 3) * 0.22;
      cypressTrunkT.push({
        pos: new THREE.Vector3(tx, p.topY + 1.0, tz),
        scale: new THREE.Vector3(1, hScale, 1)
      });
      cypressCrownT.push({
        pos: new THREE.Vector3(tx, p.topY + 1.4 + 3.4 * hScale, tz),
        scale: new THREE.Vector3(0.95, hScale, 0.95)
      });
      shrubT.push({
        pos: new THREE.Vector3(tx + 1.8, p.topY + 0.65, tz - 1.2),
        scale: new THREE.Vector3(1.1, 0.72, 1.0)
      });
    }
  }

  private buildCampanileBellTower(x: number, y: number, z: number): void {
    const g = new THREE.Group();
    g.position.set(x, y, z);

    const towerW = 6.2;
    const shaftH = 19.5;
    const shaft = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(towerW, shaftH, towerW)),
      this.stoneWallMat
    );
    shaft.position.y = shaftH / 2;
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    g.add(shaft);

    // Cornice ledge below belfry
    const cornice = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(towerW + 1.0, 0.85, towerW + 1.0)),
      this.stoneWallMat
    );
    cornice.position.y = shaftH + 0.4;
    g.add(cornice);

    // Open arched belfry corner pillars + bronze bell suspended inside!
    const belfryH = 5.0;
    const pillarGeo = this.trackGeo(new THREE.BoxGeometry(1.15, belfryH, 1.15));
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pil = new THREE.Mesh(pillarGeo, this.stoneWallMat);
        pil.position.set(sx * (towerW / 2 - 0.6), shaftH + 0.8 + belfryH / 2, sz * (towerW / 2 - 0.6));
        pil.castShadow = true;
        g.add(pil);
      }
    }

    const bell = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.45, 1.2, 1.8, 10)),
      this.bronzeMat
    );
    bell.position.y = shaftH + 3.4;
    g.add(bell);

    // Pyramidal terracotta belfry spire roof
    const spireH = 6.2;
    const spire = new THREE.Mesh(
      this.trackGeo(new THREE.ConeGeometry(towerW * 0.78, spireH, 4)),
      this.terracottaMat
    );
    spire.rotation.y = Math.PI / 4;
    spire.position.y = shaftH + 0.8 + belfryH + spireH / 2;
    spire.castShadow = true;
    g.add(spire);

    g.traverse((o) => {
      o.userData.isBuilding = true;
    });
    this.worldGroup.add(g);

    this.colliders.push(
      new THREE.Box3(
        new THREE.Vector3(x - towerW / 2, y, z - towerW / 2),
        new THREE.Vector3(x + towerW / 2, y + shaftH + 0.8, z + towerW / 2)
      )
    );
  }

  /**
   * Builds an authentic Italian hilltop house with stone/stucco walls, timber eaves,
   * pitched gable OR hipped terracotta tile roof, chimney, and wooden shuttered windows.
   */
  private buildStoneHouse(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    rotY: number,
    roofStyle: 'gable' | 'hip',
    usePlaster: boolean
  ): void {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = rotY;

    // Ground-floor stone foundation plinth
    const baseH = Math.min(2.4, h * 0.36);
    const baseMesh = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(w + 0.35, baseH, d + 0.35)),
      this.stoneWallMat
    );
    baseMesh.position.y = baseH / 2;
    baseMesh.castShadow = true;
    baseMesh.receiveShadow = true;
    g.add(baseMesh);

    // Upper stone or Tuscan plaster body
    const upperH = h - baseH;
    const body = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(w, upperH, d)),
      usePlaster ? this.plasterWallMat : this.stoneWallMat
    );
    body.position.y = baseH + upperH / 2;
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);

    // Recessed wooden window frames / shutters on front & back facades
    const shutterGeo = this.trackGeo(new THREE.BoxGeometry(1.3, 1.7, 0.25));
    for (const faceZ of [-d / 2 - 0.08, d / 2 + 0.08]) {
      for (const wx of [-w * 0.24, w * 0.24]) {
        const win = new THREE.Mesh(shutterGeo, this.woodMat);
        win.position.set(wx, baseH + upperH * 0.52, faceZ);
        g.add(win);
      }
    }

    // Timber eaves trim
    const eaves = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(w + 0.9, 0.32, d + 0.9)),
      this.woodMat
    );
    eaves.position.y = h + 0.14;
    g.add(eaves);

    // Pitched Gable (三角屋根) OR Hipped (寄棟屋根) Terracotta Tile Roof!
    const roofH = Math.max(2.6, Math.min(w, d) * 0.42);
    if (roofStyle === 'gable') {
      const prismGeo = this.trackGeo(new THREE.CylinderGeometry(0.05, 1, d + 1.2, 3));
      // Build clean triangular gable roof prism via ExtrudeGeometry
      prismGeo.dispose();
      const shape = new THREE.Shape();
      const hw = (w + 1.3) / 2;
      shape.moveTo(-hw, 0);
      shape.lineTo(0, roofH);
      shape.lineTo(hw, 0);
      shape.closePath();

      const gableGeo = this.trackGeo(
        new THREE.ExtrudeGeometry(shape, { depth: d + 1.1, bevelEnabled: false })
      );
      gableGeo.translate(0, 0, -(d + 1.1) / 2);
      const roof = new THREE.Mesh(gableGeo, this.terracottaMat);
      roof.position.y = h + 0.25;
      roof.castShadow = true;
      roof.receiveShadow = true;
      g.add(roof);
    } else {
      const hipGeo = this.trackGeo(new THREE.ConeGeometry(Math.hypot(w, d) * 0.56, roofH, 4));
      hipGeo.rotateY(Math.PI / 4);
      const roof = new THREE.Mesh(hipGeo, this.terracottaMat);
      roof.position.y = h + 0.25 + roofH / 2;
      roof.scale.set(w / Math.max(w, d) * 1.15, 1, d / Math.max(w, d) * 1.15);
      roof.castShadow = true;
      roof.receiveShadow = true;
      g.add(roof);
    }

    // Stone Chimney rising from terracotta roof
    const chimney = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(1.1, roofH + 1.4, 1.1)),
      this.stoneWallMat
    );
    chimney.position.set(w * 0.22, h + (roofH + 1.4) / 2, -d * 0.16);
    g.add(chimney);

    g.traverse((o) => {
      o.userData.isBuilding = true;
    });
    this.worldGroup.add(g);

    const boundR = Math.hypot(w, d) * 0.44;
    this.colliders.push(
      new THREE.Box3(
        new THREE.Vector3(x - boundR, y, z - boundR),
        new THREE.Vector3(x + boundR, y + h + roofH * 0.65, z + boundR)
      )
    );
  }

  private buildHilltopHamlet(
    p: PillarSpec,
    seed: number,
    cypressTrunkT: InstanceTransform[],
    cypressCrownT: InstanceTransform[],
    shrubT: InstanceTransform[]
  ): void {
    this.buildStoneHouse(
      p.x - 5.5,
      p.topY,
      p.z - 4.5,
      8.2,
      6.8,
      7.2,
      0.3 + seed * 0.4,
      'gable',
      true
    );
    this.buildStoneHouse(
      p.x + 6.5,
      p.topY,
      p.z + 4.0,
      7.4,
      5.8,
      6.8,
      -0.45 + seed * 0.3,
      'hip',
      false
    );

    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + seed;
      const r = p.radius * 0.72;
      const tx = p.x + Math.cos(a) * r;
      const tz = p.z + Math.sin(a) * r;
      cypressTrunkT.push({ pos: new THREE.Vector3(tx, p.topY + 1.0, tz), scale: new THREE.Vector3(1, 1, 1) });
      cypressCrownT.push({ pos: new THREE.Vector3(tx, p.topY + 4.8, tz), scale: new THREE.Vector3(0.9, 1.0, 0.9) });
      shrubT.push({ pos: new THREE.Vector3(tx + 1.4, p.topY + 0.6, tz + 1.1), scale: new THREE.Vector3(1.1, 0.7, 1.0) });
    }
  }

  private buildStoneWatchtower(
    p: PillarSpec,
    seed: number,
    cypressTrunkT: InstanceTransform[],
    cypressCrownT: InstanceTransform[],
    shrubT: InstanceTransform[]
  ): void {
    const towerR = 4.6;
    const towerH = 14.5;
    const cyl = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(towerR * 0.9, towerR, towerH, 10)),
      this.stoneWallMat
    );
    cyl.position.set(p.x, p.topY + towerH / 2, p.z);
    cyl.castShadow = true;
    cyl.receiveShadow = true;
    cyl.userData.isBuilding = true;
    this.worldGroup.add(cyl);

    // Conical terracotta roof cap on watchtower
    const roof = new THREE.Mesh(
      this.trackGeo(new THREE.ConeGeometry(towerR * 1.12, 4.8, 10)),
      this.terracottaMat
    );
    roof.position.set(p.x, p.topY + towerH + 2.4, p.z);
    roof.castShadow = true;
    roof.userData.isBuilding = true;
    this.worldGroup.add(roof);

    this.colliders.push(
      new THREE.Box3(
        new THREE.Vector3(p.x - towerR, p.topY, p.z - towerR),
        new THREE.Vector3(p.x + towerR, p.topY + towerH, p.z + towerR)
      )
    );

    for (let i = 0; i < 3; i++) {
      const a = i * 2.1 + seed;
      const tx = p.x + Math.cos(a) * (p.radius * 0.68);
      const tz = p.z + Math.sin(a) * (p.radius * 0.68);
      cypressTrunkT.push({ pos: new THREE.Vector3(tx, p.topY + 1.0, tz), scale: new THREE.Vector3(1, 0.95, 1) });
      cypressCrownT.push({ pos: new THREE.Vector3(tx, p.topY + 4.5, tz), scale: new THREE.Vector3(0.85, 0.95, 0.85) });
      shrubT.push({ pos: new THREE.Vector3(tx - 1.5, p.topY + 0.55, tz + 1.2), scale: new THREE.Vector3(1.2, 0.65, 1.1) });
    }
  }

  private buildCrumblingRuins(
    p: PillarSpec,
    seed: number,
    cypressTrunkT: InstanceTransform[],
    cypressCrownT: InstanceTransform[],
    shrubT: InstanceTransform[]
  ): void {
    // Weathered crumbling stone walls & broken arch colonnade
    const wallA = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(10.5, 4.6, 1.4)),
      this.stoneWallMat
    );
    wallA.position.set(p.x - 2, p.topY + 2.3, p.z - 5);
    wallA.rotation.y = seed * 0.5;
    wallA.userData.isBuilding = true;

    const wallB = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(7.2, 3.2, 1.3)),
      this.stoneWallMat
    );
    wallB.position.set(p.x + 5, p.topY + 1.6, p.z + 4);
    wallB.rotation.y = seed * 0.5 + 1.1;
    wallB.userData.isBuilding = true;

    // Broken stone archway
    const archGroup = new THREE.Group();
    archGroup.position.set(p.x, p.topY, p.z);
    archGroup.rotation.y = seed;
    const colGeo = this.trackGeo(new THREE.BoxGeometry(1.4, 7.2, 1.4));
    const colL = new THREE.Mesh(colGeo, this.stoneWallMat);
    colL.position.set(-3.2, 3.6, 0);
    const colR = new THREE.Mesh(colGeo, this.stoneWallMat);
    colR.position.set(3.2, 3.6, 0);
    const lintel = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(8.2, 1.35, 1.6)),
      this.stoneWallMat
    );
    lintel.position.set(0, 7.5, 0);
    archGroup.add(colL, colR, lintel);
    archGroup.traverse((o) => {
      o.userData.isBuilding = true;
    });

    this.worldGroup.add(wallA, wallB, archGroup);

    for (let i = 0; i < 4; i++) {
      const a = i * 1.55 + seed;
      const sx = p.x + Math.cos(a) * (p.radius * 0.65);
      const sz = p.z + Math.sin(a) * (p.radius * 0.65);
      shrubT.push({ pos: new THREE.Vector3(sx, p.topY + 0.65, sz), scale: new THREE.Vector3(1.3, 0.8, 1.2) });
      if (i % 2 === 0) {
        cypressTrunkT.push({ pos: new THREE.Vector3(sx + 1.8, p.topY + 1.0, sz), scale: new THREE.Vector3(1, 0.9, 1) });
        cypressCrownT.push({ pos: new THREE.Vector3(sx + 1.8, p.topY + 4.3, sz), scale: new THREE.Vector3(0.85, 0.9, 0.85) });
      }
    }
  }

  /**
   * Builds a narrow Civita di Bagnoregio style multi-arch stone viaduct bridge
   * spanning between two Meteora rock pillars, with stepped walkable colliders!
   */
  private buildArchedStoneBridge(a: PillarSpec, b: PillarSpec): void {
    const start = new THREE.Vector3(a.x, a.topY, a.z);
    const end = new THREE.Vector3(b.x, b.topY, b.z);
    const dir = new THREE.Vector3().subVectors(end, start);
    const fullDist = dir.length();
    const horizDir = new THREE.Vector3(dir.x, 0, dir.z).normalize();

    const pStart = start.clone().addScaledVector(horizDir, a.radius * 0.78);
    const pEnd = end.clone().addScaledVector(horizDir, -b.radius * 0.78);
    const spanVec = new THREE.Vector3().subVectors(pEnd, pStart);
    const spanLen = Math.max(8, spanVec.length());
    const yaw = Math.atan2(spanVec.x, spanVec.z);

    const bridgeW = 4.6;
    const segments = Math.max(4, Math.ceil(spanLen / 7.5));

    const deckGroup = new THREE.Group();
    const mid = pStart.clone().add(pEnd).multiplyScalar(0.5);
    const pitch = Math.atan2(pEnd.y - pStart.y, Math.hypot(pEnd.x - pStart.x, pEnd.z - pStart.z));

    deckGroup.position.copy(mid);
    deckGroup.rotation.order = 'YXZ';
    deckGroup.rotation.y = yaw;
    deckGroup.rotation.x = -pitch;

    // Stone cobblestone walkway deck
    const deck = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(bridgeW, 1.35, spanLen + 4)),
      this.cobbleMat
    );
    deck.position.y = -0.68;
    deck.receiveShadow = true;
    deck.castShadow = true;
    deckGroup.add(deck);

    // Low weathered stone side parapets
    const parapetGeo = this.trackGeo(new THREE.BoxGeometry(0.55, 1.05, spanLen + 3));
    const railL = new THREE.Mesh(parapetGeo, this.stoneWallMat);
    railL.position.set(-bridgeW / 2 + 0.28, 0.52, 0);
    const railR = new THREE.Mesh(parapetGeo, this.stoneWallMat);
    railR.position.set(bridgeW / 2 - 0.28, 0.52, 0);
    deckGroup.add(railL, railR);

    deckGroup.traverse((o) => {
      o.userData.isBuilding = true;
    });
    this.worldGroup.add(deckGroup);

    // Tall masonry viaduct piers + arched spandrels descending into the cloud sea
    const pierCount = Math.max(2, Math.floor(fullDist / 24));
    for (let i = 1; i <= pierCount; i++) {
      const t = i / (pierCount + 1);
      const px = THREE.MathUtils.lerp(pStart.x, pEnd.x, t);
      const py = THREE.MathUtils.lerp(pStart.y, pEnd.y, t);
      const pz = THREE.MathUtils.lerp(pStart.z, pEnd.z, t);
      const pierH = py - -115;

      const pier = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(bridgeW * 0.92, pierH, 2.6)),
        this.stoneWallMat
      );
      pier.position.set(px, -115 + pierH / 2 - 1.2, pz);
      pier.rotation.y = yaw;
      pier.userData.isBuilding = true;
      this.worldGroup.add(pier);

      // Decorative semicircular stone arch rib flanking the pier top
      const arch = new THREE.Mesh(
        this.trackGeo(new THREE.TorusGeometry(4.2, 0.72, 6, 12, Math.PI)),
        this.stoneWallMat
      );
      arch.position.set(px, py - 5.2, pz);
      arch.rotation.y = yaw + Math.PI / 2;
      this.worldGroup.add(arch);
    }

    // Stepped axis-aligned colliders along the bridge so player can smoothly walk/sprint across slopes
    for (let s = 0; s < segments; s++) {
      const t = (s + 0.5) / segments;
      const sx = THREE.MathUtils.lerp(pStart.x, pEnd.x, t);
      const sy = THREE.MathUtils.lerp(pStart.y, pEnd.y, t);
      const sz = THREE.MathUtils.lerp(pStart.z, pEnd.z, t);
      const pad = Math.max(bridgeW * 0.65, (spanLen / segments) * 0.65);
      this.colliders.push(
        new THREE.Box3(
          new THREE.Vector3(sx - pad, sy - 1.8, sz - pad),
          new THREE.Vector3(sx + pad, sy + 0.08, sz + pad)
        )
      );
    }
  }

  /**
   * Builds a slow-drifting sunlit Sea of Clouds (雲海) below the Meteora rock pillars.
   */
  private buildSeaOfClouds(): void {
    const cloudCanvas = document.createElement('canvas');
    cloudCanvas.width = 512;
    cloudCanvas.height = 512;
    const ctx = cloudCanvas.getContext('2d')!;

    ctx.clearRect(0, 0, 512, 512);
    for (let i = 0; i < 95; i++) {
      const cx = (i * 89 + 31) % 512;
      const cy = (i * 137 + 53) % 512;
      const cr = 36 + (i % 6) * 22;
      const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, cr);
      g.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
      g.addColorStop(0.55, 'rgba(235, 242, 252, 0.25)');
      g.addColorStop(1, 'rgba(220, 232, 248, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, cr, 0, Math.PI * 2);
      ctx.fill();
    }

    const cloudTex = this.trackTex(new THREE.CanvasTexture(cloudCanvas));
    cloudTex.wrapS = cloudTex.wrapT = THREE.RepeatWrapping;
    cloudTex.repeat.set(6, 6);
    cloudTex.colorSpace = THREE.SRGBColorSpace;

    this.cloudLayerMatA = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf4f7fc,
        map: cloudTex,
        transparent: true,
        opacity: 0.72,
        roughness: 1.0,
        metalness: 0.0,
        depthWrite: false
      })
    );
    this.cloudLayerMatB = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe2ebf5,
        map: cloudTex,
        transparent: true,
        opacity: 0.88,
        roughness: 1.0,
        metalness: 0.0,
        depthWrite: false
      })
    );

    const planeGeo = this.trackGeo(new THREE.PlaneGeometry(1100, 1100));
    const layerA = new THREE.Mesh(planeGeo, this.cloudLayerMatA);
    layerA.rotation.x = -Math.PI / 2;
    layerA.position.y = -28;

    const layerB = new THREE.Mesh(planeGeo, this.cloudLayerMatB);
    layerB.rotation.x = -Math.PI / 2;
    layerB.position.y = -42;

    this.cloudLayers.push(layerA, layerB);
    this.scene.add(layerA, layerB);

    // Soft drifting cloud-puff sprites weaving between the rock columns
    const puffCanvas = document.createElement('canvas');
    puffCanvas.width = 64;
    puffCanvas.height = 64;
    const pCtx = puffCanvas.getContext('2d')!;
    const pg = pCtx.createRadialGradient(32, 32, 4, 32, 32, 30);
    pg.addColorStop(0, 'rgba(255, 255, 255, 0.75)');
    pg.addColorStop(0.6, 'rgba(235, 244, 255, 0.3)');
    pg.addColorStop(1, 'rgba(220, 235, 255, 0)');
    pCtx.fillStyle = pg;
    pCtx.fillRect(0, 0, 64, 64);
    const puffTex = this.trackTex(new THREE.CanvasTexture(puffCanvas));
    puffTex.colorSpace = THREE.SRGBColorSpace;

    const count = 80;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 420;
      positions[i * 3 + 1] = -24 - Math.random() * 18;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 420;
    }
    this.cloudPuffPositions = positions;

    const puffGeo = this.trackGeo(new THREE.BufferGeometry());
    puffGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    this.cloudPuffMat = this.trackMat(
      new THREE.PointsMaterial({
        size: 46,
        map: puffTex,
        color: 0xf4f8ff,
        transparent: true,
        opacity: 0.48,
        depthWrite: false
      })
    );

    this.cloudPuffs = new THREE.Points(puffGeo, this.cloudPuffMat);
    this.cloudPuffs.frustumCulled = false;
    this.scene.add(this.cloudPuffs);
  }

  public update(dt: number): void {
    this.elapsed += dt;

    // Gentle drift of the Sea of Clouds below the rock towers
    if (this.cloudLayerMatA?.map) {
      this.cloudLayerMatA.map.offset.x = (this.elapsed * 0.008) % 1;
      this.cloudLayerMatA.map.offset.y = (this.elapsed * 0.005) % 1;
    }

    // Shift cloud sea tint naturally from sunlit white -> storm charcoal-crimson when Ancient Dragon arrives!
    const k = this.stormBlend;
    if (this.cloudLayerMatA && this.cloudLayerMatB && this.cloudPuffMat) {
      this.cloudLayerMatA.color.setRGB(
        THREE.MathUtils.lerp(0.96, 0.42, k),
        THREE.MathUtils.lerp(0.97, 0.2, k),
        THREE.MathUtils.lerp(0.99, 0.22, k)
      );
      this.cloudLayerMatB.color.setRGB(
        THREE.MathUtils.lerp(0.88, 0.25, k),
        THREE.MathUtils.lerp(0.92, 0.12, k),
        THREE.MathUtils.lerp(0.96, 0.15, k)
      );
      this.cloudPuffMat.color.copy(this.cloudLayerMatA.color);
    }

    if (this.cloudPuffs && this.cloudPuffPositions) {
      for (let i = 0; i < this.cloudPuffPositions.length; i += 3) {
        this.cloudPuffPositions[i] += dt * 2.2;
        if (this.cloudPuffPositions[i] > 210) this.cloudPuffPositions[i] = -210;
      }
      (this.cloudPuffs.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public dispose(): void {
    this.scene.remove(this.worldGroup);
    for (const c of this.cloudLayers) this.scene.remove(c);
    if (this.cloudPuffs) this.scene.remove(this.cloudPuffs);
    for (const g of this.disposableGeometries) g.dispose();
    for (const m of this.disposableMaterials) m.dispose();
    for (const t of this.disposableTextures) t.dispose();
    this.disposableGeometries.length = 0;
    this.disposableMaterials.length = 0;
    this.disposableTextures.length = 0;
  }
}
