import * as THREE from 'three';
import type { GameStateStore } from '../state/GameStateStore';
import type { CityBuilder } from '../world/CityBuilder';
import type { SoundEngine } from '../audio/SoundEngine';

const PLAYER_RADIUS = 0.72;
const PLAYER_EYE_HEIGHT = 1.85;
const GRAVITY = 28;
const WALK_SPEED = 14.5;
const SPRINT_SPEED = 23.0;
const JUMP_VELOCITY = 13.0;
const JETPACK_THRUST = 44.0;
const JETPACK_MAX_UP_SPEED = 19.5;
const JETPACK_DRAIN_PER_SEC = 31.0;
const JETPACK_RECHARGE_PER_SEC = 26.0;
const GRAPPLE_RANGE = 135;
const GRAPPLE_SPEED = 56;
const ARENA_BOUNDARY = 215;

export interface PlayerControllerCallbacks {
  onPointerLockChange: (locked: boolean) => void;
  onWeaponScroll: (delta: number) => void;
  onWeaponHotkey: (slot: 1 | 2 | 3) => void;
}

/**
 * First-Person Shooter controller with Pointer Lock, WASD+Shift, Space jump/jetpack,
 * E / Right-Click neon grapple & air boost, and ground/rooftop/wall AABB collisions.
 */
export class PlayerController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;
  private readonly scene: THREE.Scene;
  private readonly store: GameStateStore;
  private readonly city: CityBuilder;
  private readonly sound: SoundEngine;
  private readonly callbacks: PlayerControllerCallbacks;

  private readonly position = new THREE.Vector3(0, PLAYER_EYE_HEIGHT, 10);
  private readonly velocity = new THREE.Vector3();
  private yaw = 0;
  private pitch = 0;
  private sensitivity = 0.0021;

  private keys = new Set<string>();
  private isPointerLocked = false;
  private isGrounded = true;
  private isJetpacking = false;
  private jumpHoldTimer = 0;
  private spaceJustPressed = false;
  private isFiringPrimary = false;

  // Mobile / Touch virtual control inputs
  private touchMoveX = 0;
  private touchMoveY = 0;
  private touchFiring = false;
  private touchJumpHeld = false;
  private touchModeActive = false;

  // Motion telemetry for 1st-person Longbow & Arm sway/bobbing
  private frameLookDeltaX = 0;
  private frameLookDeltaY = 0;
  private horizontalSpeed = 0;

  // Grapple / Boost state
  private grappleActive = false;
  private grappleTimer = 0;
  private grappleTarget = new THREE.Vector3();
  private grappleLine: THREE.Line;
  private grappleLineGeo: THREE.BufferGeometry;
  private grappleLinePositions = new Float32Array(6);

  private readonly raycaster = new THREE.Raycaster();
  private readonly forwardVec = new THREE.Vector3();
  private readonly rightVec = new THREE.Vector3();
  private readonly moveDir = new THREE.Vector3();

  // Bound handlers for clean disposal
  private readonly boundKeyDown: (e: KeyboardEvent) => void;
  private readonly boundKeyUp: (e: KeyboardEvent) => void;
  private readonly boundMouseMove: (e: MouseEvent) => void;
  private readonly boundMouseDown: (e: MouseEvent) => void;
  private readonly boundMouseUp: (e: MouseEvent) => void;
  private readonly boundWheel: (e: WheelEvent) => void;
  private readonly boundContextMenu: (e: MouseEvent) => void;
  private readonly boundPointerLockChange: () => void;

  constructor(
    camera: THREE.PerspectiveCamera,
    domElement: HTMLElement,
    scene: THREE.Scene,
    store: GameStateStore,
    city: CityBuilder,
    sound: SoundEngine,
    callbacks: PlayerControllerCallbacks
  ) {
    this.camera = camera;
    this.domElement = domElement;
    this.scene = scene;
    this.store = store;
    this.city = city;
    this.sound = sound;
    this.callbacks = callbacks;

    this.camera.rotation.order = 'YXZ';

    // Braided leather/hemp Hookshot rope tether line
    this.grappleLineGeo = new THREE.BufferGeometry();
    this.grappleLineGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.grappleLinePositions, 3)
    );
    const lineMat = new THREE.LineBasicMaterial({
      color: 0xd8c39a,
      transparent: true,
      opacity: 0.92
    });
    this.grappleLine = new THREE.Line(this.grappleLineGeo, lineMat);
    this.grappleLine.visible = false;
    this.grappleLine.frustumCulled = false;
    this.scene.add(this.grappleLine);

    this.boundKeyDown = this.onKeyDown.bind(this);
    this.boundKeyUp = this.onKeyUp.bind(this);
    this.boundMouseMove = this.onMouseMove.bind(this);
    this.boundMouseDown = this.onMouseDown.bind(this);
    this.boundMouseUp = this.onMouseUp.bind(this);
    this.boundWheel = this.onWheel.bind(this);
    this.boundContextMenu = (e: MouseEvent) => e.preventDefault();
    this.boundPointerLockChange = this.onPointerLockChange.bind(this);

    window.addEventListener('keydown', this.boundKeyDown);
    window.addEventListener('keyup', this.boundKeyUp);
    window.addEventListener('mousemove', this.boundMouseMove);
    window.addEventListener('mousedown', this.boundMouseDown);
    window.addEventListener('mouseup', this.boundMouseUp);
    window.addEventListener('wheel', this.boundWheel, { passive: true });
    this.domElement.addEventListener('contextmenu', this.boundContextMenu);
    document.addEventListener('pointerlockchange', this.boundPointerLockChange);
  }

  public resetPosition(): void {
    const safeY = this.city.getSafeSpawnHeight(0, 12);
    this.position.set(0, Math.max(PLAYER_EYE_HEIGHT, safeY), 12);
    this.velocity.set(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0.04;
    this.isGrounded = true;
    this.isJetpacking = false;
    this.grappleActive = false;
    this.grappleLine.visible = false;
    this.keys.clear();
    this.isFiringPrimary = false;
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.touchFiring = false;
    this.touchJumpHeld = false;
    this.syncCamera();
  }

  public setTouchMode(active: boolean): void {
    this.touchModeActive = active;
  }

  public setTouchMove(x: number, y: number): void {
    this.touchMoveX = Math.max(-1, Math.min(1, x));
    this.touchMoveY = Math.max(-1, Math.min(1, y));
  }

  public addTouchLookDelta(dx: number, dy: number): void {
    if (this.store.getPhase() !== 'playing') return;
    const touchSens = this.sensitivity * 2.15;
    const dYaw = dx * touchSens;
    const dPitch = dy * touchSens;
    this.yaw -= dYaw;
    this.pitch -= dPitch;
    this.pitch = Math.max(-1.48, Math.min(1.48, this.pitch));
    this.frameLookDeltaX += dYaw;
    this.frameLookDeltaY += dPitch;
  }

  public consumeMotionTelemetry(): {
    lookDx: number;
    lookDy: number;
    moveSpeed: number;
    isGrounded: boolean;
  } {
    const out = {
      lookDx: this.frameLookDeltaX,
      lookDy: this.frameLookDeltaY,
      moveSpeed: this.horizontalSpeed,
      isGrounded: this.isGrounded
    };
    this.frameLookDeltaX = 0;
    this.frameLookDeltaY = 0;
    return out;
  }

  public setTouchFire(held: boolean): void {
    this.touchFiring = held;
  }

  public setTouchJump(held: boolean): void {
    if (held && !this.touchJumpHeld) {
      this.spaceJustPressed = true;
    }
    this.touchJumpHeld = held;
  }

  public triggerGrappleFromTouch(): void {
    if (this.store.getPhase() === 'playing') {
      this.tryTriggerGrappleOrBoost();
    }
  }

  public requestPointerLock(): void {
    this.sound.unlock();
    if (document.pointerLockElement !== this.domElement) {
      this.domElement.requestPointerLock?.();
    }
  }

  public exitPointerLock(): void {
    if (document.pointerLockElement === this.domElement) {
      document.exitPointerLock?.();
    }
  }

  public setSensitivity(value: number): void {
    this.sensitivity = value;
  }

  public getSensitivity(): number {
    return this.sensitivity;
  }

  public isLocked(): boolean {
    return this.isPointerLocked;
  }

  public isPrimaryFireHeld(): boolean {
    if (this.store.getPhase() !== 'playing') return false;
    if (this.touchFiring) return true;
    return this.isFiringPrimary && (this.isPointerLocked || this.touchModeActive);
  }

  public getPosition(): THREE.Vector3 {
    return this.position;
  }

  public getFeetY(): number {
    return this.position.y - PLAYER_EYE_HEIGHT;
  }

  private onPointerLockChange(): void {
    this.isPointerLocked = document.pointerLockElement === this.domElement;
    if (!this.isPointerLocked) {
      this.keys.clear();
      this.isFiringPrimary = false;
    }
    this.callbacks.onPointerLockChange(this.isPointerLocked);
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (this.store.getPhase() !== 'playing') return;

    if (e.code === 'Space' && !this.keys.has('Space')) {
      this.spaceJustPressed = true;
    }
    this.keys.add(e.code);

    if (e.code === 'Digit1') this.callbacks.onWeaponHotkey(1);
    if (e.code === 'Digit2') this.callbacks.onWeaponHotkey(2);
    if (e.code === 'Digit3') this.callbacks.onWeaponHotkey(3);
    if (e.code === 'KeyE') this.tryTriggerGrappleOrBoost();
  }

  private onKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  private onMouseMove(e: MouseEvent): void {
    if (!this.isPointerLocked || this.store.getPhase() !== 'playing') return;
    const dYaw = e.movementX * this.sensitivity;
    const dPitch = e.movementY * this.sensitivity;
    this.yaw -= dYaw;
    this.pitch -= dPitch;
    this.pitch = Math.max(-1.48, Math.min(1.48, this.pitch));
    this.frameLookDeltaX += dYaw;
    this.frameLookDeltaY += dPitch;
  }

  private onMouseDown(e: MouseEvent): void {
    if (this.store.getPhase() !== 'playing') return;
    if (!this.isPointerLocked) return;

    if (e.button === 0) {
      this.isFiringPrimary = true;
    } else if (e.button === 2) {
      e.preventDefault();
      this.tryTriggerGrappleOrBoost();
    }
  }

  private onMouseUp(e: MouseEvent): void {
    if (e.button === 0) {
      this.isFiringPrimary = false;
    }
  }

  private onWheel(e: WheelEvent): void {
    if (!this.isPointerLocked || this.store.getPhase() !== 'playing') return;
    if (Math.abs(e.deltaY) > 4) {
      this.callbacks.onWeaponScroll(e.deltaY > 0 ? 1 : -1);
    }
  }

  private tryTriggerGrappleOrBoost(): void {
    const player = this.store.getPlayer();
    if (player.grappleCooldown > 0) return;

    // Raycast from camera center against buildings
    this.raycaster.setFromCamera(new THREE.Vector2(0, 0), this.camera);
    this.raycaster.far = GRAPPLE_RANGE;

    const hits = this.raycaster.intersectObjects(this.city.getRaycastTargets(), true);
    const validHit = hits.find((h) => h.distance > 4 && h.distance <= GRAPPLE_RANGE);

    this.store.triggerGrappleCooldown();
    this.sound.playGrapple();

    if (validHit) {
      // Grapple zip toward targeted skyscraper or rooftop
      this.grappleTarget.copy(validHit.point);
      this.grappleActive = true;
      this.grappleTimer = 0.52;
      this.isGrounded = false;
      this.grappleLine.visible = true;
    } else {
      // Open-sky high-speed aerial cyber-boost in aim direction
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      dir.y = Math.max(dir.y, 0.25);
      dir.normalize();
      this.velocity.copy(dir.multiplyScalar(42));
      this.isGrounded = false;
      this.grappleActive = false;
      this.grappleLine.visible = false;
    }
  }

  public update(dt: number): void {
    if (this.store.getPhase() !== 'playing') {
      this.grappleLine.visible = false;
      return;
    }

    const prevFeetY = this.position.y - PLAYER_EYE_HEIGHT;

    // 1) Horizontal input movement
    this.forwardVec.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.rightVec.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.moveDir.set(0, 0, 0);

    if (this.keys.has('KeyW')) this.moveDir.add(this.forwardVec);
    if (this.keys.has('KeyS')) this.moveDir.sub(this.forwardVec);
    if (this.keys.has('KeyD')) this.moveDir.add(this.rightVec);
    if (this.keys.has('KeyA')) this.moveDir.sub(this.rightVec);

    // Merge mobile virtual joystick input (-1..1)
    if (Math.abs(this.touchMoveX) > 0.04 || Math.abs(this.touchMoveY) > 0.04) {
      this.moveDir.addScaledVector(this.rightVec, this.touchMoveX);
      this.moveDir.addScaledVector(this.forwardVec, this.touchMoveY);
    }

    const moveMag = this.moveDir.length();
    if (moveMag > 1) this.moveDir.divideScalar(moveMag);

    const joystickSprint = Math.hypot(this.touchMoveX, this.touchMoveY) > 0.85;
    const sprinting = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || joystickSprint;
    const targetSpeed = sprinting ? SPRINT_SPEED : WALK_SPEED;

    if (this.grappleActive) {
      this.grappleTimer -= dt;
      const toTarget = new THREE.Vector3().subVectors(this.grappleTarget, this.position);
      const dist = toTarget.length();
      if (dist < 4.5 || this.grappleTimer <= 0) {
        this.grappleActive = false;
        this.grappleLine.visible = false;
        // Give a helpful rooftop vault pop at end of grapple
        this.velocity.y = Math.max(this.velocity.y, 9.5);
      } else {
        toTarget.normalize();
        this.velocity.copy(toTarget.multiplyScalar(GRAPPLE_SPEED));
        this.velocity.y += 4.5; // slight arc upward to clear ledges
      }
    } else {
      // Smooth air vs ground acceleration
      const accel = this.isGrounded ? 14 : 5.5;
      this.velocity.x = THREE.MathUtils.lerp(
        this.velocity.x,
        this.moveDir.x * targetSpeed,
        1 - Math.exp(-accel * dt)
      );
      this.velocity.z = THREE.MathUtils.lerp(
        this.velocity.z,
        this.moveDir.z * targetSpeed,
        1 - Math.exp(-accel * dt)
      );

      // 2) Jump & Jetpack (Space hold OR Touch Jump button hold while airborne)
      const holdingSpace = this.keys.has('Space') || this.touchJumpHeld;
      this.isJetpacking = false;

      if (this.spaceJustPressed && this.isGrounded) {
        this.velocity.y = JUMP_VELOCITY;
        this.isGrounded = false;
        this.jumpHoldTimer = 0.14;
      } else if (holdingSpace && !this.isGrounded) {
        if (this.jumpHoldTimer > 0) {
          this.jumpHoldTimer -= dt;
        } else if (this.store.consumeJetpack(JETPACK_DRAIN_PER_SEC * dt)) {
          this.isJetpacking = true;
          this.velocity.y = Math.min(
            JETPACK_MAX_UP_SPEED,
            this.velocity.y + JETPACK_THRUST * dt
          );
          this.sound.playJetpackPulse();
        }
      }

      if (!this.isJetpacking) {
        const regenRate = this.isGrounded ? JETPACK_RECHARGE_PER_SEC * 1.45 : JETPACK_RECHARGE_PER_SEC * 0.7;
        this.store.rechargeJetpack(regenRate * dt);
      }

      // Gravity
      this.velocity.y -= GRAVITY * dt;
      this.velocity.y = Math.max(this.velocity.y, -48);
    }

    this.spaceJustPressed = false;

    // 3) Integrate & resolve world/pillar/bridge collisions
    this.position.addScaledVector(this.velocity, dt);
    this.resolveCollisions(prevFeetY);
    this.horizontalSpeed = Math.hypot(this.velocity.x, this.velocity.z);

    // 4) Update grapple tether visuals
    if (this.grappleActive && this.grappleLine.visible) {
      const start = this.position
        .clone()
        .add(this.rightVec.clone().multiplyScalar(0.35))
        .add(new THREE.Vector3(0, -0.3, 0));
      this.grappleLinePositions[0] = start.x;
      this.grappleLinePositions[1] = start.y;
      this.grappleLinePositions[2] = start.z;
      this.grappleLinePositions[3] = this.grappleTarget.x;
      this.grappleLinePositions[4] = this.grappleTarget.y;
      this.grappleLinePositions[5] = this.grappleTarget.z;
      this.grappleLineGeo.attributes.position.needsUpdate = true;
    }

    // 5) Sync camera & store state
    this.syncCamera();
    this.store.updatePlayerTransform(
      this.position,
      this.yaw,
      this.pitch,
      this.isGrounded,
      this.isJetpacking,
      this.grappleActive
    );
  }

  private resolveCollisions(prevFeetY: number): void {
    this.isGrounded = false;

    // Soft arena boundary clamp
    const distFromCenter = Math.hypot(this.position.x, this.position.z);
    if (distFromCenter > ARENA_BOUNDARY) {
      const scale = ARENA_BOUNDARY / distFromCenter;
      this.position.x *= scale;
      this.position.z *= scale;
    }

    // Maximum altitude ceiling so player stays over Tokyo
    if (this.position.y > 185) {
      this.position.y = 185;
      if (this.velocity.y > 0) this.velocity.y = 0;
    }

    let feetY = this.position.y - PLAYER_EYE_HEIGHT;
    const headY = this.position.y + 0.35;

    // Cloud-Sea Updraft rescue: falling off a Meteora cliff triggers a strong updraft wind back up!
    if (feetY < -24) {
      this.velocity.y = 34;
      this.position.y = -24 + PLAYER_EYE_HEIGHT;
      // Gently steer back toward central sky citadel
      const backDir = new THREE.Vector3(-this.position.x, 0, -this.position.z);
      if (backDir.lengthSq() > 1) {
        backDir.normalize();
        this.velocity.x = backDir.x * 18;
        this.velocity.z = backDir.z * 18;
      }
      this.store.rechargeJetpack(65);
      this.sound.playJetpackPulse();
      feetY = -24;
    }

    const colliders = this.city.getColliders();
    for (let i = 0; i < colliders.length; i++) {
      const box = colliders[i];

      // Quick AABB overlap check in XZ
      if (
        this.position.x + PLAYER_RADIUS <= box.min.x ||
        this.position.x - PLAYER_RADIUS >= box.max.x ||
        this.position.z + PLAYER_RADIUS <= box.min.z ||
        this.position.z - PLAYER_RADIUS >= box.max.z
      ) {
        continue;
      }

      // Vertical overlap check
      if (headY <= box.min.y || feetY >= box.max.y) {
        continue;
      }

      // Case A: Landing on top of a building roof or skybridge!
      if (prevFeetY >= box.max.y - 0.85 && this.velocity.y <= 1.5) {
        feetY = box.max.y;
        this.position.y = box.max.y + PLAYER_EYE_HEIGHT;
        if (this.velocity.y < 0) this.velocity.y = 0;
        this.isGrounded = true;
        continue;
      }

      // Case B: Hitting underside of a skybridge
      if (prevFeetY + PLAYER_EYE_HEIGHT + 0.3 <= box.min.y + 0.5 && this.velocity.y > 0) {
        this.position.y = box.min.y - 0.36;
        this.velocity.y = 0;
        continue;
      }

      // Case C: Horizontal wall push-out along minimum penetration axis
      const overlapLeft = this.position.x + PLAYER_RADIUS - box.min.x;
      const overlapRight = box.max.x - (this.position.x - PLAYER_RADIUS);
      const overlapFront = this.position.z + PLAYER_RADIUS - box.min.z;
      const overlapBack = box.max.z - (this.position.z - PLAYER_RADIUS);

      const minOverlap = Math.min(overlapLeft, overlapRight, overlapFront, overlapBack);
      if (minOverlap === overlapLeft) {
        this.position.x = box.min.x - PLAYER_RADIUS;
        if (this.velocity.x > 0) this.velocity.x = 0;
      } else if (minOverlap === overlapRight) {
        this.position.x = box.max.x + PLAYER_RADIUS;
        if (this.velocity.x < 0) this.velocity.x = 0;
      } else if (minOverlap === overlapFront) {
        this.position.z = box.min.z - PLAYER_RADIUS;
        if (this.velocity.z > 0) this.velocity.z = 0;
      } else {
        this.position.z = box.max.z + PLAYER_RADIUS;
        if (this.velocity.z < 0) this.velocity.z = 0;
      }

      // Stop grapple if slammed into a wall face
      if (this.grappleActive && this.grappleTimer < 0.38) {
        this.grappleActive = false;
        this.grappleLine.visible = false;
      }
    }
  }

  private syncCamera(): void {
    this.camera.position.copy(this.position);
    this.camera.rotation.y = this.yaw;
    this.camera.rotation.x = this.pitch;

    // Dynamic FOV boost when grappling or jetpacking
    const targetFov = this.grappleActive ? 88 : this.isJetpacking ? 80 : 75;
    if (Math.abs(this.camera.fov - targetFov) > 0.1) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, 0.14);
      this.camera.updateProjectionMatrix();
    }
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('keyup', this.boundKeyUp);
    window.removeEventListener('mousemove', this.boundMouseMove);
    window.removeEventListener('mousedown', this.boundMouseDown);
    window.removeEventListener('mouseup', this.boundMouseUp);
    window.removeEventListener('wheel', this.boundWheel);
    this.domElement.removeEventListener('contextmenu', this.boundContextMenu);
    document.removeEventListener('pointerlockchange', this.boundPointerLockChange);
    this.scene.remove(this.grappleLine);
    this.grappleLineGeo.dispose();
  }
}
