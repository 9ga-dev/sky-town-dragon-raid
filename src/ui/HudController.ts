import type { GameEvent, GameSnapshot, GameStateStore, WeaponId } from '../state/GameStateStore';
import { WEAPON_SPECS } from '../weapons/WeaponSystem';

export type BloomPreset = 'strong' | 'medium' | 'weak' | 'off';
export type QualityPreset = 'high' | 'low';

export interface HudActions {
  onStartSolo: () => void;
  onPauseRequest: () => void;
  onResume: () => void;
  onReturnTitle: () => void;
  onRetry: () => void;
  onSensitivityChange: (value: number) => void;
  onBloomPresetChange: (preset: BloomPreset) => void;
  onExposureChange: (value: number) => void;
  onVolumeChange: (volume01: number) => void;
  onToggleQuality: () => QualityPreset;
  onToggleMute: () => boolean;
  onToggleCityMode: () => void;
  onToggleTouchUI: () => boolean;
  onToggleFullscreen: () => void;
}

const WEAPON_SHORT_LABELS: Record<WeaponId, string> = {
  ar: '1: 速射',
  rail: '2: 剛矢',
  rocket: '3: 火矢'
};

// Soft accent colors per arrow type for the dynamic SVG ring crosshair
const ARROW_RING_COLORS: Record<WeaponId, string> = {
  ar: '#2dd4bf',     // 速射矢: Teal
  rail: '#fef08a',   // 貫通の剛矢: Gold-White
  rocket: '#fb923c'  // 爆裂の火矢: Coral Orange
};

const IDLE_RING_RADIUS = 26;
const MIN_RING_RADIUS = 10.5;

/**
 * Pure DOM HUD, Dynamic SVG Ring Crosshair, Loading Progress Indicator,
 * Fullscreen Utility, and DADS Rounded Modal Controller.
 */
export class HudController {
  private readonly store: GameStateStore;
  private readonly actions: HudActions;

  private readonly loadingScreenEl = document.getElementById('loading-screen')!;
  private readonly loadingBarEl = document.getElementById('loading-progressbar')!;
  private readonly loadingFillEl = document.getElementById('loading-progress-fill')!;
  private readonly loadingTextEl = document.getElementById('loading-status-text')!;

  private readonly hudEl = document.getElementById('hud')!;
  private readonly titleEl = document.getElementById('title-screen')!;
  private readonly pauseEl = document.getElementById('pause-screen')!;
  private readonly gameOverEl = document.getElementById('gameover-screen')!;
  private readonly vignetteEl = document.getElementById('damage-vignette')!;
  private readonly toastContainer = document.getElementById('toast-container')!;

  private readonly btnHudPause = document.getElementById('btn-hud-pause')!;
  private readonly btnFullscreen = document.getElementById('btn-fullscreen')!;
  private readonly fullscreenLabelEl = document.getElementById('fullscreen-label')!;

  private readonly scoreEl = document.getElementById('hud-score')!;
  private readonly dragonTimerEl = document.getElementById('hud-dragon-timer')!;
  private readonly cityBadgeEl = document.getElementById('hud-city-badge')!;
  private readonly killsBadgeEl = document.getElementById('hud-kills-badge')!;
  private readonly titleCityStatusEl = document.getElementById('title-city-status')!;

  private readonly bossHudEl = document.getElementById('boss-hud')!;
  private readonly bossNameEl = document.getElementById('boss-name')!;
  private readonly bossHpFillEl = document.getElementById('boss-hp-fill')!;
  private readonly bossHpTextEl = document.getElementById('boss-hp-text')!;
  private readonly bossWeakpointsEl = document.getElementById('boss-weakpoints')!;

  private readonly hpValueEl = document.getElementById('hud-hp-value')!;
  private readonly hpFillEl = document.getElementById('hud-hp-fill')!;
  private readonly jetpackValueEl = document.getElementById('hud-jetpack-value')!;
  private readonly jetpackFillEl = document.getElementById('hud-jetpack-fill')!;
  private readonly grappleStatusEl = document.getElementById('hud-grapple-status')!;

  private readonly weaponNameEl = document.getElementById('hud-weapon-name')!;
  private readonly weaponLevelEl = document.getElementById('hud-weapon-level')!;
  private readonly weaponCooldownEl = document.getElementById('hud-weapon-cooldown')!;
  private readonly weaponSlotEls = Array.from(document.querySelectorAll<HTMLElement>('.weapon-slot'));

  // Dynamic SVG Ring Crosshair elements
  private readonly outerRingEl = document.getElementById('ch-outer-ring') as unknown as SVGCircleElement;
  private readonly maxFlashEl = document.getElementById('ch-max-flash') as unknown as SVGCircleElement;
  private readonly hitRippleEl = document.getElementById('ch-hit-ripple') as unknown as SVGCircleElement;
  private readonly critCalloutEl = document.getElementById('crit-callout')!;

  private readonly goScoreEl = document.getElementById('go-score')!;
  private readonly goDragonsEl = document.getElementById('go-dragons')!;
  private readonly goDronesEl = document.getElementById('go-drones')!;
  private readonly goLevelEl = document.getElementById('go-level')!;

  private readonly btnToggleMute = document.getElementById('btn-toggle-mute')!;
  private readonly btnToggleCity = document.getElementById('btn-toggle-city')!;
  private readonly btnToggleQuality = document.getElementById('btn-toggle-quality')!;
  private readonly btnToggleTouchUI = document.getElementById('btn-toggle-touch-ui')!;

  private readonly tabBtnSettings = document.getElementById('tab-btn-settings')!;
  private readonly tabBtnControls = document.getElementById('tab-btn-controls')!;
  private readonly tabPanelSettings = document.getElementById('tab-panel-settings')!;
  private readonly tabPanelControls = document.getElementById('tab-panel-controls')!;

  private critCalloutTimer = 0;
  private vignetteTimer = 0;
  private loadingDismissed = false;

  // Crosshair state tracking for edge-triggered max-charge flash & release bounce
  private prevDrawRatio = 0;
  private wasMaxCharged = false;
  private currentRingRadius = IDLE_RING_RADIUS;

  constructor(store: GameStateStore, actions: HudActions) {
    this.store = store;
    this.actions = actions;

    this.bindButtons();
    this.store.subscribe((snap) => this.renderSnapshot(snap));
    this.store.onEvent((ev) => this.handleEvent(ev));
  }

  public setLoadingProgress(percent: number, message: string): void {
    if (this.loadingDismissed) return;
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    this.loadingBarEl.setAttribute('aria-valuenow', String(clamped));
    this.loadingFillEl.style.width = `${clamped}%`;
    this.loadingTextEl.textContent = message;
  }

  public finishLoading(): void {
    if (this.loadingDismissed) return;
    this.loadingDismissed = true;
    this.loadingBarEl.setAttribute('aria-valuenow', '100');
    this.loadingFillEl.style.width = '100%';
    this.loadingScreenEl.classList.add('fade-out');
    window.setTimeout(() => {
      this.loadingScreenEl.classList.add('hidden');
    }, 320);
  }

  public syncFullscreenState(isFullscreen: boolean): void {
    this.btnFullscreen.setAttribute('aria-pressed', String(isFullscreen));
    this.fullscreenLabelEl.textContent = isFullscreen ? 'Exit Full' : 'Fullscreen';
  }

  public syncTouchButtonLabel(enabled: boolean): void {
    this.btnToggleTouchUI.textContent = enabled ? 'TOUCH UI: ON' : 'TOUCH UI: OFF';
  }

  public getWeaponShortLabel(weapon: WeaponId): string {
    return WEAPON_SHORT_LABELS[weapon];
  }

  private bindButtons(): void {
    document.getElementById('btn-solo-start')?.addEventListener('click', () => {
      this.actions.onStartSolo();
    });

    document.getElementById('btn-multiplay-soon')?.addEventListener('click', () => {
      this.showToast(
        'MULTIPLAY MATCHING（フェーズ2予定）',
        'Playroom Kit / Trystero による無料協力レイドをフェーズ2で追加予定です。まずはソロプレイをお楽しみください。',
        'info'
      );
    });

    this.btnHudPause.addEventListener('click', () => {
      this.actions.onPauseRequest();
    });

    this.btnFullscreen.addEventListener('click', () => {
      this.actions.onToggleFullscreen();
    });

    document.getElementById('btn-resume')?.addEventListener('click', () => {
      this.actions.onResume();
    });

    document.getElementById('btn-return-title')?.addEventListener('click', () => {
      this.actions.onReturnTitle();
    });

    document.getElementById('btn-retry')?.addEventListener('click', () => {
      this.actions.onRetry();
    });

    document.getElementById('btn-go-title')?.addEventListener('click', () => {
      this.actions.onReturnTitle();
    });

    const selectTab = (tab: 'settings' | 'controls'): void => {
      const isSettings = tab === 'settings';
      this.tabBtnSettings.classList.toggle('active', isSettings);
      this.tabBtnControls.classList.toggle('active', !isSettings);
      this.tabBtnSettings.setAttribute('aria-selected', String(isSettings));
      this.tabBtnControls.setAttribute('aria-selected', String(!isSettings));
      this.tabPanelSettings.classList.toggle('hidden', !isSettings);
      this.tabPanelControls.classList.toggle('hidden', isSettings);
    };
    this.tabBtnSettings.addEventListener('click', () => selectTab('settings'));
    this.tabBtnControls.addEventListener('click', () => selectTab('controls'));

    const slider = document.getElementById('sensitivity-slider') as HTMLInputElement | null;
    slider?.addEventListener('input', () => {
      this.actions.onSensitivityChange(Number(slider.value));
    });

    const bloomSelect = document.getElementById('bloom-select') as HTMLSelectElement | null;
    bloomSelect?.addEventListener('change', () => {
      this.actions.onBloomPresetChange(bloomSelect.value as BloomPreset);
    });

    const volumeSlider = document.getElementById('volume-slider') as HTMLInputElement | null;
    const volumeValEl = document.getElementById('volume-value');
    volumeSlider?.addEventListener('input', () => {
      const pct = Number(volumeSlider.value);
      if (volumeValEl) volumeValEl.textContent = `${pct}%`;
      this.actions.onVolumeChange(pct / 100);
    });

    const exposureSlider = document.getElementById('exposure-slider') as HTMLInputElement | null;
    const exposureValEl = document.getElementById('exposure-value');
    exposureSlider?.addEventListener('input', () => {
      const val = Number(exposureSlider.value);
      if (exposureValEl) exposureValEl.textContent = val.toFixed(2);
      this.actions.onExposureChange(val);
    });

    this.btnToggleQuality.addEventListener('click', () => {
      const quality = this.actions.onToggleQuality();
      this.btnToggleQuality.textContent = quality === 'high' ? 'QUALITY: HIGH' : 'QUALITY: LOW';
    });

    this.btnToggleMute.addEventListener('click', () => {
      const muted = this.actions.onToggleMute();
      this.btnToggleMute.textContent = muted ? 'OFF' : 'ON';
    });

    this.btnToggleTouchUI.addEventListener('click', () => {
      const enabled = this.actions.onToggleTouchUI();
      this.syncTouchButtonLabel(enabled);
    });

    this.btnToggleCity.addEventListener('click', () => {
      this.actions.onToggleCityMode();
    });
  }

  public updateFrame(dt: number, drawRatio = 0): void {
    const snap = this.store.getSnapshot();
    if (snap.phase === 'playing') {
      const p = snap.player;

      // 1) Dynamic Rounded SVG Ring Crosshair linked to bow charge & arrow type
      this.updateRingCrosshair(dt, drawRatio, p.weapon);

      // 2) Smooth capsule gauges
      const hpPct = Math.max(0, Math.min(100, (p.hp / p.maxHp) * 100));
      this.hpValueEl.textContent = `${Math.ceil(p.hp)} / ${p.maxHp}`;
      this.hpFillEl.style.width = `${hpPct}%`;
      this.hpFillEl.classList.toggle('low', hpPct <= 30);

      const jpPct = Math.max(0, Math.min(100, (p.jetpackEnergy / p.maxJetpackEnergy) * 100));
      this.jetpackValueEl.textContent = `${Math.round(jpPct)}%`;
      this.jetpackFillEl.style.width = `${jpPct}%`;

      if (p.grappleCooldown <= 0.05) {
        this.grappleStatusEl.textContent = 'READY';
        this.grappleStatusEl.className = 'grapple-status ready';
      } else {
        this.grappleStatusEl.textContent = `${p.grappleCooldown.toFixed(1)}s`;
        this.grappleStatusEl.className = 'grapple-status cooling';
      }

      const readyPct = Math.round((1 - p.weaponCooldownRatio) * 100);
      this.weaponCooldownEl.style.width = `${readyPct}%`;

      if (snap.boss.active) {
        this.dragonTimerEl.textContent = 'RAID ACTIVE';
        this.dragonTimerEl.classList.add('raid-active');
      } else {
        const secs = Math.ceil(snap.nextDragonTimer);
        const mm = String(Math.floor(secs / 60)).padStart(2, '0');
        const ss = String(secs % 60).padStart(2, '0');
        this.dragonTimerEl.textContent = `${mm}:${ss}`;
        this.dragonTimerEl.classList.remove('raid-active');
      }
    }

    if (this.critCalloutTimer > 0) {
      this.critCalloutTimer -= dt;
      if (this.critCalloutTimer <= 0) {
        this.critCalloutEl.classList.remove('visible');
      }
    }

    if (this.vignetteTimer > 0) {
      this.vignetteTimer -= dt;
      if (this.vignetteTimer <= 0) {
        this.vignetteEl.classList.remove('active');
      }
    }
  }

  private updateRingCrosshair(dt: number, drawRatio: number, weapon: WeaponId): void {
    const isDrawing = drawRatio > 0.03;
    const isMax = drawRatio >= 0.96;
    const accent = ARROW_RING_COLORS[weapon];

    // Smoothly contract outer ring toward center dot as bow is drawn
    const targetRadius = IDLE_RING_RADIUS - (IDLE_RING_RADIUS - MIN_RING_RADIUS) * drawRatio;
    const lerpSpeed = isDrawing ? 22 : 18;
    this.currentRingRadius +=
      (targetRadius - this.currentRingRadius) * (1 - Math.exp(-lerpSpeed * dt));

    this.outerRingEl.setAttribute('r', this.currentRingRadius.toFixed(2));
    this.outerRingEl.style.stroke = isDrawing ? accent : 'rgba(255, 255, 255, 0.58)';
    this.outerRingEl.style.strokeWidth = isDrawing
      ? (1.75 + drawRatio * 0.85).toFixed(2)
      : '1.75';

    // Rising edge -> trigger soft luminous flash when hitting full charge!
    if (isMax && !this.wasMaxCharged) {
      this.maxFlashEl.style.stroke = accent;
      this.retriggerSvgClass(this.maxFlashEl, 'active');
    }
    this.outerRingEl.classList.toggle('max-charged', isMax);

    // Release snap-back pop when arrow is loosed!
    if (this.prevDrawRatio > 0.22 && drawRatio <= 0.02) {
      this.currentRingRadius = IDLE_RING_RADIUS;
      this.outerRingEl.setAttribute('r', String(IDLE_RING_RADIUS));
      this.retriggerSvgClass(this.outerRingEl, 'release-snap');
    }

    this.wasMaxCharged = isMax;
    this.prevDrawRatio = drawRatio;
  }

  private triggerHitRipple(critical: boolean): void {
    this.hitRippleEl.classList.toggle('critical', critical);
    this.retriggerSvgClass(this.hitRippleEl, 'active');
  }

  private retriggerSvgClass(el: Element, className: string): void {
    el.classList.remove(className);
    // Force layout flush so CSS keyframe restarts cleanly on rapid shots
    void (el as HTMLElement).getBoundingClientRect();
    el.classList.add(className);
  }

  private renderSnapshot(snap: GameSnapshot): void {
    this.titleEl.classList.toggle('hidden', snap.phase !== 'title');
    this.pauseEl.classList.toggle('hidden', snap.phase !== 'paused');
    this.gameOverEl.classList.toggle('hidden', snap.phase !== 'gameover');
    this.hudEl.classList.toggle('hidden', snap.phase !== 'playing' && snap.phase !== 'paused');
    this.btnHudPause.classList.toggle('hidden', snap.phase !== 'playing');

    this.scoreEl.textContent = String(snap.score).padStart(6, '0');
    this.killsBadgeEl.textContent = `古龍討伐 ${snap.dragonsDefeated}`;
    this.cityBadgeEl.textContent = 'Sky Citadel';
    this.titleCityStatusEl.textContent = '天空町（メテオラ×チヴィタ）準備完了';

    const spec = WEAPON_SPECS[snap.player.weapon];
    this.weaponNameEl.textContent = spec.name;
    this.weaponLevelEl.textContent = `BOW LV.${snap.player.weaponLevel}`;
    for (const el of this.weaponSlotEls) {
      el.classList.toggle('active', el.dataset.weapon === snap.player.weapon);
    }

    this.bossHudEl.classList.toggle('hidden', !snap.boss.active);
    if (snap.boss.active) {
      this.bossNameEl.textContent = snap.boss.name;
      const pct = Math.max(0, Math.min(100, (snap.boss.hp / snap.boss.maxHp) * 100));
      this.bossHpFillEl.style.width = `${pct}%`;
      this.bossHpTextEl.textContent = `${Math.ceil(snap.boss.hp)} / ${snap.boss.maxHp}`;

      this.bossWeakpointsEl.innerHTML = snap.boss.weakPoints
        .map(
          (wp) =>
            `<span class="wp-chip ${wp.destroyed ? 'broken' : ''}">${wp.label}${
              wp.destroyed ? ' 破壊' : ' 弱点'
            }</span>`
        )
        .join('');
    }

    if (snap.phase === 'gameover') {
      this.goScoreEl.textContent = snap.score.toLocaleString();
      this.goDragonsEl.textContent = String(snap.dragonsDefeated);
      this.goDronesEl.textContent = String(snap.dronesDestroyed);
      this.goLevelEl.textContent = `LV.${snap.player.weaponLevel}`;
    }
  }

  private handleEvent(ev: GameEvent): void {
    switch (ev.type) {
      case 'hit':
        this.triggerHitRipple(ev.critical);
        if (ev.critical) {
          this.critCalloutTimer = 0.34;
          this.critCalloutEl.textContent = `CRIT ×2  +${ev.damage}`;
          this.critCalloutEl.classList.add('visible');
        }
        break;
      case 'player_damaged':
        this.vignetteTimer = 0.24;
        this.vignetteEl.classList.add('active');
        break;
      case 'boss_spawned':
        this.showToast(
          `【古龍襲来】${ev.name}`,
          '頭部の「双角」と「胸の核」を貫通の剛矢で狙撃し、2倍クリティカルを与えろ！',
          'warning'
        );
        break;
      case 'weakpoint_broken':
        this.showToast(
          `部位破壊！ ${ev.label} を撃ち砕いた`,
          `ボーナススコア +${ev.bonusScore} & 追加ダメージ！`,
          'success'
        );
        break;
      case 'boss_defeated':
        this.showToast(
          `天空の古龍 討伐完了！ (+${ev.scoreGain})`,
          `ロングボウが LV.${ev.newWeaponLevel} に強化されました（矢の威力・引き絞り速度UP）`,
          'success'
        );
        break;
      case 'toast':
        this.showToast(ev.title, ev.detail, ev.tone);
        break;
      default:
        break;
    }
  }

  public showToast(
    title: string,
    detail?: string,
    tone: 'info' | 'warning' | 'success' = 'info'
  ): void {
    const el = document.createElement('div');
    el.className = `toast ${tone}`;
    el.innerHTML = `
      <div class="toast-title">${title}</div>
      ${detail ? `<div class="toast-detail">${detail}</div>` : ''}
    `;
    this.toastContainer.appendChild(el);

    window.setTimeout(() => {
      el.remove();
    }, 4200);
  }
}
