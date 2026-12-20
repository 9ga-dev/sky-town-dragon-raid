import './style.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

import { GameStateStore } from './state/GameStateStore';
import { SoundEngine } from './audio/SoundEngine';
import { AtmosphereController } from './world/AtmosphereController';
import { CityBuilder } from './world/CityBuilder';
import { PlayerController } from './player/PlayerController';
import { TouchController } from './player/TouchController';
import { WeaponSystem, type HitTargetResult } from './weapons/WeaponSystem';
import { EnemyManager } from './entities/EnemyManager';
import { DragonBoss } from './entities/DragonBoss';
import { HudController, type BloomPreset, type QualityPreset } from './ui/HudController';

// Subtle natural bloom affecting only sun/fire highlights (no neon/plastic look)
const BLOOM_PRESETS: Record<
  Exclude<BloomPreset, 'off'>,
  { strength: number; radius: number; threshold: number }
> = {
  strong: { strength: 0.36, radius: 0.4, threshold: 0.8 },
  medium: { strength: 0.24, radius: 0.35, threshold: 0.86 },
  weak: { strength: 0.14, radius: 0.3, threshold: 0.9 }
};

class SkyCitadelGame {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;

  private qualityPreset: QualityPreset = 'high';
  private bloomPreset: BloomPreset = 'medium';

  private readonly store = new GameStateStore();
  private readonly sound = new SoundEngine();
  private readonly atmosphere: AtmosphereController;
  private readonly city: CityBuilder;
  private readonly player: PlayerController;
  private readonly touch: TouchController;
  private readonly enemies: EnemyManager;
  private readonly dragon: DragonBoss;
  private readonly weapons: WeaponSystem;
  private readonly hud: HudController;

  private readonly clock = new THREE.Clock();
  private titleOrbitAngle = 0.65;

  constructor() {
    this.canvas = document.getElementById('game-canvas') as HTMLCanvasElement;

    const { width, height } = this.getViewportSize();

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: false,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(74, width / height, 0.1, 1100);
    this.scene.add(this.camera);

    // Subtle sunlight & fire highlight bloom
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      BLOOM_PRESETS.medium.strength,
      BLOOM_PRESETS.medium.radius,
      BLOOM_PRESETS.medium.threshold
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    this.atmosphere = new AtmosphereController(this.scene, this.renderer);

    this.city = new CityBuilder(this.scene, this.camera, this.renderer, {
      onModeChange: (mode) => {
        this.store.setCityMode(mode);
        this.hud.setLoadingProgress(100, '天空町（メテオラ×チヴィタ）の準備が完了しました');
        this.hud.finishLoading();
      }
    });

    this.enemies = new EnemyManager(this.scene, this.store, this.city, this.sound);
    this.dragon = new DragonBoss(this.scene, this.store, this.sound);

    this.weapons = new WeaponSystem(this.scene, this.camera, this.store, this.sound, {
      getShootableTargets: () => {
        const targets: THREE.Object3D[] = [
          ...this.city.getRaycastTargets(),
          this.enemies.getShootableRoot()
        ];
        if (this.dragon.isActive()) {
          targets.push(this.dragon.getShootableRoot());
        }
        return targets;
      },
      applyHitDamage: (hit: HitTargetResult, damage: number) => {
        if (hit.kind === 'enemy' && hit.enemyId) {
          this.enemies.damageEnemy(hit.enemyId, damage);
        } else if (hit.kind === 'boss') {
          this.dragon.applyHit(damage, hit.weakPointId, hit.point);
        }
      },
      applyAreaDamage: (center: THREE.Vector3, radius: number, maxDamage: number) => {
        this.enemies.applyAreaDamage(center, radius, maxDamage);
        this.dragon.applyAreaDamage(center, radius, maxDamage);
      },
      getWorldColliders: () => this.city.getColliders()
    });

    this.player = new PlayerController(
      this.camera,
      this.canvas,
      this.scene,
      this.store,
      this.city,
      this.sound,
      {
        onPointerLockChange: (locked) => {
          const phase = this.store.getPhase();
          if (!locked && phase === 'playing' && !this.touch.isEnabled()) {
            this.store.setPhase('paused');
          }
        },
        onWeaponScroll: (delta) => this.weapons.cycleWeapon(delta),
        onWeaponHotkey: (slot) => this.weapons.selectBySlot(slot)
      }
    );

    this.touch = new TouchController({
      onMove: (x, y) => this.player.setTouchMove(x, y),
      onLookDelta: (dx, dy) => this.player.addTouchLookDelta(dx, dy),
      onFireChange: (held) => this.player.setTouchFire(held),
      onJumpChange: (held) => this.player.setTouchJump(held),
      onGrapple: () => this.player.triggerGrappleFromTouch(),
      onCycleWeapon: () => this.weapons.cycleWeapon(1)
    });

    this.player.setTouchMode(this.touch.isEnabled());
    document.body.classList.toggle('touch-ui-active', this.touch.isEnabled());

    this.hud = new HudController(this.store, {
      onStartSolo: () => this.startSoloSession(),
      onPauseRequest: () => {
        if (this.store.getPhase() === 'playing') {
          this.player.exitPointerLock();
          this.store.setPhase('paused');
        }
      },
      onResume: () => {
        this.store.setPhase('playing');
        if (!this.touch.isEnabled()) {
          this.player.requestPointerLock();
        }
      },
      onReturnTitle: () => {
        this.player.exitPointerLock();
        this.touch.releaseAllInputs();
        this.enemies.reset();
        this.dragon.reset();
        this.weapons.reset();
        this.atmosphere.setBossActive(false);
        this.store.setPhase('title');
      },
      onRetry: () => this.startSoloSession(),
      onSensitivityChange: (value) => this.player.setSensitivity(value),
      onBloomPresetChange: (preset) => this.applyBloomPreset(preset),
      onExposureChange: (value) => {
        this.renderer.toneMappingExposure = value;
      },
      onVolumeChange: (volume01) => {
        this.sound.setVolume(volume01);
      },
      onToggleQuality: () => {
        this.qualityPreset = this.qualityPreset === 'high' ? 'low' : 'high';
        this.applyQualityPreset();
        return this.qualityPreset;
      },
      onToggleMute: () => {
        const nextMuted = !this.sound.isMuted();
        this.sound.setMuted(nextMuted);
        return nextMuted;
      },
      onToggleCityMode: () => {
        this.hud.showToast(
          '天空町（メテオラ×チヴィタ）',
          '岩塔群・石造りの町並み・雲海マップで稼働中です。',
          'info'
        );
      },
      onToggleTouchUI: () => {
        const nextEnabled = !this.touch.isEnabled();
        this.touch.setEnabled(nextEnabled, this.store.getPhase() === 'playing');
        this.player.setTouchMode(nextEnabled);
        document.body.classList.toggle('touch-ui-active', nextEnabled);
        return nextEnabled;
      },
      onToggleFullscreen: () => this.toggleFullscreen()
    });

    this.hud.syncTouchButtonLabel(this.touch.isEnabled());

    this.store.subscribe((snap) => {
      this.touch.syncVisibility(snap.phase === 'playing');
      this.touch.updateWeaponLabel(this.hud.getWeaponShortLabel(snap.player.weapon));
      if (snap.phase === 'gameover') {
        this.player.exitPointerLock();
      }
    });

    window.addEventListener('resize', () => this.onResize());
    document.addEventListener('fullscreenchange', () => {
      this.hud.syncFullscreenState(Boolean(document.fullscreenElement));
      this.onResize();
    });

    this.hud.setLoadingProgress(50, '岩塔・石造りの町・雲海を構築しています...');
    this.city.initialize();

    this.animate();
  }

  private getViewportSize(): { width: number; height: number } {
    const parent = this.canvas.parentElement;
    const width = Math.max(1, parent?.clientWidth || window.innerWidth);
    const height = Math.max(1, parent?.clientHeight || window.innerHeight);
    return { width, height };
  }

  private toggleFullscreen(): void {
    if (!document.fullscreenEnabled) {
      this.hud.showToast(
        'フルスクリーン非対応環境',
        'このブラウザまたは埋め込み環境ではフルスクリーン切替が制限されています。',
        'info'
      );
      return;
    }

    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {
        this.hud.showToast(
          'フルスクリーン切替に失敗しました',
          'ブラウザの許可設定をご確認ください。',
          'warning'
        );
      });
    } else {
      document.exitFullscreen().catch(() => {
        // ignore exit rejection
      });
    }
  }

  private startSoloSession(): void {
    this.sound.unlock();
    this.enemies.reset();
    this.dragon.reset();
    this.weapons.reset();
    this.atmosphere.setBossActive(false);

    this.store.startSoloGame();
    this.player.resetPosition();
    if (!this.touch.isEnabled()) {
      this.player.requestPointerLock();
    }
  }

  private applyBloomPreset(preset: BloomPreset): void {
    this.bloomPreset = preset;
    if (preset === 'off') {
      this.bloomPass.enabled = false;
      return;
    }
    const cfg = BLOOM_PRESETS[preset];
    this.bloomPass.enabled = true;
    this.bloomPass.strength = this.qualityPreset === 'low' ? cfg.strength * 0.8 : cfg.strength;
    this.bloomPass.radius = cfg.radius;
    this.bloomPass.threshold = cfg.threshold;
  }

  private applyQualityPreset(): void {
    const dpr =
      this.qualityPreset === 'high' ? Math.min(window.devicePixelRatio, 1.5) : 1.0;
    this.renderer.setPixelRatio(dpr);
    this.composer.setPixelRatio(dpr);
    this.renderer.shadowMap.enabled = this.qualityPreset === 'high';
    this.applyBloomPreset(this.bloomPreset);
    this.onResize();
  }

  private onResize(): void {
    const { width, height } = this.getViewportSize();
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
    const bloomScale = this.qualityPreset === 'low' ? 0.5 : 1.0;
    this.bloomPass.setSize(Math.floor(width * bloomScale), Math.floor(height * bloomScale));
  }

  private animate = (): void => {
    requestAnimationFrame(this.animate);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const phase = this.store.getPhase();

    if (phase === 'title') {
      this.weapons.setVisible(false);
      // Scenic slow orbit showcasing the Meteora pillars, Civita bell tower, and Sea of Clouds
      this.titleOrbitAngle += dt * 0.1;
      const radius = 86;
      this.camera.position.set(
        Math.cos(this.titleOrbitAngle) * radius,
        36 + Math.sin(this.titleOrbitAngle * 1.4) * 5,
        Math.sin(this.titleOrbitAngle) * radius
      );
      this.camera.lookAt(0, 10, -8);
    } else if (phase === 'playing') {
      this.weapons.setVisible(true);
      const shouldSpawnBoss = this.store.tickTimers(dt);
      if (shouldSpawnBoss && !this.dragon.isActive()) {
        this.dragon.spawn();
      }

      this.player.update(dt);
      const telemetry = this.player.consumeMotionTelemetry();
      this.weapons.update(dt, this.player.isPrimaryFireHeld(), telemetry);
      this.enemies.update(dt, this.player.getPosition());
      this.dragon.update(dt, this.player.getPosition(), this.player.getFeetY());
    }

    this.atmosphere.setBossActive(this.dragon.isActive());
    this.atmosphere.update(dt, this.camera.position);
    this.city.setStormBlend(this.atmosphere.getCrimsonBlend());
    this.city.update(dt);
    this.hud.updateFrame(dt, this.weapons.getDrawRatio());

    this.composer.render();
  };
}

new SkyCitadelGame();
