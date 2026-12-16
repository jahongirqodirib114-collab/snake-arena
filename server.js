
"use strict";

// ============================================================
// SNAKE ARENA — COMPLETE GAME SERVER
// Node.js 20+ | Express | Socket.IO | Telegram | PostgreSQL
// ============================================================

const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { Server } = require("socket.io");
const { Telegraf, Markup } = require("telegraf");

const DB = require("./database");

// ============================================================
// CONFIGURATION
// ============================================================

const PORT = Number(process.env.PORT || 3000);

const WORLD_SIZE = 10000;
const HALF_WORLD = WORLD_SIZE / 2;

const MAX_PLAYERS = 50;
const MIN_PLAYERS = 5;

const COUNTDOWN_SECONDS = 30;
const GAME_DURATION = 20 * 60 * 1000;
const DISCONNECT_TIME = 60 * 1000;

const FOOD_TARGET = 500;
const FOOD_RESPAWN_DELAY = 500;

const ELIXIR_DURATION = 20 * 1000;

// Juice davomiyligi loyiha egasi tomonidan belgilanadi.
// 0 bo'lsa, tezlik kuchaytirish faollashtirilmaydi.
const JUICE_DURATION = Math.max(
  0,
  Number(process.env.JUICE_DURATION_MS || 0)
);

const BASE_SPEED = 12;
const BOOST_MULTIPLIER = 1.5;

const OWNER_USERNAME = "dasturchi_qj";

const DIAMOND_REWARDS = {
  1: 20,
  2: 10,
  3: 5
};

const GAME_URL =
  process.env.GAME_URL ||
  "https://snake-arena-production-825f068d.up.railway.app/";

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: "*" },
  pingInterval: 25000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e6
});

const bot = process.env.BOT_TOKEN
  ? new Telegraf(process.env.BOT_TOKEN)
  : null;

const rooms = new Map();

let nextRoomId = 1;
let shuttingDown = false;

// ============================================================
// HTTP
// ============================================================

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname)));

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/health", async (_req, res) => {
  try {
    await DB.pool.query("SELECT 1");

    res.json({
      status: "online",
      game: "Snake Arena",
      mode: "3D Multiplayer",
      database: "connected",
      rooms: rooms.size,
      maxPlayers: MAX_PLAYERS
    });
  } catch (error) {
    res.status(503).json({
      status: "error",
      database: "disconnected"
    });
  }
});

app.get("/api/leaderboard", async (_req, res) => {
  try {
    const players = await DB.getTopPlayers(100);

    res.json({
      success: true,
      players
    });
  } catch (error) {
    console.error("Leaderboard:", error);

    res.status(500).json({
      success: false,
      message: "Reytingni olishda xatolik."
    });
  }
});

// ============================================================
// BASIC HELPERS
// ============================================================

function text(value, max = 500) {
  return String(value ?? "").trim().slice(0, max);
}

function ownerCheck(username) {
  return text(username, 64)
    .replace(/^@/, "")
    .toLowerCase() === OWNER_USERNAME;
}

function randomId() {
  return crypto.randomUUID();
}

function randomPosition() {
  const margin = 300;

  return {
    x: Math.random() * (WORLD_SIZE - margin * 2)
      - HALF_WORLD + margin,
    z: Math.random() * (WORLD_SIZE - margin * 2)
      - HALF_WORLD + margin
  };
}

function distanceSquared(a, b) {
  const dx = a.x - b.x;
  const dz = a.z - b.z;

  return dx * dx + dz * dz;
}

function insideWorld(x, z) {
  return (
    x >= -HALF_WORLD &&
    x <= HALF_WORLD &&
    z >= -HALF_WORLD &&
    z <= HALF_WORLD
  );
}

function getRoom(socket) {
  return rooms.get(socket.data.roomId) || null;
}

function getRoomPlayer(socket) {
  const room = getRoom(socket);

  return room?.players.get(socket.id) || null;
}

function activePlayers(room) {
  return [...room.players.values()].filter(
    player => player.alive
  );
}

function emitError(socket, message) {
  socket.emit("room:error", {
    message: text(message, 200)
  });
}

function playerView(player) {
  return {
    id: player.id,
    telegramId: player.telegramId,
    name: player.name,
    nickname: player.nickname,
    x: player.x,
    z: player.z,
    angle: player.angle,
    score: player.score,
    length: player.length,
    alive: player.alive,
    owner: player.owner,
    selectedSkin: player.selectedSkin,
    selectedFrame: player.selectedFrame
  };
}

// ============================================================
// TELEGRAM WEB APP AUTHENTICATION
// ============================================================

function verifyTelegram(initData) {
  if (!initData || !process.env.BOT_TOKEN) {
    return null;
  }

  try {
    const params = new URLSearchParams(initData);
    const receivedHash = params.get("hash");

    if (!receivedHash) return null;

    params.delete("hash");

    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");

    const secretKey = crypto
      .createHmac("sha256", "WebAppData")
      .update(process.env.BOT_TOKEN)
      .digest();

    const calculatedHash = crypto
      .createHmac("sha256", secretKey)
      .update(dataCheckString)
      .digest("hex");

    const received = Buffer.from(receivedHash, "hex");
    const calculated = Buffer.from(calculatedHash, "hex");

    if (
      received.length !== calculated.length ||
      !crypto.timingSafeEqual(received, calculated)
    ) {
      return null;
    }

    const authDate = Number(params.get("auth_date"));

    if (
      !authDate ||
      Date.now() / 1000 - authDate > 86400 ||
      authDate > Date.now() / 1000 + 60
    ) {
      return null;
    }

    const user = JSON.parse(params.get("user") || "null");

    if (!user?.id) return null;

    return user;
  } catch (error) {
    return null;
  }
}

// ============================================================
// TELEGRAM BOT
// ============================================================

if (bot) {
  bot.start(async (ctx) => {
    const firstName = text(ctx.from?.first_name, 80) || "O'yinchi";

    await ctx.reply(
      `🐍 Snake Arena'ga xush kelibsiz, ${firstName}!\n\n` +
      "🌍 Katta 3D maydonda boshqa o'yinchilar bilan bellashing.\n" +
      "🍎 Oziq-ovqat yig'ing va iloningizni kattalashtiring.\n" +
      "🏆 20 daqiqalik o'yinda eng katta ilon bo'ling!\n\n" +
      "O'yinni boshlash uchun tugmani bosing.",
      Markup.inlineKeyboard([
        Markup.button.webApp("🎮 O'YINNI BOSHLASH", GAME_URL)
      ])
    );
  });

  bot.catch((error) => {
    console.error("Telegram bot xatosi:", error);
  });
}

// ============================================================
// FOOD SYSTEM
// ============================================================

function makeFood(type = null, position = null) {
  let foodType = type;

  if (!foodType) {
    const chance = Math.random();

    if (chance > 0.997) {
      foodType = "elixir";
    } else if (chance > 0.985) {
      foodType = "koin";
    } else if (chance > 0.965) {
      foodType = "juice";
    } else if (chance > 0.82) {
      foodType = "big";
    } else {
      foodType = "normal";
    }
  }

  const pos = position || randomPosition();

  const values = {
    normal: 1,
    big: 4,
    drop: 1,
    koin: 0,
    juice: 0,
    elixir: 0
  };

  return {
    id: randomId(),
    x: pos.x,
    z: pos.z,
    type: foodType,
    value: values[foodType] ?? 1
  };
}

function spawnFood(room, type = null, position = null) {
  const food = makeFood(type, position);

  room.foods.push(food);

  io.to(room.id).emit("food:spawned", food);

  return food;
}

function removeFood(room, foodId) {
  const index = room.foods.findIndex(
    food => food.id === foodId
  );

  if (index === -1) return null;

  const [food] = room.foods.splice(index, 1);

  io.to(room.id).emit("food:removed", {
    id: food.id
  });

  return food;
}

function scheduleFoodRespawn(room) {
  setTimeout(() => {
    if (
      rooms.get(room.id) !== room ||
      room.status === "finished"
    ) {
      return;
    }

    while (room.foods.length < FOOD_TARGET) {
      spawnFood(room);
    }
  }, FOOD_RESPAWN_DELAY);
}

function dropPlayerFood(room, player) {
  const amount = Math.min(
    60,
    Math.max(5, Math.floor(player.length / 2))
  );

  for (let i = 0; i < amount; i++) {
    const angle = Math.random() * Math.PI * 2;
    const distance = Math.random() * 15;

    spawnFood(room, "drop", {
      x: player.x + Math.cos(angle) * distance,
      z: player.z + Math.sin(angle) * distance
    });
  }
}

// ============================================================
// ROOM SYSTEM
// ============================================================

function broadcastRooms() {
  const list = [...rooms.values()]
    .filter(room => !room.private && room.status !== "finished")
    .map(room => ({
      id: room.id,
      name: room.name,
      count: activePlayers(room).length,
      limit: MAX_PLAYERS,
      status: room.status
    }));

  io.emit("rooms:list", list);
}

function createRoom(options = {}) {
  const id = String(nextRoomId++);

  const room = {
    id,
    name: text(options.name || `Arena ${id}`, 24),
    private: Boolean(options.private),
    password: text(options.password, 100),

    players: new Map(),

    foods: Array.from(
      { length: FOOD_TARGET },
      () => makeFood()
    ),

    status: "waiting",

    countdownStartedAt: null,
    countdownTimer: null,

    gameStartedAt: null,
    gameEndsAt: null,
    gameTimer: null,

    finishing: false
  };

  rooms.set(id, room);

  return room;
}

function stopCountdown(room) {
  if (room.countdownTimer) {
    clearInterval(room.countdownTimer);
    room.countdownTimer = null;
  }

  room.countdownStartedAt = null;
}

function startCountdown(room) {
  if (room.status !== "waiting") return;
  if (room.countdownTimer) return;
  if (activePlayers(room).length < MIN_PLAYERS) return;

  room.countdownStartedAt = Date.now();

  io.to(room.id).emit("game:countdown", {
    seconds: COUNTDOWN_SECONDS
  });

  room.countdownTimer = setInterval(() => {
    if (activePlayers(room).length < MIN_PLAYERS) {
      stopCountdown(room);

      io.to(room.id).emit("game:countdown_cancelled", {
        message: "O'yinni boshlash uchun kamida 5 o'yinchi kerak."
      });

      return;
    }

    const elapsed = Math.floor(
      (Date.now() - room.countdownStartedAt) / 1000
    );

    const remaining = Math.max(
      0,
      COUNTDOWN_SECONDS - elapsed
    );

    io.to(room.id).emit("game:countdown", {
      seconds: remaining
    });

    if (remaining === 0) {
      stopCountdown(room);
      startGame(room);
    }
  }, 1000);
}

function startGame(room) {
  if (room.status !== "waiting") return;
  if (activePlayers(room).length < MIN_PLAYERS) return;

  room.status = "playing";
  room.gameStartedAt = Date.now();
  room.gameEndsAt = room.gameStartedAt + GAME_DURATION;

  io.to(room.id).emit("game:started", {
    duration: GAME_DURATION,
    endsAt: room.gameEndsAt
  });

  room.gameTimer = setTimeout(() => {
    finishGame(room).catch(error => {
      console.error("Game finish:", error);
    });
  }, GAME_DURATION);

  broadcastRooms();
}

// ============================================================
// GAME RESULT AND REWARDS
// ============================================================

// 1-, 2-, 3-o'rin Olmos mukofotlari kelishilgan.
// Koin reyting mukofotlari uchun miqdor hali belgilanmagan.
// Shu sababli noma'lum miqdor o'zboshimchalik bilan berilmaydi.

async function savePlayerResult(player, place, roomId) {
  if (player.owner || !player.telegramId) {
    return { diamonds: 0, coins: 0 };
  }

  if (player.resultSaved) {
    return { diamonds: 0, coins: 0 };
  }

  player.resultSaved = true;

  const diamonds = DIAMOND_REWARDS[place] || 0;

  if (diamonds > 0) {
    await DB.addDiamonds(
      player.telegramId,
      diamonds,
      `game_place_${place}`
    );
  }

  await DB.recordGame(
    player.telegramId,
    place === 1,
    player.score,
    player.length,
    {
      placement: place,
      room_id: roomId,
      diamonds_earned: diamonds,
      coins_earned: 0
    }
  );

  await DB.addXP(
    player.telegramId,
    Math.max(1, Math.floor(player.score))
  );

  return {
    diamonds,
    coins: 0
  };
}

async function saveEliminatedPlayer(player, roomId) {
  if (player.owner || !player.telegramId || player.resultSaved) {
    return;
  }

  player.resultSaved = true;

  await DB.recordGame(
    player.telegramId,
    false,
    player.score,
    player.length,
    {
      placement: 0,
      room_id: roomId
    }
  );

  await DB.addXP(
    player.telegramId,
    Math.max(1, Math.floor(player.score))
  );
}

async function finishGame(room) {
  if (
    !room ||
    room.status !== "playing" ||
    room.finishing
  ) {
    return;
  }

  room.finishing = true;
  room.status = "finished";

  if (room.gameTimer) {
    clearTimeout(room.gameTimer);
    room.gameTimer = null;
  }

  const ranking = activePlayers(room).sort(
    (a, b) =>
      b.length - a.length ||
      b.score - a.score
  );

  const results = [];

  for (let i = 0; i < ranking.length; i++) {
    const player = ranking[i];
    const place = i + 1;

    let reward = { diamonds: 0, coins: 0 };

    try {
      reward = await savePlayerResult(
        player,
        place,
        room.id
      );
    } catch (error) {
      console.error("Player result save:", error);
    }

    results.push({
      id: player.id,
      name: player.name,
      place,
      length: player.length,
      score: player.score,
      diamonds: reward.diamonds,
      coins: reward.coins,
      owner: player.owner
    });
  }

  io.to(room.id).emit("game:finished", {
    results,
    winner: results[0] || null
  });

  broadcastRooms();

  setTimeout(() => {
    for (const player of room.players.values()) {
      const playerSocket = io.sockets.sockets.get(player.id);

      if (playerSocket) {
        playerSocket.leave(room.id);
        playerSocket.data.roomId = null;
      }
    }

    rooms.delete(room.id);
    broadcastRooms();
  }, 30000);
}

// ============================================================
// PLAYER DEATH
// ============================================================

async function killPlayer(room, player, reason = "death") {
  if (!player || !player.alive) return;

  player.alive = false;

  dropPlayerFood(room, player);

  try {
    await saveEliminatedPlayer(player, room.id);
  } catch (error) {
    console.error("Eliminated player save:", error);
  }

  io.to(room.id).emit("player:died", {
    id: player.id,
    reason
  });

  const playerSocket = io.sockets.sockets.get(player.id);

  if (playerSocket) {
    playerSocket.emit("player:eliminated", {
      message: "Siz yengildingiz!"
    });
  }

  io.to(room.id).emit("room:count", {
    count: activePlayers(room).length,
    limit: MAX_PLAYERS
  });

  if (
    room.status === "waiting" &&
    activePlayers(room).length < MIN_PLAYERS
  ) {
    stopCountdown(room);

    io.to(room.id).emit("game:countdown_cancelled", {
      message: "O'yinchilar soni yetarli emas."
    });
  }
}

// ============================================================
// PLAYER JOIN
// ============================================================

function joinRoom(socket, room) {
  if (!room || room.status === "finished") {
    emitError(socket, "Xona topilmadi yoki o'yin tugagan.");
    return;
  }

  if (room.players.size >= MAX_PLAYERS) {
    emitError(socket, "Xona to'lgan. Maksimal 50 o'yinchi.");
    return;
  }

  if (socket.data.roomId) {
    leaveRoom(socket);
  }

  const position = randomPosition();

  const player = {
    id: socket.id,

    telegramId: socket.data.telegramId,
    username: socket.data.username,

    name: socket.data.nickname || socket.data.name,
    nickname: socket.data.nickname || socket.data.name,

    owner: socket.data.owner,

    x: position.x,
    z: position.z,
    angle: Math.random() * Math.PI * 2,

    score: 0,
    length: 5,

    alive: true,

    boostUntil: 0,
    elixirUntil: 0,

    lastUpdate: Date.now(),
    disconnectedAt: null,

    resultSaved: false,

    selectedSkin: socket.data.selectedSkin || "default",
    selectedFrame: socket.data.selectedFrame || "default"
  };

  room.players.set(socket.id, player);

  socket.join(room.id);
  socket.data.roomId = room.id;

  socket.emit("room:joined", {
    roomId: room.id,
    roomName: room.name,
    worldSize: WORLD_SIZE,
    limit: MAX_PLAYERS,
    status: room.status,
    gameEndsAt: room.gameEndsAt,
    self: playerView(player),
    players: [...room.players.values()].map(playerView),
    foods: room.foods
  });

  socket.to(room.id).emit(
    "player:joined",
    playerView(player)
  );

  io.to(room.id).emit("room:count", {
    count: activePlayers(room).length,
    limit: MAX_PLAYERS
  });

  if (room.status === "waiting") {
    startCountdown(room);
  }

  broadcastRooms();
}

// ============================================================
// DISCONNECT / LEAVE
// ============================================================

function leaveRoom(socket) {
  const roomId = socket.data.roomId;

  if (!roomId) return;

  const room = rooms.get(roomId);

  if (room) {
    const player = room.players.get(socket.id);

    if (player && player.alive) {
      player.disconnectedAt = Date.now();

      const playerId = player.id;

      setTimeout(async () => {
        const currentRoom = rooms.get(roomId);
        const currentPlayer =
          currentRoom?.players.get(playerId);

        if (
          currentPlayer &&
          currentPlayer.alive &&
          currentPlayer.disconnectedAt
        ) {
          await killPlayer(
            currentRoom,
            currentPlayer,
            "disconnect_timeout"
          );

          currentRoom.players.delete(playerId);

          broadcastRooms();
        }
      }, DISCONNECT_TIME);
    }

    socket.to(roomId).emit("player:left", {
      id: socket.id
    });
  }

  socket.leave(roomId);
  socket.data.roomId = null;

  broadcastRooms();
}

// ============================================================
// GAME MOVEMENT
// ============================================================

function handlePlayerMove(socket, data = {}) {
  const room = getRoom(socket);
  const player = getRoomPlayer(socket);

  if (
    !room ||
    !player ||
    !player.alive ||
    room.status !== "playing"
  ) {
    return;
  }

  const x = Number(data.x);
  const z = Number(data.z);
  const angle = Number(data.angle);

  if (![x, z, angle].every(Number.isFinite)) return;
  if (!insideWorld(x, z)) {
    killPlayer(room, player, "wall_collision");
    return;
  }

  const now = Date.now();

  const dt = Math.min(
    0.15,
    Math.max(0.016, (now - player.lastUpdate) / 1000)
  );

  const boosted = now < player.boostUntil;
  const speed = boosted
    ? BASE_SPEED * BOOST_MULTIPLIER
    : BASE_SPEED;

  const maxStep = speed * dt + 2;

  const dx = x - player.x;
  const dz = z - player.z;

  const moved = Math.sqrt(dx * dx + dz * dz);

  // Client yuborgan koordinatalarning tezligi tekshiriladi.
  if (moved > maxStep) {
    return;
  }

  player.x = x;
  player.z = z;
  player.angle = angle;
  player.lastUpdate = now;

  io.to(room.id).emit("player:moved", playerView(player));

  checkFoodCollision(room, player);
  checkSnakeCollision(room, player);

  updateRoomLeaderboard(room);
}

// ============================================================
// FOOD COLLECTION
// ============================================================

async function checkFoodCollision(room, player) {
  if (!player.alive) return;

  const radiusSquared = 25;

  for (const food of [...room.foods]) {
    if (distanceSquared(player, food) > radiusSquared) {
      continue;
    }
    const removed = removeFood(room, food.id);

    if (!removed) continue;

    if (food.type === "normal" || food.type === "drop") {
      player.score += food.value;
      player.length += 1;
    }

    if (food.type === "big") {
      player.score += food.value;
      player.length += 3;
    }

    if (food.type === "koin") {
      try {
        if (!player.owner) {
          await DB.addCoins(
            player.telegramId,
            1,
            "map_koin"
          );
        }

        player.score += 1;
      } catch (error) {
        console.error("Koin reward:", error);
      }
    }

    if (food.type === "juice" && JUICE_DURATION > 0) {
      player.boostUntil = Date.now() + JUICE_DURATION;

      io.to(player.id).emit("player:boost", {
        duration: JUICE_DURATION
      });
    }
    if (food.type === "elixir") {
      player.elixirUntil = Date.now() + ELIXIR_DURATION;

      io.to(player.id).emit("player:elixir", {
        duration: ELIXIR_DURATION
      });
    }

    io.to(room.id).emit("food:collected", {
      id: player.id,
      score: player.score,
      length: player.length,
      foodType: food.type
    });

    scheduleFoodRespawn(room);
  }
}

// ============================================================
// SNAKE COLLISION
// O'z tanasiga tegish o'limga sabab bo'lmaydi.
// ============================================================

function checkSnakeCollision(room, player) {
  if (!player.alive || room.status !== "playing") return;

  for (const other of activePlayers(room)) {
    if (other.id === player.id) continue;

    const radius = 4.5;

    if (distanceSquared(player, other) <= radius * radius) {
      killPlayer(room, player, "snake_collision");
      return;
    }
  }
  // ============================================================
// LEADERBOARD IN ROOM
// ============================================================

function updateRoomLeaderboard(room) {
  const ranking = activePlayers(room)
    .sort((a, b) =>
      b.length - a.length ||
      b.score - a.score
    )
    .slice(0, 5)
    .map(player => ({
      id: player.id,
      name: player.name,
      score: player.score,
      length: player.length
    }));

  io.to(room.id).emit("leaderboard", ranking);
}
  ==========================================================
// AUTH MIDDLEWARE
// ============================================================

io.use(async (socket, next) => {
  try {
    const user = verifyTelegram(
      socket.handshake.auth?.initData
    );

    if (!user) {
      return next(
        new Error("Telegram tasdiqlanmadi. Bot orqali kiring.")
      );
    }

    const username = user.username || "";
    const fullName = [
      user.first_name,
      user.last_name
    ].filter(Boolean).join(" ");

    const player = await DB.getPlayer(
      user.id,
      username,
      {
        first_name: user.first_name,
        last_name: user.last_name
      }
    );

    socket.data.telegramId = String(user.id);
    socket.data.username = username;

    socket.data.name =
      fullName ||
      username ||
      "O'yinchi";

    socket.data.nickname =
      player.nickname ||
      socket.data.name;

    socket.data.owner = ownerCheck(username);

    socket.data.selectedSkin =
      player.selected_skin || "default";

    socket.data.selectedFrame =
      player.selected_frame || "default";

    next();
  } catch (error) {
    console.error("Telegram auth:", error);
    next(new Error("Server yoki baza xatosi."));
  }
});
     // ============================================================
// SOCKET CONNECTION
// ============================================================

io.on("connection", async (socket) => {
  console.log("O'yinchi ulandi:", socket.data.name);

  // ----------------------------------------------------------
  // PROFILE
  // ----------------------------------------------------------

  socket.on("profile:get", async () => {
    try {
      const profile = await DB.getProfile(
        socket.data.telegramId
      );

      socket.emit("profile:data", profile);
    } catch (error) {
      console.error("Profile:", error);
      emitError(socket, "Profilni yuklashda xatolik.");
    }
  });

  socket.on("profile:public", async (data = {}) => {
    try {
      const profile = await DB.getPublicProfile(data.playerId);

      socket.emit("profile:public:data", profile);
    } catch (error) {
      emitError(socket, "O'yinchi profilini olishda xatolik.");
    }
  });

  socket.on("profile:nickname", async (data = {}) => {
    try {
      const result = await DB.updateNickname(
        socket.data.telegramId,
        data.nickname
      );

      if (!result) {
        emitError(socket, "Nikni o'zgartirib bo'lmadi.");
        return;
      }

      socket.data.nickname = result.nickname;

      const profile = await DB.getProfile(
        socket.data.telegramId
      );

      socket.emit("profile:data", profile);
      socket.emit("profile:nickname:success", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });
  ----------------------------------------------------------
  // SHOP
  // ----------------------------------------------------------

  socket.on("shop:list", async (data = {}) => {
    try {
      const items = await DB.getShopItems(
        data.type || null
      );

      socket.emit("shop:data", items);
    } catch (error) {
      emitError(socket, "Do'konni yuklashda xatolik.");
    }
  });

  socket.on("shop:buy", async (data = {}) => {
    try {
      const result = await DB.purchaseShopItem(
        socket.data.telegramId,
        data.itemId
      );

      socket.emit("shop:purchase:result", result);

      if (result.success) {
        const profile = await DB.getProfile(
          socket.data.telegramId
        );

        socket.emit("profile:data", profile);
      }
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("skin:select", async (data = {}) => {
    try {
      const result = await DB.selectSkin(
        socket.data.telegramId,
        data.skinId
      );

      if (!result) {
        emitError(socket, "Bu ilon terisi sizda mavjud emas.");
        return;
      }

      socket.data.selectedSkin = result.selected_skin;

      socket.emit("skin:selected", result);
      socket.emit(
        "profile:data",
        await DB.getProfile(socket.data.telegramId)
      );
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("frame:select", async (data = {}) => {
    try {
      const result = await DB.selectFrame(
        socket.data.telegramId,
        data.frameId
      );

      if (!result) {
        emitError(socket, "Bu ramka sizda mavjud emas.");
        return;
      }

      socket.data.selectedFrame = result.selected_frame;

      socket.emit("frame:selected", result);
      socket.emit(
        "profile:data",
        await DB.getProfile(socket.data.telegramId)
      );
    } catch (error) {
      emitError(socket, error.message);
    }
  });
   // ----------------------------------------------------------
  // GLOBAL LEADERBOARD
  // ----------------------------------------------------------

  socket.on("leaderboard:get", async () => {
    try {
      const players = await DB.getTopPlayers(100);

      socket.emit("leaderboard:global", players);
    } catch (error) {
      emitError(socket, "Reytingni yuklashda xatolik.");
    }
  });
  // ----------------------------------------------------------
  // GLOBAL CHAT
  // ----------------------------------------------------------

  socket.on("globalchat:history", async (data = {}) => {
    try {
      const messages = await DB.getGlobalMessages(
        data.limit || 50,
        data.beforeId || null
      );

      socket.emit("globalchat:history:data", messages);
    } catch (error) {
      emitError(socket, "Global chatni yuklashda xatolik.");
    }
  });

  socket.on("globalchat:send", async (data = {}) => {
    try {
      const message = await DB.sendGlobalMessage(
        socket.data.telegramId,
        data.message
      );

      io.emit("globalchat:message", {
        ...message,
        nickname: socket.data.nickname,
        username: socket.data.username
      });
    } catch (error) {
      emitError(socket, error.message);
    }
  });
  // ----------------------------------------------------------
  // ROOM CHAT
  // ----------------------------------------------------------

  socket.on("roomchat:history", async () => {
    try {
      const room = getRoom(socket);

      if (!room) {
        emitError(socket, "Avval o'yin xonasiga kiring.");
        return;
      }

      const messages = await DB.getRoomMessages(room.id, 50);

      socket.emit("roomchat:history:data", messages);
    } catch (error) {
      emitError(socket, "Xona chatini yuklashda xatolik.");
    }
  });

  socket.on("roomchat:send", async (data = {}) => {
    try {
      const room = getRoom(socket);

      if (!room) {
        emitError(socket, "Avval o'yin xonasiga kiring.");
        return;
      }

      const message = await DB.sendRoomMessage(
        room.id,
        socket.data.telegramId,
        data.message
      );

      io.to(room.id).emit("roomchat:message", {
        ...message,
        nickname: socket.data.nickname
      });
    } catch (error) {
      emitError(socket, error.message);
    }
  });
  // ----------------------------------------------------------
  // FRIENDS
  // ----------------------------------------------------------

  socket.on("friends:list", async () => {
    try {
      const friends = await DB.getFriends(
        socket.data.telegramId
      );

      socket.emit("friends:data", friends);
    } catch (error) {
      emitError(socket, "Do'stlarni yuklashda xatolik.");
    }
  });

  socket.on("friends:requests", async () => {
    try {
      const requests = await DB.getFriendRequests(
        socket.data.telegramId
      );

      socket.emit("friends:requests:data", requests);
    } catch (error) {
      emitError(socket, "So'rovlarni yuklashda xatolik.");
    }
  });

  socket.on("friends:request", async (data = {}) => {
    try {
      const result = await DB.sendFriendRequest(
        socket.data.telegramId,
        data.playerId
      );

      socket.emit("friends:request:result", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("friends:respond", async (data = {}) => {
    try {
      const result = await DB.respondFriendRequest(
        socket.data.telegramId,
        data.friendshipId,
        Boolean(data.accept)
      );

      socket.emit("friends:respond:result", result);

      if (result.success) {
        socket.emit(
          "friends:data",
          await DB.getFriends(socket.data.telegramId)
        );
      }
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("friends:remove", async (data = {}) => {
    try {
      const result = await DB.removeFriend(
        socket.data.telegramId,
        data.playerId
      );

      socket.emit("friends:remove:result", {
        success: result
      });

      socket.emit(
        "friends:data",
        await DB.getFriends(socket.data.telegramId)
      );
    } catch (error) {
      emitError(socket, error.message);
    }
  });
    
  // ----------------------------------------------------------
  // PRIVATE MESSAGES
  // ----------------------------------------------------------

  socket.on("dm:history", async (data = {}) => {
    try {
      const messages = await DB.getPrivateMessages(
        socket.data.telegramId,
        data.playerId,
        data.limit || 50
      );

      socket.emit("dm:history:data", {
        playerId: String(data.playerId),
        messages
      });
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("dm:send", async (data = {}) => {
    try {
      const result = await DB.sendPrivateMessage(
        socket.data.telegramId,
        data.playerId,
        data.message
      );

      if (!result.success) {
        socket.emit("dm:send:result", result);
        return;
      }

      const message = {
        ...result.message,
        sender_nickname: socket.data.nickname
      };

      socket.emit("dm:message", message);
      socket.emit("dm:send:result", { success: true });

      for (const connected of io.sockets.sockets.values()) {
        if (
          String(connected.data.telegramId) ===
          String(data.playerId)
        ) {
          connected.emit("dm:message", message);
        }
      }
    } catch (error) {
      emitError(socket, error.message);
    }
  });
  
  // ----------------------------------------------------------
  // SETTINGS
  // ----------------------------------------------------------

  socket.on("settings:get", async () => {
    try {
      const settings = await DB.getSettings(
        socket.data.telegramId
      );

      socket.emit("settings:data", settings);
    } catch (error) {
      emitError(socket, "Sozlamalarni olishda xatolik.");
    }
  });

  socket.on("settings:update", async (data = {}) => {
    try {
      const settings = await DB.updateSettings(
        socket.data.telegramId,
        data
      );

      socket.emit("settings:data", settings);
      socket.emit("settings:updated", {
        success: true
      });
    } catch (error) {
      emitError(socket, error.message);
    }
  });
  // ----------------------------------------------------------
  // NOTIFICATIONS
  // ----------------------------------------------------------

  socket.on("notifications:get", async () => {
    try {
      const notifications = await DB.getNotifications(
        socket.data.telegramId,
        50
      );

      socket.emit("notifications:data", notifications);
    } catch (error) {
      emitError(socket, "Bildirishnomalarni olishda xatolik.");
    }
  });

  socket.on("notifications:read", async (data = {}) => {
    try {
      const success = await DB.markNotificationRead(
        socket.data.telegramId,
        data.notificationId
      );

      socket.emit("notifications:read:result", { success });
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("notifications:readall", async () => {
    try {
      const count = await DB.markAllNotificationsRead(
        socket.data.telegramId
      );

      socket.emit("notifications:readall:result", {
        count
      });
    } catch (error) {
      emitError(socket, error.message);
    }
    });

  // ----------------------------------------------------------
  // ROOM INVITATIONS
  // ----------------------------------------------------------

  socket.on("room:invite", async (data = {}) => {
    try {
      const room = getRoom(socket);

      if (!room) {
        emitError(socket, "Avval xonaga kiring.");
        return;
      }

      const result = await DB.createRoomInvite(
        socket.data.telegramId,
        data.playerId,
        room.id
      );

      socket.emit("room:invite:result", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("room:invite:respond", async (data = {}) => {
    try {
      const result = await DB.respondRoomInvite(
        socket.data.telegramId,
        data.inviteId,
        Boolean(data.accept)
      );

      socket.emit("room:invite:respond:result", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });
  // ----------------------------------------------------------
  // ROOMS LIST
  // ----------------------------------------------------------

  socket.on("rooms:list", () => {
    socket.emit(
      "rooms:list",
      [...rooms.values()]
        .filter(room =>
          !room.private &&
          room.status !== "finished"
        )
        .map(room => ({
          id: room.id,
          name: room.name,
          count: activePlayers(room).length,
          limit: MAX_PLAYERS,
          status: room.status
        }))
    );
  });
  // ----------------------------------------------------------
  // QUICK JOIN
  // ----------------------------------------------------------

  socket.on("room:quick", () => {
    let room = [...rooms.values()].find(
      item =>
        !item.private &&
        item.status !== "finished" &&
        item.players.size < MAX_PLAYERS
    );

    if (!room) {
      room = createRoom();
    }

    joinRoom(socket, room);
  });
  // ----------------------------------------------------------
  // CREATE ROOM
  // ----------------------------------------------------------

  socket.on("room:create", (data = {}) => {
    const isPrivate = Boolean(data.isPrivate);
    const password = text(data.password, 100);

    if (isPrivate && password.length < 4) {
      emitError(socket, "Parol kamida 4 ta belgidan iborat bo'lsin.");
      return;
    }

    const room = createRoom({
      name: data.roomName || "Yangi xona",
      private: isPrivate,
      password
    });

    joinRoom(socket, room);
  });
    // ----------------------------------------------------------
  // JOIN ROOM
  // ----------------------------------------------------------

  socket.on("room:join", (data = {}) => {
    const room = rooms.get(String(data.roomId || ""));

    if (!room) {
      emitError(socket, "Xona topilmadi.");
      return;
    }

    if (
      room.private &&
      text(data.password, 100) !== room.password
    ) {
      emitError(socket, "Parol noto'g'ri.");
      return;
    }

    joinRoom(socket, room);
  });
  // ----------------------------------------------------------
  // MOVEMENT
  // ----------------------------------------------------------

  socket.on("player:move", (data = {}) => {
    handlePlayerMove(socket, data);
  });
  // ----------------------------------------------------------
  // MOVEMENT
  // ----------------------------------------------------------

  socket.on("player:move", (data = {}) => {
    handlePlayerMove(socket, data);
  });

  // ----------------------------------------------------------
  // LEAVE ROOM
  // ----------------------------------------------------------

  socket.on("room:leave", () => {
    leaveRoom(socket);
  });

  // ----------------------------------------------------------
  // JUICE BUTTON
  // ----------------------------------------------------------

  socket.on("player:boost", () => {
    const room = getRoom(socket);
    const player = getRoomPlayer(socket);

    if (!room || !player || !player.alive) return;
    if (JUICE_DURATION <= 0) return;

    // Tezlik faqat sharbat yig'ilgandan keyin beriladi.
    if (player.boostUntil <= Date.now()) return;

    socket.emit("player:boost", {
      duration: player.boostUntil - Date.now()
    });
  });
  // ----------------------------------------------------------
  // DISCONNECT
  // ----------------------------------------------------------

  socket.on("disconnect", () => {
    console.log("O'yinchi uzildi:", socket.data.name);
    leaveRoom(socket);
  });

  // ----------------------------------------------------------
  // INITIAL DATA
  // ----------------------------------------------------------

  try {
    socket.emit(
      "profile:data",
      await DB.getProfile(socket.data.telegramId)
    );

    socket.emit(
      "settings:data",
      await DB.getSettings(socket.data.telegramId)
    );
  } catch (error) {
    console.error("Initial data:", error);
  }
});

// ============================================================
// START SERVER
// ============================================================

async function startServer() {
  try {
    await DB.initDatabase();

    server.listen(PORT, () => {
      console.log("----------------------------------");
      console.log("🐍 SNAKE ARENA SERVER ONLINE");
      console.log("Port:", PORT);
      console.log("World:", WORLD_SIZE);
      console.log("Maximum players:", MAX_PLAYERS);
      console.log("Minimum players:", MIN_PLAYERS);
      console.log("Game duration:", GAME_DURATION / 60000, "minutes");
      console.log("PostgreSQL: connected");
      console.log("----------------------------------");
    });

    if (bot) {
      await bot.launch();
      console.log("Telegram bot ishga tushdi.");
    } else {
      console.log("BOT_TOKEN mavjud emas. Bot ishga tushmadi.");
    }
  } catch (error) {
    console.error("Serverni ishga tushirish xatosi:", error);
    process.exit(1);
  }
        }
  // ============================================================
// GRACEFUL SHUTDOWN
// ============================================================

async function shutdown(signal) {
  if (shuttingDown) return;

  shuttingDown = true;

  console.log(`${signal}: server to'xtatilmoqda...`);

  for (const room of rooms.values()) {
    stopCountdown(room);

    if (room.gameTimer) {
      clearTimeout(room.gameTimer);
    }
  }

  if (bot) {
    try {
      await bot.stop(signal);
    } catch (error) {
      console.error("Bot stop:", error);
    }
  }

  io.close();

  server.close(async () => {
    try {
      await DB.closeDatabase();
    } catch (error) {
      console.error("Database close:", error);
    }

    process.exit(0);
  });

  setTimeout(() => process.exit(1), 10000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

process.on("unhandledRejection", (error) => {
  console.error("Unhandled rejection:", error);
});

process.on("uncaughtException", (error) => {
  console.error("Uncaught exception:", error);
  shutdown("uncaughtException");
});

startServer();
  
