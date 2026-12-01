import { Scene } from 'phaser';

type Any = Record<string, any>;

// 原版可站立点的网格（见 _calculateTilePositions.ts）
const GRID_X0 = 60;
const GRID_Y0 = 120;
const GRID_STEP = 80;
const GRID_COLS = 18;
const GRID_ROWS = 6;

// 敌人品种属性（见 getEnemyData.ts）
const ENEMY_INFO: Record<string, { speed: number; reward: number; wallPass: boolean }> = {
  ballom: { speed: 30, reward: 100, wallPass: false },
  onil:   { speed: 65, reward: 150, wallPass: false },
  minvo:  { speed: 100, reward: 200, wallPass: false },
  dahl:   { speed: 70, reward: 250, wallPass: false },
  ovape:  { speed: 90, reward: 400, wallPass: false },
  pontan: { speed: 120, reward: 800, wallPass: true },
  pass:   { speed: 100, reward: 2000, wallPass: true }
};

const DIR_NAME: Record<string, string> = {
  up: '上', down: '下', left: '左', right: '右', idle: '静止'
};

function toCell(px: number, py: number): [number, number] {
  return [
    Math.round((px - GRID_X0) / GRID_STEP),
    Math.round((py - GRID_Y0) / GRID_STEP)
  ];
}

function posOf(obj: Any): { px: number; py: number; col: number; row: number } | null {
  if (!obj) return null;
  const b = obj.body;
  const px = b && b.center ? b.center.x : obj.x;
  const py = b && b.center ? b.center.y : obj.y;
  if (typeof px !== 'number' || typeof py !== 'number') return null;
  const [col, row] = toCell(px, py);
  return { px: Math.round(px), py: Math.round(py), col, row };
}

export function installBombermanBridge(
  scene: Scene,
  ctx: { player: Any; enemies: Any; map: Any; bombs: Any; rules: Any; stage: Any }
) {
  const w = window as Any;

  function snapshot(): string {
    const out: string[] = [];
    const p = ctx.player;

    // 砖墙格子集合：炸弹爆炸范围要「遇砖停」，地图图里也要标砖。
    // 在开头算一次，两个地方共用，避免重复遍历。
    const wallCellSet: Record<string, true> = {};
    ((ctx.map?.wallsGroup?.getChildren?.() ?? []) as Any[]).forEach((wl) => {
      if (!wl || !wl.active) return;
      const c = posOf(wl);
      if (c) wallCellSet[`${c.col},${c.row}`] = true;
    });

    // ---------- 玩家 ----------
    const pp = posOf(p);
    out.push('══ 玩家 ══');
    if (pp) {
      out.push(`  格子 (${pp.col},${pp.row})   像素 (${pp.px},${pp.py})`);

      // 【偏差】到格中心的距离。
      //
      // 为什么必须给：这个游戏的规则在网格上，物理在像素上。
      // 玩家碰撞体 Y 方向零余量（setBodySize(w-5, h)），角色一旦停两格之间，
      // 身体会同时挂住上下两个碰撞边界，物理上走不动。
      // 而格子坐标是 round() 出来的，半格以内的偏差完全不可见 —— 只给格子，
      // AI 就永远不知道自己为什么走不动。
      //
      // 原版自己对齐的容差：玩家 10px（Player.validateTileOverlap），
      // 敌人 5px（BaseEnemyMotion.validateCrossroadOverlap）。这里用 5px 判"对齐"，
      // 比玩家宽松值更严，避免"以为对齐其实没对齐"。
      const cx = GRID_X0 + pp.col * GRID_STEP;
      const cy = GRID_Y0 + pp.row * GRID_STEP;
      const dx = pp.px - cx;
      const dy = pp.py - cy;
      const aligned = Math.abs(dx) <= 5 && Math.abs(dy) <= 5;
      out.push(`  偏差 (${dx},${dy})   ${aligned ? '已对齐' : '未对齐'}`);

      // 【能往哪走 + 那格是什么】直接由相邻格查明，不让 AI 读 9x9 图猜。
      // 带上类型（空地/砖/门/道具/敌人）—— 决定「走」还是「炸」时要一眼能判断。
      //
      // ⚠ 不能用 body.blocked —— 那只在「正在撞墙」时为 true，静止时全是 false。
      //   必须查相邻格本身。
      const dirPart: string[] = [];
      const dirs4: [string, number, number][] = [
        ['right', 1, 0], ['left', -1, 0], ['up', 0, -1], ['down', 0, 1]
      ];
      // 敌人占的格子，用来标注
      const enemyCells: Record<string, true> = {};
      ((ctx.enemies?.getChildren?.() ?? []) as Any[]).forEach((e) => {
        if (!e || !e.active) return;
        const c = posOf(e);
        if (c) enemyCells[`${c.col},${c.row}`] = true;
      });
      const bombCells: Record<string, true> = {};
      ((ctx.bombs?.getChildren?.() ?? []) as Any[]).forEach((bm) => {
        const c = posOf(bm);
        if (c) bombCells[`${c.col},${c.row}`] = true;
      });

      for (const [d, ddx, ddy] of dirs4) {
        const nc = pp.col + ddx, nr = pp.row + ddy;
        const oob = nc < 0 || nr < 0 || nc >= GRID_COLS || nr >= GRID_ROWS;
        if (oob) { dirPart.push(`${d}(界外)`); continue; }
        const key = `${nc},${nr}`;
        if (wallCellSet[key]) { dirPart.push(`${d}(砖)`); continue; }
        const doorObj = ctx.map?.door;
        const dc = doorObj ? posOf(doorObj) : null;
        if (dc && dc.col === nc && dc.row === nr) { dirPart.push(`${d}(门${doorObj?.visible ? '已开' : '未开'})`); continue; }
        if (enemyCells[key]) { dirPart.push(`${d}(敌人)`); continue; }
        if (bombCells[key]) { dirPart.push(`${d}(炸弹)`); continue; }
        const puNow = ctx.map?.powerUp;
        const pc = puNow ? posOf(puNow) : null;
        if (pc && pc.col === nc && pc.row === nr) { dirPart.push(`${d}(道具)`); continue; }
        dirPart.push(`${d}(空地)`);
      }
      out.push(`  周围: ${dirPart.join(' ')}`);

      // 【我现在能做什么】把选择直接列出来，省掉 AI 自己换算的脑力和出错机会。
      //
      // 为什么值得单独给：AI 每次都要「读周围 → 判断哪边能走 → 判断哪边能炸」，
      // 这三个判断每次都可能算错，而它们其实是游戏自己最清楚的事。
      // 与其让每个策略重算一遍，不如游戏直接说。
      const canWalkList: string[] = [];
      const canBombList: string[] = [];
      const threatList: string[] = [];

      // ⚠ 可走性必须查 walkableGrid —— 和 gotoCell 用**同一个数据源**。
      //
      // ⚠ 这里只读字段，不调用 MapManager 的任何方法 —— 调方法会因 this 丢失而崩。
      //
      // 桥的设计原则：**只读数据，不调方法。**
      // 判定逻辑在这里用纯数据算一遍，和 MapManager.canStep 保持一致即可。
      const mapAny = ctx.map as Any;
      const walkGrid = mapAny?.walkableGrid as boolean[][] | undefined;
      const blockedX = mapAny?.blockedX as boolean[][] | undefined;
      const blockedY = mapAny?.blockedY as boolean[][] | undefined;

      const cellFree = (c: number, r: number): boolean => {
        if (!walkGrid || r < 0 || r >= walkGrid.length) return false;
        const line = walkGrid[r];
        if (!line || c < 0 || c >= line.length) return false;
        return line[c] === true;
      };

      // 从 (pp.col,pp.row) 走到 (c,r)：目标格能站 + 中间那条边没砖
      const canWalkCell = (c: number, r: number): boolean => {
        if (!cellFree(c, r)) return false;
        const dc = c - pp.col, dr = r - pp.row;
        if (dc === 1 && blockedX?.[pp.row]?.[pp.col]) return false;
        if (dc === -1 && blockedX?.[pp.row]?.[c]) return false;
        if (dr === 1 && blockedY?.[pp.row]?.[pp.col]) return false;
        if (dr === -1 && blockedY?.[r]?.[pp.col]) return false;
        return true;
      };

      for (const [d, ddx, ddy] of dirs4) {
        const nc = pp.col + ddx, nr = pp.row + ddy;
        const oob = nc < 0 || nr < 0 || nc >= GRID_COLS || nr >= GRID_ROWS;
        if (oob) continue;
        const key = `${nc},${nr}`;
        if (enemyCells[key]) { threatList.push(`${d}敌(${nc},${nr})`); continue; }
        if (bombCells[key]) { threatList.push(`${d}雷(${nc},${nr})`); continue; }
        if (canWalkCell(nc, nr)) {
          canWalkList.push(`${d}(${nc},${nr})`);
          continue;
        }
        // 走不了但不越界：大概是砖，能炸开
        canBombList.push(`${d}→打开(${nc},${nr})`);
      }
      out.push(`  可走: ${canWalkList.length ? canWalkList.join(' ') : '无'}`);
      if (canBombList.length) out.push(`  可炸: ${canBombList.join(' ')}`);
      if (threatList.length) out.push(`  威胁: ${threatList.join(' ')}`);
    } else {
      out.push('  位置 未知');
    }

    const facing = p?._direction || p?.motion?.direction || 'idle';
    out.push(`  朝向 ${DIR_NAME[facing] || facing}`);
    out.push(`  速度 ${p?._speed ?? '?'}   无敌 ${p?._isInvincible ? '是' : '否'}`);

    // 7 种道具状态
    const pu: string[] = [];
    if (p?._hasWallPassPowerUp) pu.push('穿墙');
    if (p?._hasBombPassPowerUp) pu.push('穿弹');
    if (p?._hasFlamePassPowerUp) pu.push('免火');
    if (p?._hasRemoteControlPowerUp) pu.push('遥控');
    if (typeof p?._bombPowerUp === 'number') pu.push('炸弹+' + p._bombPowerUp);
    if (typeof p?._firePowerUp === 'number') pu.push('火力+' + p._firePowerUp);
    if (typeof p?._speedPowerUp === 'number') pu.push('速度+' + p._speedPowerUp);
    out.push(`  道具: ${pu.length ? pu.join(' ') : '无'}`);

    // ---------- 关卡 ----------
    const st = ctx.stage || {};
    out.push('══ 关卡 ══');
    out.push(`  第 ${st.stage ?? '?'} 关   状态 ${st.status ?? '?'}`);
    out.push(`  命 ${st.lives ?? '?'}   本关分数 ${st.stageScore ?? '?'}   总分 ${st.totalScore ?? '?'}`);
    out.push(`  剩余时间 ${st.time ?? '?'}`);

    // ---------- 敌人 ----------
    // 每种敌人的固定属性（速度/奖励）只在第一次出现时附一次，之后只给位置。
    const list: Any[] = (ctx.enemies?.getChildren?.() ?? []) as Any[];
    const alive = list.filter((e) => e && e.active);
    out.push(`══ 敌人 ${alive.length} 个 ══`);
    const seenKinds: Record<string, true> = {};
    alive.forEach((e, i) => {
      const c = posOf(e);
      if (!c) return;
      const variety = e.enemyData?.type || e.enemyData?.textureKey || '?';
      const dir = e._direction || e.motion?.direction || '?';
      const moving = (e.body && (Math.abs(e.body.velocity.x) > 1 || Math.abs(e.body.velocity.y) > 1)) ? '动' : '停';
      let line = `  ${i}. ${variety}(${c.col},${c.row}) 朝${DIR_NAME[dir] || dir} ${moving}`;
      // 同种敌人只在第一次出现时标属性
      const info = ENEMY_INFO[variety];
      if (info && !seenKinds[variety]) {
        seenKinds[variety] = true;
        line += `  [速度${info.speed} 奖励${info.reward}${info.wallPass ? ' 穿墙' : ''}]`;
      }
      out.push(line);
    });

    // ---------- 炸弹 ----------
    // 给两样东西：① 每颗雷的引信剩余秒数；② 我在不在它的爆炸范围（危险格）。
    const bombs: Any[] = (ctx.bombs?.getChildren?.() ?? []) as Any[];
    out.push(`══ 炸弹 ${bombs.length} 个 ══`);
    const blastSet: Record<string, true> = {};
    bombs.forEach((b, i) => {
      const c = posOf(b);
      if (!c) return;
      // 引信剩余：从炸弹数据里取，拿不到就标 ?
      let left = '?';
      try {
        const t = b?.getData ? b.getData('fuseLeft') : undefined;
        if (typeof t === 'number') left = String(Math.max(0, Math.ceil(t)));
      } catch (e) { /* 拿不到就标 ? */ }
      out.push(`  ${i}. (${c.col},${c.row}) 剩余${left}s`);

      // 爆炸范围：上下左右各 2 格，遇砖停（与 ExplosionGroup 的步进一致）
      blastSet[`${c.col},${c.row}`] = true;
      const dirs: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (const [dx, dy] of dirs) {
        for (let s = 1; s <= 2; s++) {
          const bc = c.col + dx * s, br = c.row + dy * s;
          if (bc < 0 || br < 0 || bc >= GRID_COLS || br >= GRID_ROWS) break;
          const key = `${bc},${br}`;
          if (wallCellSet[key]) break;   // 这一格是砖，炸不到后面
          blastSet[key] = true;
        }
      }
    });
    if (pp && bombs.length) {
      const inDanger = !!blastSet[`${pp.col},${pp.row}`];
      out.push(`  我在危险格: ${inDanger ? '是 ← 快离开' : '否'}`);
    }

    // ---------- 门 / 道具 ----------
    out.push('══ 目标 ══');
    const door = ctx.map?.door;
    const dp = posOf(door);
    out.push(`  门 ${dp ? `(${dp.col},${dp.row})` : '未知'}  ${door?.visible ? '★已露出' : '在砖墙下面'}`);

    const puObj = ctx.map?.powerUp;
    const pup = posOf(puObj);
    if (pup) out.push(`  道具 (${pup.col},${pup.row})  ${puObj?.powerUpData?.id ?? ''}`);

    // ---------- 地图 ----------
    if (pp) {
      const R = 4;
      const enSet: Record<string, string> = {};
      alive.forEach((e) => {
        const c = posOf(e);
        if (c) {
          const v = e.enemyData?.type || '?';
          enSet[`${c.col},${c.row}`] = v === 'ballom' ? 'b' : v === 'onil' ? 'o' : 'E';
        }
      });
      const bombSet: Record<string, true> = {};
      bombs.forEach((b) => {
        const c = posOf(b);
        if (c) bombSet[`${c.col},${c.row}`] = true;
      });

      out.push('');
      out.push(`══ 地图 (${GRID_COLS}列 x ${GRID_ROWS}行，以我为中心 ${R * 2 + 1}x${R * 2 + 1}) ══`);
      out.push('  *我 b敌人(o=onil) #砖 █硬 D门 +道具 X炸弹 .空地');
      for (let dy = -R; dy <= R; dy++) {
        let row = '';
        for (let dx = -R; dx <= R; dx++) {
          if (dx === 0 && dy === 0) { row += '*'; continue; }
          const col = pp.col + dx;
          const rowN = pp.row + dy;
          const key = `${col},${rowN}`;
          const outOfBounds = col < 0 || rowN < 0 || col >= GRID_COLS || rowN >= GRID_ROWS;
          if (outOfBounds) { row += ' '; continue; }
          if (enSet[key]) { row += enSet[key]; continue; }
          if (bombSet[key]) { row += 'X'; continue; }
          if (dp && key === `${dp.col},${dp.row}`) { row += 'D'; continue; }
          if (pup && key === `${pup.col},${pup.row}`) { row += '+'; continue; }
          if (wallCellSet[key]) { row += '#'; continue; }
          row += '.';
        }
        out.push('  ' + row);
      }
    }

    return out.join('\n');
  }

  w.__bomberSnapshot = snapshot;
  w.__bomberReady = true;
  w.__bomberCtx = ctx;

  scene.events.on('update', () => {
    try {
      w.__bomberLast = snapshot();
    } catch (e) {
      w.__bomberError = String((e as Error)?.message || e);
    }
  });
}
