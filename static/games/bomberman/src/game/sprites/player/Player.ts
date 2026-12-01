import { Animations, Physics, Scene } from 'phaser';

// Sprites
import BombGroup from '@game/sprites/bomb/BombGroup';

// Helpers
import PlayerControlsManager from '@game/managers/controls-manager/PlayerControlsManager';

// Interfaces
import { ISpritePosition } from '@game/common/interfaces/ISpritePosition';
import { IGameSaved } from '@game/common/interfaces/IGameSaved';
import { IGameInitialStage } from '@game/common/interfaces/IGameInitialStage';

// Enums
import { PLAYER_DIRECTION_ENUM } from '@game/common/enums/PlayerDirectionEnum';
import { GAME_STATUS_ENUM } from '@game/common/enums/GameStatusEnum';

interface IPlayerProps {
  scene: Scene;
  x: number;
  y: number;
  gameStage: IGameInitialStage;
  bombGroup: BombGroup;
  savedGame: IGameSaved | null;
}

// 四个方向的控制表。表顺序 = 按键判定优先级，必须和原版一致（right→left→up→down），
// 否则同时按两个方向时行为会变 —— 玩法不能变。
// 走路动画的帧号顺序不同（0-2 LEFT / 3-5 RIGHT / 6-8 DOWN / 9-11 UP），单独查 ANIM_FRAME_OFFSET。
const DIRECTION_KEYS = [
  { key: 'right', dir: PLAYER_DIRECTION_ENUM.RIGH },
  { key: 'left', dir: PLAYER_DIRECTION_ENUM.LEFT },
  { key: 'up', dir: PLAYER_DIRECTION_ENUM.UP },
  { key: 'down', dir: PLAYER_DIRECTION_ENUM.DOWN }
] as const;

// 每个方向在 spritesheet 里的起始帧。
const ANIM_FRAME_OFFSET: Record<string, number> = {
  [PLAYER_DIRECTION_ENUM.LEFT]: 0,
  [PLAYER_DIRECTION_ENUM.RIGH]: 3,
  [PLAYER_DIRECTION_ENUM.DOWN]: 6,
  [PLAYER_DIRECTION_ENUM.UP]: 9
};

// 每个方向走哪个轴。水平动 x，垂直动 y。
const DIRECTION_AXIS: Record<string, 'x' | 'y'> = {
  [PLAYER_DIRECTION_ENUM.RIGH]: 'x',
  [PLAYER_DIRECTION_ENUM.LEFT]: 'x',
  [PLAYER_DIRECTION_ENUM.UP]: 'y',
  [PLAYER_DIRECTION_ENUM.DOWN]: 'y'
};

/**
 * This class represents the player with properties (powerUps, control keys, etc.)
 */
export class Player extends Physics.Arcade.Sprite {
  private _direction: PLAYER_DIRECTION_ENUM;

  private _controlsManager?: PlayerControlsManager;

  private _speed: number;
  private _hasWallPassPowerUp: boolean;
  private _hasBombPassPowerUp: boolean;
  private _hasFlamePassPowerUp: boolean;
  private _lastTilePassedPosition: ISpritePosition;

  private _savedGame: IGameSaved | null;

  private _bombGroup: BombGroup;

  // AI 接管方向。设了它，addControlsListener 跳过键盘直接走这个方向。
  // null = 正常键盘控制，玩法一字未变。
  private _aiDir: PLAYER_DIRECTION_ENUM | null = null;

  // AI 目标格（像素坐标 = 格心）。设了它，就走格子插值，完全不碰物理。
  // 只能由 set aiTarget 设置，而那个 setter 会检查目标格是否可走 ——
  // 所以「穿墙」在结构上不可能发生：进不去。
  private _aiTarget: { x: number; y: number } | null = null;

  // 由 Game 注入的可走格子表查询函数：给格号，返回能不能走
  private _canWalkCell: ((col: number, row: number) => boolean) | null = null;
  // 按边判定：从 (c1,r1) 到 (c2,r2) 行不行（砖挡在两格中间时靠它）
  private _canStepTo: ((c1: number, r1: number, c2: number, r2: number) => boolean) | null = null;

  constructor({ scene, x, y, bombGroup, gameStage, savedGame }: IPlayerProps) {
    super(scene, x, y, 'bomberman-move');

    this._direction = PLAYER_DIRECTION_ENUM.LEFT;

    this._speed = 150;
    this._hasWallPassPowerUp = false;
    this._hasBombPassPowerUp = false;
    this._hasFlamePassPowerUp = false;

    // Last tile passed: is a position taken from the "free positions" (MapManager)
    // With this value it makes easy where to put the bomb and control the explosion collisions ...
    this._lastTilePassedPosition = { x, y };

    this._bombGroup = bombGroup;

    this._savedGame = savedGame;

    scene.add.existing(this);
    scene.physics.add.existing(this);

    this.setScale(2.0);

    // This line reduce the physics body, it is to reduce the friction when the player is walking
    this.setBodySize(this.width - 5, this.height);

    this._validateSavedPlayer(gameStage);
    this._setUpControls();
    this._setUpAnimations();

    // The camera follows always the player in the map
    this.scene.cameras.main.startFollow(this);
  }

  /**
   * This method set the position of the player if the stage is a saved game
   * @param gameStage instance of game stage
   */
  private _validateSavedPlayer(gameStage: IGameInitialStage) {
    if (gameStage.status === GAME_STATUS_ENUM.LOADED_GAME && this._savedGame) {
      const { player } = this._savedGame;

      this.setPosition(player.x, player.y);
    }
  }

  private _setUpControls() {
    this._controlsManager = new PlayerControlsManager(this.scene);
  }

  private _setUpAnimations() {
    // 四方向走路动画：除起始帧外完全相同，每方向连续 3 帧。
    DIRECTION_KEYS.forEach(({ dir }) => {
      const start = ANIM_FRAME_OFFSET[dir];
      this.anims.create({
        key: dir,
        frames: this.anims.generateFrameNumbers('bomberman-move', {
          frames: [start, start + 1, start + 2]
        }),
        frameRate: 10,
        repeat: -1
      });
    });

    this.anims.create({
      key: 'die',
      frames: this.anims.generateFrameNumbers('bomberman-dead'),
      frameRate: 8
    });
  }

  /**
   * This is a little workaround, it fix a problem when the "walking" audio is playing over and over
   * Using the approach of this.scene.sound.play() doesn't work well
   * @param key key of the audio to play
   */
  private _playSoundByKey(key: string) {
    // 【静音容错】沙盒版把音频资源去掉了（10 MB 不值），
    // 这里 key 找不到时直接跳过 —— 否则 sound.add(key) 会抛错，
    // 一次走路就崩掉整个场景。
    let sound = this.scene.sound.get(key);

    if (sound === null) {
      try {
        sound = this.scene.sound.add(key);
      } catch (error) {
        return;
      }
    }

    if (sound && !sound.isPlaying) {
      try {
        sound.play({ volume: 0.4 });
      } catch (error) { /* 静音就静音 */ }
    }
  }

  // Play animation or frame by movement (left, right, up, down)
  private _playAnimationByKey(
    key: PLAYER_DIRECTION_ENUM,
    soundWalkingKey: string
  ) {
    if (this._direction != key) {
      this.play(key);
      this._direction = key;

      return;
    }

    if (!this.anims.isPlaying) this.anims.nextFrame();

    this._playSoundByKey(soundWalkingKey);
  }

  addControlsListener() {
    if (!this.body?.enable) return;

    // ═══ AI 格子模式（最高优先级）═══
    //
    // 有目标格时，完全不碰物理：只做「朝目标格心插值移动」。
    //
    // 为什么这样做：这个游戏的规则在格子上（放炸弹、判门、爆炸传播都按格算），
    // 物理只是为了让画面看起来在走。让 AI 在像素空间里和碰撞体较劲，
    // 就会永远出现「偏差 0、周围是空地、却四个方向都走不动」——
    // 因为角色同时挂住了两个碰撞边界。
    //
    // 改成格子目标后：
    //   目标格只可能是 walkableGrid 里 true 的格子（由 Game 检查，不在表里的拒绝设置）
    //   → 结构上不可能穿墙
    //   到达后精确落在格心，不存在「两格之间」
    //   → 结构上不可能卡墙
    //   画面仍然是精灵在移动，人看不出区别
    if (this._aiTarget) {
      this._stepToAiTarget();
      return;
    }

    this.setVelocity(0);

    // AI 接管：外部直接给方向，跳过键盘。
    // 放在最前面，因为 setVelocity(0) 之后必须有人写速度，否则角色不动。
    if (this._aiDir) {
      this._applyDirection(this._aiDir);
      return;
    }

    const keys = this._controlsManager?.cursorKeys;

    for (const { key, dir } of DIRECTION_KEYS) {
      if (keys?.[key]?.isDown) {
        this._applyDirection(dir);
        return;
      }
    }

    if (this._controlsManager?.putBombControl?.isDown) {
      this._bombGroup.putBomb(
        this._lastTilePassedPosition.x,
        this._lastTilePassedPosition.y
      );
    }

    if (this._controlsManager?.exploitBombControl?.isDown) {
      this._bombGroup.exploitNextBomb();
    }

    // Stop current animation to avoid infinite loop ("walking")
    if (this._direction != PLAYER_DIRECTION_ENUM.IDLE) {
      this.stop();
      this._direction = PLAYER_DIRECTION_ENUM.IDLE;
    }
  }

  private _applyDirection(dir: PLAYER_DIRECTION_ENUM) {
    const axis = DIRECTION_AXIS[dir];

    if (axis === 'x') this.setVelocityX(dir === PLAYER_DIRECTION_ENUM.RIGH ? this._speed : -this._speed);
    else this.setVelocityY(dir === PLAYER_DIRECTION_ENUM.DOWN ? this._speed : -this._speed);

    this._playAnimationByKey(dir, axis === 'x' ? 'walking-x' : 'walking-y');
  }

  // 朝 AI 目标格移动。全程不写 velocity，直接改位置，所以物理不参与。
  private _stepToAiTarget() {
    const t = this._aiTarget!;
    const dx = t.x - this.body!.center.x;
    const dy = t.y - this.body!.center.y;
    const dist = Math.hypot(dx, dy);

    // 到位：精确落格心，清掉目标
    if (dist <= 1.5) {
      const sx = this.x + (t.x - this.body!.center.x);
      const sy = this.y + (t.y - this.body!.center.y);
      this.setPosition(sx, sy);
      if (typeof this.body!.updateFromGameObject === 'function') this.body!.updateFromGameObject();
      this.body!.velocity.x = 0;
      this.body!.velocity.y = 0;
      this._lastTilePassedPosition = { x: t.x, y: t.y };   // 放炸弹要用它
      this._aiTarget = null;
      this.stop();
      this._direction = PLAYER_DIRECTION_ENUM.IDLE;
      return;
    }

    // 每帧最多走 speed * dt 的距离（和原版 150px/s 一致，手感不变）
    const step = Math.min(dist, this._speed * (1 / 60));
    const nx = this.body!.center.x + (dx / dist) * step;
    const ny = this.body!.center.y + (dy / dist) * step;
    this.setPosition(this.x + (nx - this.body!.center.x), this.y + (ny - this.body!.center.y));
    if (typeof this.body!.updateFromGameObject === 'function') this.body!.updateFromGameObject();
    this.body!.velocity.x = 0;
    this.body!.velocity.y = 0;

    // 朝向 + 走路动画：和原版一致
    if (Math.abs(dx) > Math.abs(dy)) {
      this._playAnimationByKey(dx > 0 ? PLAYER_DIRECTION_ENUM.RIGH : PLAYER_DIRECTION_ENUM.LEFT, 'walking-x');
    } else {
      this._playAnimationByKey(dy > 0 ? PLAYER_DIRECTION_ENUM.DOWN : PLAYER_DIRECTION_ENUM.UP, 'walking-y');
    }
  }

  kill() {
    // Stop motion!
    this.setVelocity(0);

    // Disable events from colliders or overlaps
    this.disableBody(false);

    // Fix player to screen and also disable control keys
    this.setImmovable(true);

    this.scene.game.sound.stopAll();
    this.scene.sound.play('lose');

    this.play({
      key: 'die',
      hideOnComplete: true
    }).on(
      Animations.Events.ANIMATION_COMPLETE,
      () => {
        this.scene.sound.play('just-died');
      },
      this
    );
  }

  /**
   * This method verifies if the player is on the center of tile
   * @param tile body of the tile
   * @returns if the center of the player is aligned or not
   */
  validateTileOverlap(tile: Physics.Arcade.Image): boolean {
    if (tile.body && this.body) {
      const playerCenterX = Math.round(this.body.center.x);
      const playerCenterY = Math.round(this.body.center.y);
      const tileCenterX = Math.floor(tile.body.center.x);
      const tileCenterY = Math.floor(tile.body.center.y);

      const deltaX = Math.abs(playerCenterX - tileCenterX);
      const deltaY = Math.abs(playerCenterY - tileCenterY);

      return deltaX <= 10 && deltaY <= 10;
    }

    return false;
  }

  /**
   * This method returns the position of the player for local storage
   * @returns position in x, y
   */
  getSavedState(): ISpritePosition {
    return {
      x: this.body?.center.x ?? 0,
      y: this.body?.center.y ?? 0
    };
  }

  public get speed() {
    return this._speed;
  }

  public set speed(v: number) {
    this._speed = v;
  }

  public get hasWallPassPowerUp() {
    return this._hasWallPassPowerUp;
  }

  public set hasWallPassPowerUp(v: boolean) {
    this._hasWallPassPowerUp = v;
  }

  public get hasBombPassPowerUp() {
    return this._hasBombPassPowerUp;
  }

  public set hasBombPassPowerUp(v: boolean) {
    this._hasBombPassPowerUp = v;
  }

  public get hasFlamePassPowerUp() {
    return this._hasFlamePassPowerUp;
  }

  public set hasFlamePassPowerUp(v: boolean) {
    this._hasFlamePassPowerUp = v;
  }

  public get lastTilePassedPosition() {
    return this._lastTilePassedPosition;
  }

  public set lastTilePassedPosition(v: ISpritePosition) {
    this._lastTilePassedPosition = v;
  }

  // AI 控制入口。传 null 交还键盘控制。
  public set aiDirection(v: PLAYER_DIRECTION_ENUM | null) {
    this._aiDir = v;
    if (v) this._aiTarget = null;      // 切回方向模式时清掉格子目标，避免打架
  }

  // 注入可走性查询（由 Game 提供，底层是 MapManager.walkableGrid）
  public set canWalkCell(fn: ((col: number, row: number) => boolean) | null) {
    this._canWalkCell = fn;
  }

  // 注入「从 A 走到 B 行不行」——按边判定，砖在两格中间时也能挡住
  public set canStepTo(fn: ((c1: number, r1: number, c2: number, r2: number) => boolean) | null) {
    this._canStepTo = fn;
  }

  // ═══ AI 走格子 ═══
  // 传格号，内部换算成格心像素。
  //
  // 关键：**不在不可走表里的格，直接拒绝返回 false。**
  // 这是「不穿墙」的唯一保证 —— 不是事后检查，是入口就关着。
  // 调用方看到 false 就知道这一格根本去不了。
  public gotoCell(col: number, row: number): boolean {
    // ⚠ 没有拦截函数时一律拒绝（fail-closed）。
    // 出过一次事故：注入失败时整张表没生效，角色一路穿墙穿过整张地图。
    // 「不确定能不能走」的正确答案是「不能走」。
    if (typeof this._canWalkCell !== 'function') return false;
    if (typeof this._canStepTo !== 'function') return false;

    // 目标格本身要能站
    if (!this._canWalkCell(col, row)) return false;

    // 从当前格到目标格必须只差一步，且那一步没被砖挡住
    const b = this.body?.center;
    if (b) {
      const curCol = Math.round((b.x - 60) / 80);
      const curRow = Math.round((b.y - 120) / 80);
      const dc = col - curCol, dr = row - curRow;
      if (Math.abs(dc) > 1 || Math.abs(dr) > 1) return false;   // 一次只走一格
      if (!this._canStepTo(curCol, curRow, col, row)) return false;
    }

    this._aiDir = null;                 // 格子模式优先于方向模式
    this._aiTarget = { x: 60 + col * 80, y: 120 + row * 80 };
    return true;
  }

  // 清掉格子目标（停下）
  public clearAiTarget() {
    this._aiTarget = null;
    this.body?.velocity.set(0, 0);
  }

  // 有没有在走格子
  public get isMovingToCell() {
    return !!this._aiTarget;
  }
}
