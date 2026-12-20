export type WeaponId = 'ar' | 'rail' | 'rocket';
export type GamePhase = 'title' | 'playing' | 'paused' | 'gameover';
export type EnemyKind = 'ground' | 'air';
export type CitySourceMode = 'loading' | 'plateau' | 'procedural';

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface PlayerState {
  id: string;
  hp: number;
  maxHp: number;
  jetpackEnergy: number;
  maxJetpackEnergy: number;
  grappleCooldown: number;
  grappleMaxCooldown: number;
  weapon: WeaponId;
  weaponLevel: number;
  weaponCooldownRatio: number; // 0 = ready, 1 = just fired
  position: Vec3Like;
  yaw: number;
  pitch: number;
  isGrounded: boolean;
  isJetpacking: boolean;
  isGrappling: boolean;
}

export interface EnemyState {
  id: string;
  kind: EnemyKind;
  hp: number;
  maxHp: number;
  position: Vec3Like;
  alive: boolean;
}

export interface BossWeakPointState {
  id: string;
  label: string;
  hp: number;
  maxHp: number;
  destroyed: boolean;
}

export interface BossState {
  active: boolean;
  name: string;
  generation: number;
  hp: number;
  maxHp: number;
  position: Vec3Like;
  weakPoints: BossWeakPointState[];
}

export interface GameSnapshot {
  phase: GamePhase;
  score: number;
  dronesDestroyed: number;
  dragonsDefeated: number;
  nextDragonTimer: number;
  cityMode: CitySourceMode;
  player: PlayerState;
  enemies: EnemyState[];
  boss: BossState;
}

export type GameEvent =
  | { type: 'hit'; critical: boolean; damage: number; label?: string }
  | { type: 'player_damaged'; amount: number }
  | { type: 'enemy_killed'; kind: EnemyKind; scoreGain: number }
  | { type: 'boss_spawned'; generation: number; name: string }
  | { type: 'weakpoint_broken'; label: string; bonusScore: number }
  | { type: 'boss_defeated'; generation: number; newWeaponLevel: number; scoreGain: number }
  | { type: 'toast'; title: string; detail?: string; tone?: 'info' | 'warning' | 'success' }
  | { type: 'city_mode_changed'; mode: CitySourceMode };

export const INITIAL_DRAGON_DELAY = 30;
export const RESPAWN_DRAGON_DELAY = 60;

/**
 * Decoupled GameStateStore designed to be synchronized over Playroom Kit / Trystero
 * in Phase 2 multiplayer without coupling gameplay state to Three.js scene objects.
 */
export class GameStateStore {
  private phase: GamePhase = 'title';
  private score = 0;
  private dronesDestroyed = 0;
  private dragonsDefeated = 0;
  private nextDragonTimer = INITIAL_DRAGON_DELAY;
  private bossWarningSent = false;
  private cityMode: CitySourceMode = 'loading';

  private player: PlayerState;
  private enemies: Map<string, EnemyState> = new Map();
  private boss: BossState;

  private listeners = new Set<(snapshot: GameSnapshot) => void>();
  private eventListeners = new Set<(event: GameEvent) => void>();

  constructor() {
    this.player = this.createInitialPlayer();
    this.boss = this.createEmptyBoss();
  }

  private createInitialPlayer(): PlayerState {
    return {
      id: 'local-player',
      hp: 100,
      maxHp: 100,
      jetpackEnergy: 100,
      maxJetpackEnergy: 100,
      grappleCooldown: 0,
      grappleMaxCooldown: 2.2,
      weapon: 'ar',
      weaponLevel: 1,
      weaponCooldownRatio: 0,
      position: { x: 0, y: 2.2, z: 0 },
      yaw: 0,
      pitch: 0,
      isGrounded: true,
      isJetpacking: false,
      isGrappling: false
    };
  }

  private createEmptyBoss(): BossState {
    return {
      active: false,
      name: '天空の古龍 — IGNIS REX',
      generation: 0,
      hp: 0,
      maxHp: 1500,
      position: { x: 0, y: 78, z: -120 },
      weakPoints: []
    };
  }

  public getSnapshot(): GameSnapshot {
    return {
      phase: this.phase,
      score: this.score,
      dronesDestroyed: this.dronesDestroyed,
      dragonsDefeated: this.dragonsDefeated,
      nextDragonTimer: this.nextDragonTimer,
      cityMode: this.cityMode,
      player: { ...this.player, position: { ...this.player.position } },
      enemies: Array.from(this.enemies.values()).map((e) => ({
        ...e,
        position: { ...e.position }
      })),
      boss: {
        ...this.boss,
        position: { ...this.boss.position },
        weakPoints: this.boss.weakPoints.map((w) => ({ ...w }))
      }
    };
  }

  public getPhase(): GamePhase {
    return this.phase;
  }

  public getPlayer(): Readonly<PlayerState> {
    return this.player;
  }

  public getBoss(): Readonly<BossState> {
    return this.boss;
  }

  public getEnemy(id: string): Readonly<EnemyState> | undefined {
    return this.enemies.get(id);
  }

  public getNextDragonTimer(): number {
    return this.nextDragonTimer;
  }

  public getCityMode(): CitySourceMode {
    return this.cityMode;
  }

  public subscribe(listener: (snapshot: GameSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  public onEvent(listener: (event: GameEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  public emit(event: GameEvent): void {
    for (const cb of this.eventListeners) {
      cb(event);
    }
  }

  public notify(): void {
    const snap = this.getSnapshot();
    for (const cb of this.listeners) {
      cb(snap);
    }
  }

  public setCityMode(mode: CitySourceMode): void {
    if (this.cityMode === mode) return;
    this.cityMode = mode;
    this.emit({ type: 'city_mode_changed', mode });
    this.notify();
  }

  public startSoloGame(): void {
    this.score = 0;
    this.dronesDestroyed = 0;
    this.dragonsDefeated = 0;
    this.nextDragonTimer = INITIAL_DRAGON_DELAY;
    this.bossWarningSent = false;
    this.player = this.createInitialPlayer();
    this.enemies.clear();
    this.boss = this.createEmptyBoss();
    this.phase = 'playing';
    this.notify();
  }

  public setPhase(phase: GamePhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.notify();
  }

  public selectWeapon(weapon: WeaponId): void {
    if (this.player.weapon === weapon) return;
    this.player.weapon = weapon;
    this.player.weaponCooldownRatio = 0;
    this.notify();
  }

  public setWeaponCooldownRatio(ratio: number): void {
    this.player.weaponCooldownRatio = Math.max(0, Math.min(1, ratio));
  }

  public updatePlayerTransform(
    pos: Vec3Like,
    yaw: number,
    pitch: number,
    isGrounded: boolean,
    isJetpacking: boolean,
    isGrappling: boolean
  ): void {
    this.player.position.x = pos.x;
    this.player.position.y = pos.y;
    this.player.position.z = pos.z;
    this.player.yaw = yaw;
    this.player.pitch = pitch;
    this.player.isGrounded = isGrounded;
    this.player.isJetpacking = isJetpacking;
    this.player.isGrappling = isGrappling;
  }

  public consumeJetpack(amount: number): boolean {
    if (this.player.jetpackEnergy <= 0.5) return false;
    this.player.jetpackEnergy = Math.max(0, this.player.jetpackEnergy - amount);
    return true;
  }

  public rechargeJetpack(amount: number): void {
    this.player.jetpackEnergy = Math.min(
      this.player.maxJetpackEnergy,
      this.player.jetpackEnergy + amount
    );
  }

  public triggerGrappleCooldown(): void {
    this.player.grappleCooldown = this.player.grappleMaxCooldown;
  }

  public tickTimers(dt: number): boolean {
    if (this.player.grappleCooldown > 0) {
      this.player.grappleCooldown = Math.max(0, this.player.grappleCooldown - dt);
    }

    if (!this.boss.active && this.phase === 'playing') {
      this.nextDragonTimer = Math.max(0, this.nextDragonTimer - dt);
      if (!this.bossWarningSent && this.nextDragonTimer <= 10 && this.nextDragonTimer > 0) {
        this.bossWarningSent = true;
        this.emit({
          type: 'toast',
          title: '【予告】天空の古龍 接近中（あと10秒）',
          detail: '雲海の彼方に嵐雲が立ち込めています。弓を構え、迎撃態勢を整えてください。',
          tone: 'warning'
        });
      }
      if (this.nextDragonTimer <= 0) {
        return true; // signal boss spawn
      }
    }
    return false;
  }

  public damagePlayer(amount: number): void {
    if (this.phase !== 'playing') return;
    this.player.hp = Math.max(0, this.player.hp - amount);
    this.emit({ type: 'player_damaged', amount });
    if (this.player.hp <= 0) {
      this.phase = 'gameover';
    }
    this.notify();
  }

  public healPlayer(amount: number): void {
    if (this.phase !== 'playing') return;
    this.player.hp = Math.min(this.player.maxHp, this.player.hp + amount);
  }

  public registerEnemy(enemy: EnemyState): void {
    this.enemies.set(enemy.id, { ...enemy, position: { ...enemy.position } });
  }

  public updateEnemyPosition(id: string, pos: Vec3Like): void {
    const enemy = this.enemies.get(id);
    if (enemy) {
      enemy.position.x = pos.x;
      enemy.position.y = pos.y;
      enemy.position.z = pos.z;
    }
  }

  public damageEnemy(id: string, damage: number): { killed: boolean; remainingHp: number } {
    const enemy = this.enemies.get(id);
    if (!enemy || !enemy.alive) {
      return { killed: false, remainingHp: 0 };
    }
    enemy.hp = Math.max(0, enemy.hp - damage);
    this.emit({ type: 'hit', critical: false, damage: Math.round(damage) });
    if (enemy.hp <= 0) {
      enemy.alive = false;
      this.enemies.delete(id);
      const scoreGain = enemy.kind === 'air' ? 250 : 180;
      this.score += scoreGain;
      this.dronesDestroyed += 1;
      this.healPlayer(6);
      this.emit({ type: 'enemy_killed', kind: enemy.kind, scoreGain });
      this.notify();
      return { killed: true, remainingHp: 0 };
    }
    return { killed: false, remainingHp: enemy.hp };
  }

  public removeEnemy(id: string): void {
    this.enemies.delete(id);
  }

  public spawnBoss(): BossState {
    const nextGen = this.boss.generation + 1;
    const maxHp = Math.round(1400 + (nextGen - 1) * 550);
    const wpHp = Math.round(280 + (nextGen - 1) * 90);
    const names = [
      '天空の古龍 — IGNIS REX',
      '嵐翼の古龍 — TEMPESTAS',
      '紅蓮の古龍 — SOL-CRUOR',
      '原初の古龍 — AETHERION'
    ];
    const name = names[(nextGen - 1) % names.length];

    this.boss = {
      active: true,
      name,
      generation: nextGen,
      hp: maxHp,
      maxHp,
      position: { x: 0, y: 82, z: -120 },
      weakPoints: [
        { id: 'horn-left', label: '左角', hp: wpHp, maxHp: wpHp, destroyed: false },
        { id: 'horn-right', label: '右角', hp: wpHp, maxHp: wpHp, destroyed: false },
        { id: 'core-chest', label: '胸の核', hp: Math.round(wpHp * 1.25), maxHp: Math.round(wpHp * 1.25), destroyed: false }
      ]
    };

    this.emit({ type: 'boss_spawned', generation: nextGen, name });
    this.notify();
    return this.boss;
  }

  public updateBossPosition(pos: Vec3Like): void {
    this.boss.position.x = pos.x;
    this.boss.position.y = pos.y;
    this.boss.position.z = pos.z;
  }

  public damageBoss(
    baseDamage: number,
    weakPointId?: string
  ): { critical: boolean; appliedDamage: number; weakPointBroken: boolean; defeated: boolean } {
    if (!this.boss.active) {
      return { critical: false, appliedDamage: 0, weakPointBroken: false, defeated: false };
    }

    let critical = false;
    let weakPointBroken = false;
    let weakPointLabel: string | undefined;

    if (weakPointId) {
      const wp = this.boss.weakPoints.find((w) => w.id === weakPointId);
      if (wp && !wp.destroyed) {
        critical = true;
        weakPointLabel = wp.label;
      }
    }

    const appliedDamage = critical ? baseDamage * 2 : baseDamage;
    this.boss.hp = Math.max(0, this.boss.hp - appliedDamage);

    if (critical && weakPointId) {
      const wp = this.boss.weakPoints.find((w) => w.id === weakPointId);
      if (wp && !wp.destroyed) {
        wp.hp = Math.max(0, wp.hp - appliedDamage);
        if (wp.hp <= 0) {
          wp.destroyed = true;
          weakPointBroken = true;
          const bonusScore = 800;
          this.score += bonusScore;
          this.boss.hp = Math.max(0, this.boss.hp - 160);
          this.emit({
            type: 'weakpoint_broken',
            label: wp.label,
            bonusScore
          });
        }
      }
    }

    this.emit({
      type: 'hit',
      critical,
      damage: Math.round(appliedDamage),
      label: weakPointLabel
    });

    if (this.boss.hp <= 0) {
      this.boss.active = false;
      this.dragonsDefeated += 1;
      const scoreGain = 5000 + (this.boss.generation - 1) * 1500;
      this.score += scoreGain;
      this.player.weaponLevel += 1;
      this.player.hp = this.player.maxHp;
      this.nextDragonTimer = RESPAWN_DRAGON_DELAY;
      this.bossWarningSent = false;

      this.emit({
        type: 'boss_defeated',
        generation: this.boss.generation,
        newWeaponLevel: this.player.weaponLevel,
        scoreGain
      });
      this.notify();
      return { critical, appliedDamage, weakPointBroken, defeated: true };
    }

    this.notify();
    return { critical, appliedDamage, weakPointBroken, defeated: false };
  }

  /**
   * Phase 2 Multiplayer Hook: Serialize authoritative state for Playroom Kit / Trystero sync.
   */
  public serializeNetworkSnapshot(): string {
    return JSON.stringify(this.getSnapshot());
  }

  /**
   * Phase 2 Multiplayer Hook: Apply incoming host snapshot on peer clients.
   */
  public applyRemoteSnapshot(raw: string): void {
    try {
      const incoming = JSON.parse(raw) as Partial<GameSnapshot>;
      if (typeof incoming.score === 'number') this.score = incoming.score;
      if (typeof incoming.nextDragonTimer === 'number') {
        this.nextDragonTimer = incoming.nextDragonTimer;
      }
      if (incoming.boss) {
        this.boss = {
          ...incoming.boss,
          position: { ...incoming.boss.position },
          weakPoints: incoming.boss.weakPoints.map((w) => ({ ...w }))
        };
      }
      this.notify();
    } catch {
      // ignore malformed remote payloads
    }
  }
}
