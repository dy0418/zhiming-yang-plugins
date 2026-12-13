// 玩法：左右移动，躲开掉下来的方块。每躲开一个得 1 分，被砸中扣一条命，三条命用完本局结束。
// 这个文件只管玩法，可以整个换成你自己的游戏；对外只要保持 createGame 返回的对象和 onEvent 抛出的事件不变。
// 抛出的事件：game_start、score、life_lost、revive、game_over。

const PLAYER = { width: 64, height: 22, bottomGap: 96, speed: 1100 };

function createGame(options) {
  const width = options.width;
  const height = options.height;
  const emit = options.onEvent || function () {};
  const random = options.random || Math.random;
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  const player = { x: width / 2, targetX: width / 2, y: height - PLAYER.bottomGap - PLAYER.height };
  const state = { phase: "ready", score: 0, lives: 3, best: 0, time: 0, shield: 0 };
  let blocks = [];
  let spawnIn = 0;

  // 难度随时间线性上升，75 秒到顶
  const difficulty = () => Math.min(1, state.time / 75);

  function spawn() {
    const size = 26 + random() * 22;
    blocks.push({
      x: size / 2 + random() * (width - size),
      y: -size,
      size,
      speed: 240 + random() * 120 + difficulty() * 360,
      passed: false,
    });
  }

  function start(best) {
    state.phase = "playing";
    state.score = 0;
    state.lives = 3;
    state.time = 0;
    state.shield = 0;
    if (best !== undefined) state.best = best;
    blocks = [];
    spawnIn = 0.6;
    player.x = player.targetX = width / 2;
    emit("game_start", {});
  }

  function moveTo(x) {
    player.targetX = clamp(x, PLAYER.width / 2, width - PLAYER.width / 2);
  }

  // 被砸中：碰撞检测和测试都走这里。护盾时间内不重复扣命。
  function hit() {
    if (state.phase !== "playing" || state.shield > 0) return false;
    state.lives -= 1;
    state.shield = 1.5;
    emit("life_lost", { lives: state.lives });
    if (state.lives <= 0) {
      state.phase = "over";
      emit("game_over", { score: state.score });
    }
    return true;
  }

  // 复活：分数保留，给两条命和一段护盾，清掉屏幕上的方块
  function revive() {
    if (state.phase !== "over") return false;
    state.phase = "playing";
    state.lives = 2;
    state.shield = 2.5;
    blocks = [];
    emit("revive", {});
    return true;
  }

  function update(dt) {
    if (state.phase !== "playing" || !(dt > 0)) return;
    dt = Math.min(dt, 0.05); // 切回前台时一次补一大段，会让方块穿过去，所以每帧最多 50 毫秒
    state.time += dt;
    if (state.shield > 0) state.shield = Math.max(0, state.shield - dt);
    const dx = player.targetX - player.x;
    const step = PLAYER.speed * dt;
    player.x += Math.abs(dx) <= step ? dx : Math.sign(dx) * step;

    spawnIn -= dt;
    if (spawnIn <= 0) {
      spawn();
      spawnIn = 0.95 - difficulty() * 0.6;
    }

    // 判定框比看到的略小，手感更公平
    const hurt = { left: player.x - PLAYER.width / 2 + 8, right: player.x + PLAYER.width / 2 - 8, top: player.y + 5, bottom: player.y + PLAYER.height };
    for (const block of blocks) {
      block.y += block.speed * dt;
      const touches = block.x + block.size / 2 > hurt.left && block.x - block.size / 2 < hurt.right && block.y + block.size > hurt.top && block.y < hurt.bottom;
      if (touches && state.shield <= 0) hit();
      else if (!block.passed && block.y - block.size / 2 > hurt.bottom) {
        block.passed = true;
        state.score += 1;
        emit("score", { score: state.score });
      }
    }
    blocks = blocks.filter((block) => block.y < height + 80);
  }

  function render(ctx, colors) {
    const palette = colors || {};
    ctx.fillStyle = palette.block || "#ff6b6b";
    for (const block of blocks) {
      ctx.globalAlpha = 1;
      ctx.fillRect(Math.round(block.x - block.size / 2), Math.round(block.y - block.size / 2), Math.round(block.size), Math.round(block.size));
    }
    // 护盾期间闪烁，提示现在不会受伤
    const blink = state.shield > 0 && Math.floor(state.time * 12) % 2 === 0;
    ctx.globalAlpha = blink ? 0.35 : 1;
    ctx.fillStyle = palette.player || "#5b8cff";
    ctx.fillRect(Math.round(player.x - PLAYER.width / 2), Math.round(player.y), PLAYER.width, PLAYER.height);
    ctx.globalAlpha = 1;
  }

  return { state, player, PLAYER, getBlocks: () => blocks, start, update, moveTo, hit, revive, render };
}

module.exports = { createGame };
