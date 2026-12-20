import * as THREE from 'three';

const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldDirection;
void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldDirection = normalize(position);
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uTopColor;
uniform vec3 uHorizonColor;
uniform vec3 uSunDir;
uniform float uStormFactor;
uniform float uLightningFlash;
uniform float uTime;
varying vec3 vWorldDirection;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float value = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    value += amp * noise(p);
    p = rot * p * 2.04;
    amp *= 0.5;
  }
  return value;
}

void main() {
  vec3 dir = normalize(vWorldDirection);
  float h = clamp(dir.y, 0.0, 1.0);

  // Smooth atmospheric sky gradient (Mediterranean cerulean blue <-> crimson storm sky)
  vec3 col = mix(uHorizonColor, uTopColor, pow(h, 0.52));

  // Warm sun disc & soft atmospheric scatter in clear daylight
  float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
  float sunGlow = pow(sunDot, 12.0) * 0.32 + pow(sunDot, 220.0) * 1.1;
  vec3 daySunCol = vec3(1.0, 0.94, 0.82);
  vec3 stormSunCol = vec3(0.95, 0.25, 0.14);
  col += mix(daySunCol, stormSunCol, uStormFactor) * sunGlow * (1.0 - uStormFactor * 0.45);

  // Soft horizon haze band (natural Mediterranean mist / fiery storm horizon)
  float horizonMist = exp(-abs(dir.y) * 6.0);
  vec3 dayHaze = vec3(0.76, 0.86, 0.95);
  vec3 stormHaze = vec3(0.72, 0.14, 0.11);
  col = mix(col, mix(dayHaze, stormHaze, uStormFactor), horizonMist * 0.62);

  // Multi-octave FBM clouds (soft white cumulus by day -> brooding charcoal-crimson thunderheads in raid)
  if (dir.y > -0.05) {
    vec2 cloudUv = dir.xz / (h + 0.26) * 1.05;
    float n1 = fbm(cloudUv + vec2(uTime * 0.018, -uTime * 0.012));
    float n2 = fbm(cloudUv * 2.0 - vec2(uTime * 0.032, uTime * 0.02) + n1 * 0.85);
    float mask = smoothstep(0.0, 0.25, h);

    // Daylight wispy cumulus clouds
    float dayCloudAmt = smoothstep(0.48, 0.82, n2) * mask * 0.62;
    vec3 dayCloudCol = mix(vec3(0.84, 0.90, 0.96), vec3(1.0, 0.99, 0.96), smoothstep(0.45, 0.85, n1));

    // Storm thunderclouds: dark charcoal tops with deep crimson sunset underbelly + lightning flash
    float stormCloudAmt = smoothstep(0.28, 0.78, n2) * mask * 0.94;
    vec3 stormDark = vec3(0.09, 0.06, 0.08);
    vec3 stormCrimson = vec3(0.56, 0.11, 0.09);
    vec3 stormFire = vec3(0.92, 0.28, 0.15);
    float rim = smoothstep(0.38, 0.88, n1) * (1.0 - h * 0.5);
    vec3 stormCloudCol = mix(stormDark, stormCrimson, rim);
    stormCloudCol += stormFire * smoothstep(0.65, 0.94, n1) * (0.4 + uLightningFlash * 1.2);

    vec3 cloudCol = mix(dayCloudCol, stormCloudCol, uStormFactor);
    float cloudAmt = mix(dayCloudAmt, stormCloudAmt, uStormFactor);
    col = mix(col, cloudCol, cloudAmt);

    if (uLightningFlash > 0.01) {
      col += vec3(1.0, 0.62, 0.45) * smoothstep(0.45, 0.85, n2) * mask * uLightningFlash * 0.55;
    }
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

interface SkyLightningBolt {
  line: THREE.LineSegments;
  age: number;
  maxAge: number;
}

const EMBER_COUNT = 240;
const EMBER_BOX = 140;
const EMBER_HEIGHT = 95;

/**
 * Natural Mediterranean Daylight Atmosphere with Atmospheric Perspective Fog,
 * Soft Sunlight Shadows, and Smooth Transition to Crimson Storm Clouds + Lightning
 * during Ancient Dragon Raids.
 */
export class AtmosphereController {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly skyMesh: THREE.Mesh;
  private readonly skyMaterial: THREE.ShaderMaterial;
  private readonly fog: THREE.FogExp2;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;

  private readonly dayEnvRT: THREE.WebGLRenderTarget;
  private readonly stormEnvRT: THREE.WebGLRenderTarget;
  private usingStormEnv = false;

  // Storm embers / drifting ash during Ancient Dragon Raid
  private readonly emberPoints: THREE.Points;
  private readonly emberGeo: THREE.BufferGeometry;
  private readonly emberMat: THREE.PointsMaterial;
  private readonly emberTex: THREE.CanvasTexture;
  private readonly emberPositions: Float32Array;
  private readonly emberSeeds: Float32Array;

  private readonly skyBolts: SkyLightningBolt[] = [];
  private nextBoltTimer = 2.6;
  private lightningFlash = 0;

  private stormBlend = 0;
  private targetStorm = 0;
  private elapsed = 0;

  // Clear Mediterranean Daylight Palette (Meteora / Civita)
  private readonly dayTop = new THREE.Color(0x2867a8);
  private readonly dayHorizon = new THREE.Color(0xbcd4ea);
  private readonly dayFog = new THREE.Color(0xb6cee3);
  private readonly dayHemiSky = new THREE.Color(0x9ac3eb);
  private readonly dayHemiGround = new THREE.Color(0x7c6f5c);
  private readonly daySun = new THREE.Color(0xfff1d6);
  private readonly dayFill = new THREE.Color(0x9bc0e0);

  // Ancient Dragon Raid Storm Palette (Dark Storm Clouds + Crimson Sunset)
  private readonly stormTop = new THREE.Color(0x160b10);
  private readonly stormHorizon = new THREE.Color(0x7d1c16);
  private readonly stormFog = new THREE.Color(0x3a1214);
  private readonly stormHemiSky = new THREE.Color(0xc94232);
  private readonly stormHemiGround = new THREE.Color(0x2b1818);
  private readonly stormSun = new THREE.Color(0xff6b42);
  private readonly stormFill = new THREE.Color(0x883838);

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;

    // Atmospheric perspective haze making distant Meteora rock pillars fade naturally into blue-white mist
    this.fog = new THREE.FogExp2(this.dayFog.getHex(), 0.0033);
    this.scene.fog = this.fog;
    this.scene.background = this.dayHorizon.clone();

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    this.dayEnvRT = this.createEnvMap(pmrem, false);
    this.stormEnvRT = this.createEnvMap(pmrem, true);
    pmrem.dispose();

    this.scene.environment = this.dayEnvRT.texture;
    this.scene.environmentIntensity = 0.55;

    const sunDir = new THREE.Vector3(0.55, 0.52, -0.65).normalize();

    this.skyMaterial = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      uniforms: {
        uTopColor: { value: this.dayTop.clone() },
        uHorizonColor: { value: this.dayHorizon.clone() },
        uSunDir: { value: sunDir },
        uStormFactor: { value: 0 },
        uLightningFlash: { value: 0 },
        uTime: { value: 0 }
      },
      side: THREE.BackSide,
      depthWrite: false
    });

    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(760, 32, 20), this.skyMaterial);
    this.skyMesh.frustumCulled = false;
    this.scene.add(this.skyMesh);

    this.hemiLight = new THREE.HemisphereLight(
      this.dayHemiSky.getHex(),
      this.dayHemiGround.getHex(),
      0.92
    );
    this.scene.add(this.hemiLight);

    // Warm Mediterranean sunlight with soft shadows on the central citadel village
    this.sunLight = new THREE.DirectionalLight(this.daySun.getHex(), 1.85);
    this.sunLight.position.set(110, 125, -130);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 360;
    const d = 95;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0008;
    this.scene.add(this.sunLight);

    this.fillLight = new THREE.DirectionalLight(this.dayFill.getHex(), 0.48);
    this.fillLight.position.set(-90, 55, 110);
    this.scene.add(this.fillLight);

    // Storm embers / drifting ash particles (visible during Ancient Dragon Raid)
    this.emberTex = this.createEmberTexture();
    this.emberPositions = new Float32Array(EMBER_COUNT * 3);
    this.emberSeeds = new Float32Array(EMBER_COUNT * 3);
    const colors = new Float32Array(EMBER_COUNT * 3);
    for (let i = 0; i < EMBER_COUNT; i++) {
      this.emberPositions[i * 3] = (Math.random() - 0.5) * EMBER_BOX;
      this.emberPositions[i * 3 + 1] = Math.random() * EMBER_HEIGHT;
      this.emberPositions[i * 3 + 2] = (Math.random() - 0.5) * EMBER_BOX;

      this.emberSeeds[i * 3] = 2.4 + Math.random() * 4.0;
      this.emberSeeds[i * 3 + 1] = Math.random() * Math.PI * 2;
      this.emberSeeds[i * 3 + 2] = 0.7 + Math.random() * 1.4;

      const warm = Math.random();
      colors[i * 3] = 1.0;
      colors[i * 3 + 1] = 0.3 + warm * 0.45;
      colors[i * 3 + 2] = 0.08 + warm * 0.1;
    }

    this.emberGeo = new THREE.BufferGeometry();
    this.emberGeo.setAttribute('position', new THREE.BufferAttribute(this.emberPositions, 3));
    this.emberGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.emberMat = new THREE.PointsMaterial({
      size: 1.15,
      map: this.emberTex,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this.emberPoints = new THREE.Points(this.emberGeo, this.emberMat);
    this.emberPoints.frustumCulled = false;
    this.scene.add(this.emberPoints);
  }

  private createEnvMap(pmrem: THREE.PMREMGenerator, storm: boolean): THREE.WebGLRenderTarget {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createLinearGradient(0, 0, 0, c.height);
    if (storm) {
      g.addColorStop(0.0, '#180d12');
      g.addColorStop(0.38, '#7a2018');
      g.addColorStop(0.54, '#b84226');
      g.addColorStop(0.65, '#3b2420');
      g.addColorStop(1.0, '#1e1616');
    } else {
      g.addColorStop(0.0, '#2e6cb0');
      g.addColorStop(0.42, '#a8c8e8');
      g.addColorStop(0.55, '#eef3f8');
      g.addColorStop(0.66, '#8b7e6b');
      g.addColorStop(1.0, '#5c5548');
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, c.width, c.height);

    const tex = new THREE.CanvasTexture(c);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    const rt = pmrem.fromEquirectangular(tex);
    tex.dispose();
    return rt;
  }

  private createEmberTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 28);
    g.addColorStop(0, 'rgba(255, 245, 210, 1)');
    g.addColorStop(0.4, 'rgba(255, 130, 48, 0.8)');
    g.addColorStop(1, 'rgba(200, 30, 18, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  public setBossActive(active: boolean): void {
    this.targetStorm = active ? 1 : 0;
  }

  public getCrimsonBlend(): number {
    return this.stormBlend;
  }

  private spawnStormLightning(cameraPos: THREE.Vector3): void {
    const angle = Math.random() * Math.PI * 2;
    const dist = 165 + Math.random() * 140;
    const topX = cameraPos.x + Math.cos(angle) * dist;
    const topZ = cameraPos.z + Math.sin(angle) * dist;
    const topY = 180 + Math.random() * 50;
    const botY = 20 + Math.random() * 45;

    const segs: number[] = [];
    let curr = new THREE.Vector3(topX, topY, topZ);
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const next = new THREE.Vector3(
        topX + (Math.random() - 0.5) * 32 * Math.sin(t * Math.PI),
        THREE.MathUtils.lerp(topY, botY, t),
        topZ + (Math.random() - 0.5) * 32 * Math.sin(t * Math.PI)
      );
      segs.push(curr.x, curr.y, curr.z, next.x, next.y, next.z);
      if (i >= 3 && i <= 8 && Math.random() > 0.55) {
        let bCurr = next.clone();
        const dx = (Math.random() - 0.5) * 26;
        const dz = (Math.random() - 0.5) * 26;
        for (let b = 1; b <= 3; b++) {
          const bNext = new THREE.Vector3(
            bCurr.x + dx * 0.45,
            bCurr.y - 14,
            bCurr.z + dz * 0.45
          );
          segs.push(bCurr.x, bCurr.y, bCurr.z, bNext.x, bNext.y, bNext.z);
          bCurr = bNext;
        }
      }
      curr = next;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0xffd2b8,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending
    });
    const line = new THREE.LineSegments(geo, mat);
    this.scene.add(line);
    this.skyBolts.push({ line, age: 0, maxAge: 0.28 + Math.random() * 0.14 });
    this.lightningFlash = 0.9;
  }

  public update(dt: number, cameraPos: THREE.Vector3): void {
    this.elapsed += dt;
    this.skyMesh.position.copy(cameraPos);

    const speed = this.targetStorm > this.stormBlend ? 0.85 : 0.65;
    this.stormBlend = THREE.MathUtils.lerp(
      this.stormBlend,
      this.targetStorm,
      1 - Math.exp(-speed * dt)
    );
    const k = this.stormBlend;

    const wantStormEnv = k > 0.45;
    if (wantStormEnv !== this.usingStormEnv) {
      this.usingStormEnv = wantStormEnv;
      this.scene.environment = wantStormEnv ? this.stormEnvRT.texture : this.dayEnvRT.texture;
    }

    this.lightningFlash = Math.max(0, this.lightningFlash - dt * 3.5);
    if (k > 0.4) {
      this.nextBoltTimer -= dt;
      if (this.nextBoltTimer <= 0) {
        this.spawnStormLightning(cameraPos);
        this.nextBoltTimer = 2.0 + Math.random() * 3.2;
      }
    }

    for (let i = this.skyBolts.length - 1; i >= 0; i--) {
      const bolt = this.skyBolts[i];
      bolt.age += dt;
      const t = bolt.age / bolt.maxAge;
      if (t >= 1) {
        this.scene.remove(bolt.line);
        bolt.line.geometry.dispose();
        (bolt.line.material as THREE.Material).dispose();
        this.skyBolts.splice(i, 1);
      } else {
        (bolt.line.material as THREE.LineBasicMaterial).opacity =
          (1 - t) * (Math.sin(bolt.age * 70) > -0.3 ? 1 : 0.35);
      }
    }

    this.skyMaterial.uniforms.uTopColor.value.copy(this.dayTop).lerp(this.stormTop, k);
    this.skyMaterial.uniforms.uHorizonColor.value.copy(this.dayHorizon).lerp(this.stormHorizon, k);
    this.skyMaterial.uniforms.uStormFactor.value = k;
    this.skyMaterial.uniforms.uLightningFlash.value = this.lightningFlash;
    this.skyMaterial.uniforms.uTime.value = this.elapsed;

    this.fog.color.copy(this.dayFog).lerp(this.stormFog, k);
    this.fog.density = THREE.MathUtils.lerp(0.0031, 0.0041, k);
    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.copy(this.dayHorizon).lerp(this.stormHorizon, k);
    }

    this.hemiLight.color.copy(this.dayHemiSky).lerp(this.stormHemiSky, k);
    this.hemiLight.groundColor.copy(this.dayHemiGround).lerp(this.stormHemiGround, k);
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.95, 0.82, k) + this.lightningFlash * 0.4;

    this.sunLight.color.copy(this.daySun).lerp(this.stormSun, k);
    this.sunLight.intensity = THREE.MathUtils.lerp(1.85, 1.35, k) + this.lightningFlash * 0.6;
    this.fillLight.color.copy(this.dayFill).lerp(this.stormFill, k);

    this.emberMat.opacity = Math.min(0.85, k * 0.85);
    this.emberPoints.visible = k > 0.05;
    if (this.emberPoints.visible) {
      const half = EMBER_BOX * 0.5;
      for (let i = 0; i < EMBER_COUNT; i++) {
        const idx = i * 3;
        let x = this.emberPositions[idx] + Math.sin(this.elapsed * 1.4 + this.emberSeeds[idx + 1]) * this.emberSeeds[idx + 2] * dt * 2.2;
        let y = this.emberPositions[idx + 1] + this.emberSeeds[idx] * dt;
        let z = this.emberPositions[idx + 2] + Math.cos(this.elapsed * 1.2 + this.emberSeeds[idx + 1]) * this.emberSeeds[idx + 2] * dt * 2.2;
        if (y > cameraPos.y + EMBER_HEIGHT * 0.65) {
          y = cameraPos.y - EMBER_HEIGHT * 0.35;
          x = cameraPos.x + (Math.random() - 0.5) * EMBER_BOX;
          z = cameraPos.z + (Math.random() - 0.5) * EMBER_BOX;
        }
        if (x - cameraPos.x > half) x -= EMBER_BOX;
        else if (x - cameraPos.x < -half) x += EMBER_BOX;
        if (z - cameraPos.z > half) z -= EMBER_BOX;
        else if (z - cameraPos.z < -half) z += EMBER_BOX;
        this.emberPositions[idx] = x;
        this.emberPositions[idx + 1] = y;
        this.emberPositions[idx + 2] = z;
      }
      this.emberGeo.attributes.position.needsUpdate = true;
    }
  }

  public dispose(): void {
    for (const bolt of this.skyBolts) {
      this.scene.remove(bolt.line);
      bolt.line.geometry.dispose();
      (bolt.line.material as THREE.Material).dispose();
    }
    this.skyBolts.length = 0;
    this.scene.remove(this.skyMesh, this.emberPoints);
    this.skyMesh.geometry.dispose();
    this.skyMaterial.dispose();
    this.emberGeo.dispose();
    this.emberMat.dispose();
    this.emberTex.dispose();
    this.dayEnvRT.dispose();
    this.stormEnvRT.dispose();
  }
}
