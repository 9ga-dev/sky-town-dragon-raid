export interface TouchControllerCallbacks {
  onMove: (x: number, y: number) => void;
  onLookDelta: (dx: number, dy: number) => void;
  onFireChange: (held: boolean) => void;
  onJumpChange: (held: boolean) => void;
  onGrapple: () => void;
  onCycleWeapon: () => void;
}

/**
 * Multi-touch virtual controls overlay for smartphones & tablets:
 * - Auto-detects touch devices (`pointer: coarse` / touch events / maxTouchPoints > 0).
 * - Bottom-left virtual joystick (analog movement + auto-sprint at outer rim).
 * - Right-half drag zone for smooth FPS camera aiming.
 * - Bottom-right action buttons: Fire (hold for auto-fire), Jump/Jetpack (hold), Grapple, Weapon switch.
 */
export class TouchController {
  private readonly rootEl: HTMLElement;
  private readonly joyZoneEl: HTMLElement;
  private readonly joyKnobEl: HTMLElement;
  private readonly aimZoneEl: HTMLElement;
  private readonly btnFireEl: HTMLElement;
  private readonly btnJumpEl: HTMLElement;
  private readonly btnGrappleEl: HTMLElement;
  private readonly btnWeaponEl: HTMLElement;
  private readonly callbacks: TouchControllerCallbacks;

  private readonly autoDetectedTouch: boolean;
  private enabled: boolean;

  private joyPointerId: number | null = null;
  private joyOriginX = 0;
  private joyOriginY = 0;
  private readonly joyMaxRadius = 46;

  private aimPointerId: number | null = null;
  private aimLastX = 0;
  private aimLastY = 0;

  private firePointerId: number | null = null;
  private jumpPointerId: number | null = null;

  constructor(callbacks: TouchControllerCallbacks) {
    this.callbacks = callbacks;

    this.rootEl = document.getElementById('touch-controls')!;
    this.joyZoneEl = document.getElementById('touch-joystick')!;
    this.joyKnobEl = document.getElementById('touch-joystick-knob')!;
    this.aimZoneEl = document.getElementById('touch-aim-zone')!;
    this.btnFireEl = document.getElementById('touch-btn-fire')!;
    this.btnJumpEl = document.getElementById('touch-btn-jump')!;
    this.btnGrappleEl = document.getElementById('touch-btn-grapple')!;
    this.btnWeaponEl = document.getElementById('touch-btn-weapon')!;

    this.autoDetectedTouch =
      window.matchMedia('(pointer: coarse)').matches ||
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0;
    this.enabled = this.autoDetectedTouch;

    this.bindEvents();
    this.syncVisibility(false);
  }

  public isTouchDevice(): boolean {
    return this.autoDetectedTouch;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean, isPlaying: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.releaseAllInputs();
    this.syncVisibility(isPlaying);
  }

  public syncVisibility(isPlaying: boolean): void {
    const show = this.enabled && isPlaying;
    this.rootEl.classList.toggle('hidden', !show);
    if (!show) {
      this.releaseAllInputs();
    }
  }

  public updateWeaponLabel(shortLabel: string): void {
    this.btnWeaponEl.textContent = shortLabel;
  }

  public releaseAllInputs(): void {
    this.joyPointerId = null;
    this.aimPointerId = null;
    this.firePointerId = null;
    this.jumpPointerId = null;
    this.joyKnobEl.style.transform = 'translate(0px, 0px)';
    this.btnFireEl.classList.remove('pressed');
    this.btnJumpEl.classList.remove('pressed');
    this.callbacks.onMove(0, 0);
    this.callbacks.onFireChange(false);
    this.callbacks.onJumpChange(false);
  }

  private bindEvents(): void {
    // --- 1. Bottom-Left Virtual Joystick ---
    this.joyZoneEl.addEventListener('pointerdown', (e) => {
      if (this.joyPointerId !== null) return;
      e.preventDefault();
      this.joyPointerId = e.pointerId;
      this.joyZoneEl.setPointerCapture(e.pointerId);
      const rect = this.joyZoneEl.getBoundingClientRect();
      this.joyOriginX = rect.left + rect.width / 2;
      this.joyOriginY = rect.top + rect.height / 2;
      this.updateJoystick(e.clientX, e.clientY);
    });

    this.joyZoneEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.joyPointerId) return;
      e.preventDefault();
      this.updateJoystick(e.clientX, e.clientY);
    });

    const endJoystick = (e: PointerEvent): void => {
      if (e.pointerId !== this.joyPointerId) return;
      this.joyPointerId = null;
      this.joyKnobEl.style.transform = 'translate(0px, 0px)';
      this.callbacks.onMove(0, 0);
    };
    this.joyZoneEl.addEventListener('pointerup', endJoystick);
    this.joyZoneEl.addEventListener('pointercancel', endJoystick);

    // --- 2. Right-Half Drag Aim Zone ---
    this.aimZoneEl.addEventListener('pointerdown', (e) => {
      if (this.aimPointerId !== null) return;
      e.preventDefault();
      this.aimPointerId = e.pointerId;
      this.aimLastX = e.clientX;
      this.aimLastY = e.clientY;
      this.aimZoneEl.setPointerCapture(e.pointerId);
    });

    this.aimZoneEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.aimPointerId) return;
      e.preventDefault();
      const dx = e.clientX - this.aimLastX;
      const dy = e.clientY - this.aimLastY;
      this.aimLastX = e.clientX;
      this.aimLastY = e.clientY;
      this.callbacks.onLookDelta(dx, dy);
    });

    const endAim = (e: PointerEvent): void => {
      if (e.pointerId !== this.aimPointerId) return;
      this.aimPointerId = null;
    };
    this.aimZoneEl.addEventListener('pointerup', endAim);
    this.aimZoneEl.addEventListener('pointercancel', endAim);

    // --- 3. Fire Button (Press & Hold Auto-Fire) ---
    this.btnFireEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.firePointerId = e.pointerId;
      this.btnFireEl.setPointerCapture(e.pointerId);
      this.btnFireEl.classList.add('pressed');
      this.callbacks.onFireChange(true);
    });
    const endFire = (e: PointerEvent): void => {
      if (e.pointerId !== this.firePointerId) return;
      this.firePointerId = null;
      this.btnFireEl.classList.remove('pressed');
      this.callbacks.onFireChange(false);
    };
    this.btnFireEl.addEventListener('pointerup', endFire);
    this.btnFireEl.addEventListener('pointercancel', endFire);

    // --- 4. Jump / Jetpack Button (Tap Jump, Hold Jetpack) ---
    this.btnJumpEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.jumpPointerId = e.pointerId;
      this.btnJumpEl.setPointerCapture(e.pointerId);
      this.btnJumpEl.classList.add('pressed');
      this.callbacks.onJumpChange(true);
    });
    const endJump = (e: PointerEvent): void => {
      if (e.pointerId !== this.jumpPointerId) return;
      this.jumpPointerId = null;
      this.btnJumpEl.classList.remove('pressed');
      this.callbacks.onJumpChange(false);
    };
    this.btnJumpEl.addEventListener('pointerup', endJump);
    this.btnJumpEl.addEventListener('pointercancel', endJump);

    // --- 5. Grapple / Boost Button ---
    this.btnGrappleEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onGrapple();
    });

    // --- 6. Weapon Cycle Button ---
    this.btnWeaponEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onCycleWeapon();
    });
  }

  private updateJoystick(clientX: number, clientY: number): void {
    let dx = clientX - this.joyOriginX;
    let dy = clientY - this.joyOriginY;
    const dist = Math.hypot(dx, dy);
    if (dist > this.joyMaxRadius) {
      const scale = this.joyMaxRadius / dist;
      dx *= scale;
      dy *= scale;
    }
    this.joyKnobEl.style.transform = `translate(${dx}px, ${dy}px)`;
    // +Y is forward (screen up is negative dy)
    this.callbacks.onMove(dx / this.joyMaxRadius, -dy / this.joyMaxRadius);
  }
}
