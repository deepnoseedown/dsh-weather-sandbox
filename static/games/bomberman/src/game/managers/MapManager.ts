import { Physics, Scene, Tilemaps } from 'phaser';

// Sprites
import { WallGroup } from '@game/sprites/wall/WallGroup';
import { Wall } from '@game/sprites/wall/Wall';

// Helpers
import getPlayerPowerUps from '@game/common/helpers/getPlayerPowerUps';
import getStagesData from '@game/common/helpers/getStagesData';

// Interfaces
import { IGameInitialStage } from '@game/common/interfaces/IGameInitialStage';
import { IPowerUp } from '@game/common/interfaces/IPowerUp';
import { IGameSaved, IMapSaved } from '@game/common/interfaces/IGameSaved';

// Managers
import { WallBuilderManager } from '@game/managers/WallBuilderManager';

// Enums
import { GAME_STAGE_ENUM } from '@game/common/enums/GameStageEnum';

// 可站立点的网格参数（和 bridge.ts / _calculateTilePositions.ts 一致）
// 起点 (60,120)，格距 80，18 列 x 6 行 —— 共 108 格，已验证全覆盖
const GRID_X0 = 60;
const GRID_Y0 = 120;
const GRID_STEP = 80;
const GRID_COLS = 18;   // 0..17
const GRID_ROWS = 6;    // 0..5
import { GAME_STATUS_ENUM } from '@game/common/enums/GameStatusEnum';

interface IMapManager {
  scene: Scene;
  world: Physics.Arcade.World;
  gameStage: IGameInitialStage;
  savedGame: IGameSaved | null;
}

/**
 * This class build the map (use the tilemap and the soft walls)
 */
export class MapManager {
  private _scene: Scene;
  private _world: Physics.Arcade.World;

  private _map!: Tilemaps.Tilemap;
  private _mapLayer!: Tilemaps.TilemapLayer;

  // This manager performs the logic to put the soft walls
  private _wallBuilderManager!: WallBuilderManager;
  private _wallsGroup!: WallGroup;

  private _roads!: Physics.Arcade.Group;
  private _crossroads!: Physics.Arcade.Group;

  // ═══ 可走格子表 ═══
  //
  // 这是给 AI 看的「地图真身」：一个 18x6 的布尔表，true = 这一格能站人。
  //
  // 为什么要有它：原版的世界是「连续像素 + 碰撞体」，玩家能不能站在某处
  // 取决于物理解算；而 AI 需要的是「这一格能不能去」这种确定性判断。
  // 两套表示并存 —— 渲染仍然走 tilemap/精灵（人看到的画面不变），
  // 而 AI 的移动只在这张表里挪，从结构上杜绝「卡在两格之间」和「穿墙」。
  //
  // 生成时机：建图之后（砖墙已摆好）
  // 变化时机：砖被炸掉 → 把那一格置 true（见 freeCell）
  private _walkable!: boolean[][];

  // 格子之间的「边」有没有砖。
  // _blockedX[r][c] = (c,r) 与 (c+1,r) 之间被砖挡住
  // _blockedY[r][c] = (c,r) 与 (c,r+1) 之间被砖挡住
  // 砖实际站在两个可站立点中间，所以必须按边记，不能按格记。
  private _blockedX!: boolean[][];
  private _blockedY!: boolean[][];

  // Constants to use in a Random function
  private _DEFAULT_MIN_WALLS: number;
  private _DEFAULT_MAX_WALLS: number;

  // The power up is different per stage, it is used only by the player
  private _powerUp!: Physics.Arcade.Image;

  // The door is used to know when to win
  private _door!: Physics.Arcade.Image;

  private _savedGame: IGameSaved | null;
  private _gameStage: IGameInitialStage;

  constructor({ scene, world, gameStage, savedGame }: IMapManager) {
    this._scene = scene;
    this._world = world;

    this._gameStage = gameStage;
    this._savedGame = savedGame;

    this._DEFAULT_MIN_WALLS = 45;
    this._DEFAULT_MAX_WALLS = 60;

    this._scene.cameras.main.backgroundColor =
      Phaser.Display.Color.HexStringToColor('#1F8B00');

    this._createMap();
  }

  /**
   * This method create the layer map and put elements like soft walls, the door and powerup
   */
  private _createMap() {
    const mapResult = this._createMapLayer();

    if (mapResult === null) {
      throw new Error('Map Layer is null to continue');
    }

    this._map = mapResult._map;
    this._mapLayer = mapResult._mapLayer;

    this._setUpWalls();
    this._setUpCrossroads();
    this._setUpSpecialObjects();
    this._buildWalkableGrid();

    this._setUpMusic();

    this._scene.cameras.main.setBounds(
      0,
      0,
      this._map.widthInPixels,
      this._map.heightInPixels
    );
  }

  private _createMapLayer() {
    const _map = this._scene.add.tilemap('world');
    const tilesMap = _map.addTilesetImage('tilemap');

    if (tilesMap) {
      const _mapLayer = _map.createLayer('Map', tilesMap);

      if (_mapLayer) {
        // Important: This line allows the sprites collide with the map layer
        _mapLayer.setCollisionByExclusion([-1]);

        return { _map, _mapLayer };
      }
    }

    return null;
  }

  /**
   * This method put the soft walls
   */
  private _setUpWalls() {
    // Roads: positions saved in the tilemap, those are positions that follows only two ways
    const roads =
      this._map.objects.find((object) => object.name === 'Roads')?.objects ??
      [];

    // Crossroads: positions saved in the tilemap, those are positions that follows up to 4 ways
    const crossroads =
      this._map.objects.find((object) => object.name === 'Crossroads')
        ?.objects ?? [];

    const { minWalls, maxWalls } = this._getAverageWalls();

    // Use manager ...
    this._wallBuilderManager = new WallBuilderManager({
      roads,
      crossroads,
      minWalls,
      maxWalls
    });

    this._wallsGroup = new WallGroup({
      scene: this._scene,
      world: this._world
    });

    this._validateSavedWalls((x: number, y: number) => {
      this._wallsGroup.add(
        new Wall({
          scene: this._scene,
          x,
          y
        }),
        true
      );
    });
  }

  /**
   * This method put the soft walls,
   * But if the stage is loaded (game saved) it will take the walls in local storage
   * Otherwise it will put the walls using a particular way ...
   * @param addWallSpriteFn it's a callback, this function perform the action of put the sprite (soft wall) on the map
   */
  private _validateSavedWalls(addWallSpriteFn: (x: number, y: number) => void) {
    if (
      this._gameStage.status === GAME_STATUS_ENUM.LOADED_GAME &&
      this._savedGame
    ) {
      this._wallBuilderManager.buildWallsFromArray(
        this._savedGame.map.walls,
        addWallSpriteFn
      );
    } else {
      this._wallBuilderManager.buildWalls(addWallSpriteFn);
    }
  }

  /**
   * This method checks if the stage is a bonus
   * Normally, a bonus stage doesn't have soft walls so that is returned 0 walls, otherwise is returned the default value
   * @returns the min and max of walls to put in the map
   */
  private _getAverageWalls() {
    if (this._gameStage.stage === GAME_STAGE_ENUM.FINAL_BONUS) {
      return { minWalls: 0, maxWalls: 0 };
    }

    return {
      minWalls: this._DEFAULT_MIN_WALLS,
      maxWalls: this._DEFAULT_MAX_WALLS
    };
  }

  private _setUpCrossroads() {
    this._crossroads = this._setUpTileGroup('Crossroads');
    this._roads = this._setUpTileGroup('Roads');
  }

  // ═══ 生成可走格子表 ═══
  //
  // 规则：
  //   起点 = 全 false
  //   有砖的格子 → false（墙挡着）
  //   其余 → true（空地和可站立的道路）
  //
  // 这里刻意「以砖为准」而不是「以可站立点为准」：
  // 可站立点（Roads/Crossroads）验证过是 18x6 全覆盖，等于全图；
  // 真正决定能不能站的是「有没有砖」，所以按墙来反推最稳。
  private _buildWalkableGrid() {
    // ⚠ 不能用 widthInPixels / GRID_STEP 反推格数。
    //   地图像素宽 1520，除以 80 得 19 —— 但实际只有 18 列（0..17），
    //   因为可站立点是从 x=60 开始的，第一列不在像素原点。
    //   之前的算法多出一列一行，导致整张表错位：砖的坐标全对不上，
    //   表现就是「明明有砖，AI 却穿墙走过去」。
    //
    //   格数直接写死 —— 它来自 _calculateTilePositions：
    //     cols = Math.floor(35 / 2) = 17，加上第 0 列共 18
    //     rows = 11 / 2 = 5，加上第 0 行共 6
    const cols = GRID_COLS;
    const rows = GRID_ROWS;

    this._walkable = [];
    for (let r = 0; r < rows; r++) {
      const line: boolean[] = [];
      for (let c = 0; c < cols; c++) line.push(true);
      this._walkable.push(line);
    }

    // ═══ 砖挡的是「格子之间的边」，不是「某一格」═══
    //
    // 实测数据（52 块砖）：
    //   砖的 x = 340, 420, 500 …（间距 80，正确）
    //   格心   = 60, 140, 220, 300, 380, 460, 540
    //   (340-60)/80 = 3.5  ← 半格
    //
    // 也就是说：**砖站在两个可站立点正中间**，它挡的是 (3,r) 与 (4,r) 之间那条边。
    // 之前按「最近的格」去标 —— 3.5 round 成 4，于是把 (4,r) 标成不可走，
    // 而实际 (4,r) 本身是空地，只是「从左边进不来」。
    // 结果就是：明明那格是空地，AI 却说不能走；反过来有些格被误判成能走，导致穿墙。
    //
    // 所以改成「边表」：blockedX[r][c] = (c,r) 与 (c+1,r) 之间有砖
    //                    blockedY[r][c] = (c,r) 与 (c,r+1) 之间有砖
    // 移动时查边，而不是查格。
    this._blockedX = [];
    this._blockedY = [];
    for (let r = 0; r < rows; r++) {
      this._blockedX.push(new Array(cols - 1).fill(false));   // 横向边：cols-1 条
    }
    for (let r = 0; r < rows - 1; r++) {
      this._blockedY.push(new Array(cols).fill(false));       // 纵向边：rows-1 组
    }

    const walls = this._wallsGroup?.getChildren?.() ?? [];
    walls.forEach((w) => {
      const wall = w as unknown as { active?: boolean; x?: number; y?: number; body?: { center?: { x: number; y: number } } };
      if (!wall || !wall.active) return;
      const wx = typeof wall.x === 'number' ? wall.x : (wall.body?.center?.x ?? NaN);
      const wy = typeof wall.y === 'number' ? wall.y : (wall.body?.center?.y ?? NaN);
      if (!isFinite(wx) || !isFinite(wy)) return;
      this._markWallEdge(wx, wy);
    });
  }

  // 把一块砖（像素坐标）落到「哪条边」上
  private _markWallEdge(wx: number, wy: number) {
    const fx = (wx - GRID_X0) / GRID_STEP;   // 可能是 3.5 这种半格
    const fy = (wy - GRID_Y0) / GRID_STEP;
    const cols = GRID_COLS, rows = GRID_ROWS;

    const nearIntX = Math.abs(fx - Math.round(fx)) < 0.25;
    const nearIntY = Math.abs(fy - Math.round(fy)) < 0.25;

    if (nearIntX && nearIntY) {
      // 正落在格心上（少见）：把这一格四面围死，等价于不可进入
      const c = Math.round(fx), r = Math.round(fy);
      if (c >= 0 && c < cols && r >= 0 && r < rows) this._walkable[r][c] = false;
      return;
    }
    if (!nearIntX && nearIntY) {
      // 横向半格：挡 (floor(fx), r) 与 (floor(fx)+1, r) 之间
      const c = Math.floor(fx), r = Math.round(fy);
      if (c >= 0 && c < cols - 1 && r >= 0 && r < rows) this._blockedX[r][c] = true;
      return;
    }
    if (nearIntX && !nearIntY) {
      // 纵向半格：挡 (c, floor(fy)) 与 (c, floor(fy)+1) 之间
      const c = Math.round(fx), r = Math.floor(fy);
      if (r >= 0 && r < rows - 1 && c >= 0 && c < cols) this._blockedY[r][c] = true;
      return;
    }
    // 两个方向都半格：极少见，按四邻全挡处理
    const c = Math.round(fx), r = Math.round(fy);
    if (c >= 0 && c < cols && r >= 0 && r < rows) this._walkable[r][c] = false;
  }

  // 砖被炸掉后调用：把这一格解锁
  // AI 的移动只查这张表，所以「炸开砖 → 能走」必须同步到这里
  public freeCell(x: number, y: number) {
    if (!this._walkable) return;
    // 砖被炸掉 = 它挡的那条边通了。坐标可能是半格，所以也走边判定。
    this._clearWallEdge(x, y);
  }

  private _clearWallEdge(wx: number, wy: number) {
    const fx = (wx - GRID_X0) / GRID_STEP;
    const fy = (wy - GRID_Y0) / GRID_STEP;
    const nearIntX = Math.abs(fx - Math.round(fx)) < 0.25;
    const nearIntY = Math.abs(fy - Math.round(fy)) < 0.25;

    if (nearIntX && nearIntY) {
      const c = Math.round(fx), r = Math.round(fy);
      if (r >= 0 && r < GRID_ROWS && c >= 0 && c < GRID_COLS) this._walkable[r][c] = true;
      return;
    }
    if (!nearIntX && nearIntY) {
      const c = Math.floor(fx), r = Math.round(fy);
      if (r >= 0 && r < GRID_ROWS && c >= 0 && c < GRID_COLS - 1) this._blockedX[r][c] = false;
      return;
    }
    if (nearIntX && !nearIntY) {
      const c = Math.round(fx), r = Math.floor(fy);
      if (r >= 0 && r < GRID_ROWS - 1 && c >= 0 && c < GRID_COLS) this._blockedY[r][c] = false;
      return;
    }
    const c = Math.round(fx), r = Math.round(fy);
    if (r >= 0 && r < GRID_ROWS && c >= 0 && c < GRID_COLS) this._walkable[r][c] = true;
  }

  /**
   * This method convert an array of elements (x, y) of the tilemap to sprites
   * This is useful to save the roads and crossroads
   * @param key is the key of the array of objects of the tilemap
   * @returns a group of sprites
   */
  private _setUpTileGroup(key: string) {
    const group = this._scene.physics.add.group();

    const gameObjects = this._map.createFromObjects(key, {
      classType: Physics.Arcade.Image
    });

    return group.addMultiple(gameObjects).setVisible(false).scaleXY(1.2, 1.2);
  }

  /**
   * This method assign the door and power up, the bonus stage doesn't have any of these ones
   */
  private _setUpSpecialObjects() {
    if (this._gameStage.stage !== GAME_STAGE_ENUM.FINAL_BONUS) {
      this._setUpDoor();
      this._setUpPowerUp();
    }
  }

  private _setUpDoor() {
    const position = this._getPositionByObject('door', 'hasDoor');

    this._door = this._scene.physics.add
      .image(position.x, position.y, 'door')
      .setScale(2.5)
      .setVisible(this._getVisibilityByObject('door'));
  }

  private _setUpPowerUp() {
    // Pick powerup by stage
    const powerUpType = this._getPowerUp();

    const position = this._getPositionByObject('powerUp', 'hasPowerUp');

    this._powerUp = this._scene.physics.add
      .image(position.x, position.y, powerUpType.textureKey)
      .setScale(2.5)
      .setData('powerUpId', powerUpType.id)
      .setVisible(this._getVisibilityByObject('powerUp'));
  }

  /**
   * This method is used to get a free position of the map and place the door or powerup sprite
   * @param objectKey key of the saved game object, it's used to access the property
   * @param wallDataKey key that is used to mark a wall as the allocator of the door or powerup
   * @returns free position to being used by a sprite
   */
  private _getPositionByObject(
    objectKey: 'door' | 'powerUp',
    wallDataKey: string
  ) {
    if (
      this._gameStage.status === GAME_STATUS_ENUM.LOADED_GAME &&
      this._savedGame
    ) {
      // If is a saved game the position of the element is taken first (from local storage)
      const object = this._savedGame.map[objectKey];

      // If the element isn't visible it means there is a wall over
      if (!object.isVisible) {
        // Look up the wall with the position
        const wall = this.wallsGroup.getChildren().find((item) => {
          const _item = item as Wall;

          return (
            Math.floor(_item.body?.center.x ?? 0) === object.x &&
            Math.floor(_item.body?.center.y ?? 0) === object.y
          );
        });

        if (wall) {
          // Set the flag
          wall.setData(wallDataKey, true);
        }
      }

      return { x: object.x, y: object.y };
    }

    // Pick random position
    const wall = this._pickSafeRndWall();
    wall.setData(wallDataKey, true);

    return { x: wall.x, y: wall.y };
  }

  /**
   * This method decides if the object is visible or not
   * @param objectKey key of the saved game object, it's used to access the property
   * @returns if is visible or not
   */
  private _getVisibilityByObject(objectKey: 'door' | 'powerUp'): boolean {
    if (
      this._gameStage.status === GAME_STATUS_ENUM.LOADED_GAME &&
      this._savedGame
    ) {
      const object = this._savedGame.map[objectKey];
      return object.isVisible;
    }

    return false;
  }

  /**
   * This method pick the powerup id by stage
   * @returns Power Up Id
   */
  private _getPowerUp(): IPowerUp {
    const stages = getStagesData();
    const powerUps = getPlayerPowerUps();

    let stage = stages.find((item) => item.stage === this._gameStage.stage);

    if (stage === undefined) {
      stage = stages[0];
    }

    return powerUps.find((item) => item.id === stage.powerUp) ?? powerUps[0];
  }

  /**
   * This method get a random free position of the map to place the door or powerup
   * It also validates don't take any position taken before by any of the elements
   * @returns Sprite of wall
   */
  private _pickSafeRndWall(): Physics.Arcade.Sprite {
    const indexTmp = Phaser.Math.RND.between(
      0,
      this.wallsGroup.getLength() - 1
    );

    const wall = this.wallsGroup.getChildren()[
      indexTmp
    ] as Physics.Arcade.Sprite;

    if (
      (wall.getData('hasPowerUp') as boolean) ||
      (wall.getData('hasDoor') as boolean)
    ) {
      return this._pickSafeRndWall();
    }

    return wall;
  }

  private _setUpMusic() {
    const stageSong =
      this._gameStage.stage === GAME_STAGE_ENUM.FINAL_BONUS
        ? 'bonus-theme'
        : 'stage-theme';

    this._scene.sound.play(stageSong, { loop: true, volume: 0.5 });
  }

  /**
   * This method returns the walls and elements positions for local storage
   * @returns object ready to being save in local storage
   */
  getSavedState(): IMapSaved {
    return {
      walls: this.wallsGroup.getChildren().map((wall) => {
        const _wall = wall as Wall;

        return {
          x: Math.round(_wall.body?.center.x ?? 0),
          y: Math.round(_wall.body?.center.y ?? 0)
        };
      }),
      door: {
        x: Math.round(this.door.body?.center.x ?? 0),
        y: Math.round(this.door.body?.center.y ?? 0),
        isVisible: this.door.visible
      },
      powerUp: {
        x: Math.round(this.powerUp.body?.center.x ?? 0),
        y: Math.round(this.powerUp.body?.center.y ?? 0),
        isVisible: this.powerUp.visible
      }
    };
  }

  public get map() {
    return this._map;
  }

  public get mapLayer() {
    return this._mapLayer;
  }

  public get wallsGroup() {
    return this._wallsGroup;
  }

  public get crossroads() {
    return this._crossroads;
  }

  public get roads() {
    return this._roads;
  }

  public get wallBuilderManager() {
    return this._wallBuilderManager;
  }

  public get door() {
    return this._door;
  }

  public get powerUp() {
    return this._powerUp;
  }

  // 可走格子表 [row][col]，true = 能站人
  // AI 的移动只认这张表 —— 不在表里的格子，连目标都设不上，所以不可能穿墙
  public get walkableGrid() {
    return this._walkable;
  }

  // 边表（只读暴露给状态桥）
  public get blockedX() {
    return this._blockedX;
  }
  public get blockedY() {
    return this._blockedY;
  }

  // ═══ 真正的移动判定：从 (c1,r1) 走到相邻的 (c2,r2) 行不行 ═══
  //
  // 为什么不直接用 walkableGrid[c2][r2]：
  //   砖站在两格中间，它不「占据」某一格，而是「切断一条边」。
  //   只看目标格会漏掉「中间有砖」这种情况。
  public canStep(c1: number, r1: number, c2: number, r2: number): boolean {
    if (!this._walkable) return false;
    if (r2 < 0 || r2 >= GRID_ROWS || c2 < 0 || c2 >= GRID_COLS) return false;
    if (!this._walkable[r2] || this._walkable[r2][c2] !== true) return false;

    const dc = c2 - c1, dr = r2 - r1;
    if (dc === 1 && this._blockedX[r1] && this._blockedX[r1][c1]) return false;   // 往右，查左边界
    if (dc === -1 && this._blockedX[r1] && this._blockedX[r1][c2]) return false;  // 往左，查右边界
    if (dr === 1 && this._blockedY[r1] && this._blockedY[r1][c1]) return false;   // 往下
    if (dr === -1 && this._blockedY[r2] && this._blockedY[r2][c1]) return false;  // 往上
    return true;
  }

  // 给外部（Game 注入给 Player）用的「从某格朝某方向能不能走」
  public canGoFrom(col: number, row: number, dc: number, dr: number): boolean {
    return this.canStep(col, row, col + dc, row + dr);
  }
}
