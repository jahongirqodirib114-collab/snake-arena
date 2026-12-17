
"use strict";

const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { Server } = require("socket.io");
const { Telegraf, Markup } = require("telegraf");
const DB = require("./database");

// ==================================================
// CONFIGURATION
// ==================================================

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

// ==================================================
// SERVER
// ==================================================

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

// ==================================================
// HTTP ROUTES
// ==================================================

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
    res.json({ success: true, players });
  } catch (error) {
    console.error("Leaderboard:", error);

    res.status(500).json({
      success: false,
      message: "Reytingni olishda xatolik."
    });
  }
});

// ==================================================
// HELPERS
// ==================================================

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

// ==================================================
// TELEGRAM WEB APP AUTHENTICATION
// ==================================================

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
    console.error("Telegram auth:", error);
    return null;
  }
}

// ==================================================
// FOOD SYSTEM
// ==================================================

function createFood(room, type = "normal", value = 1) {
  const position = randomPosition();

  const food = {
    id: randomId(),
    x: position.x,
    z: position.z,
    type,
    value
  };

  room.foods.set(food.id, food);
  io.to(room.id).emit("food:spawned", food);

  return food;
}

function createInitialFood(room) {
  for (let i = 0; i < FOOD_TARGET; i++) {
    createFood(room);
  }

  createFood(room, "juice", 1);
  createFood(room, "elixir", 1);
  createFood(room, "coin", 1);
}

function scheduleFoodRespawn(room, type = "normal", value = 1) {
  setTimeout(() => {
    if (room.status === "finished") return;
    createFood(room, type, value);
  }, FOOD_RESPAWN_DELAY);
}

function removeFood(room, foodId) {
  const food = room.foods.get(foodId);

  if (!food) return null;

  room.foods.delete(foodId);

  io.to(room.id).emit("food:removed", {
    id: foodId
  });

  return food;
}

// ==================================================
// ROOM CREATION
// ==================================================

function createRoom(options = {}) {
  const id = String(nextRoomId++);

  const room = {
    id,
    name: text(options.name || "Snake Arena", 50),
    private: Boolean(options.private),
    password: text(options.password || "", 100),

    status: "waiting",

    players: new Map(),
    foods: new Map(),

    countdown: null,
    countdownEnd: null,
    gameTimer: null,

    createdAt: Date.now(),
    endsAt: null
  };

  rooms.set(id, room);

  return room;
}

// ==================================================
// ROOM LIST
// ==================================================

function getRoomList() {
  return [...rooms.values()]
    .filter(room => room.status !== "finished")
    .map(room => ({
      id: room.id,
      name: room.name,
      count: activePlayers(room).length,
      limit: MAX_PLAYERS,
      isPrivate: room.private,
      status: room.status
    }));
}

function broadcastRoomList() {
  io.emit("rooms:list", getRoomList());
}

// ==================================================
// PLAYER CREATION
// ==================================================

function createRoomPlayer(user, socketId) {
  const position = randomPosition();

  const username = text(user.username || "", 64);

  return {
    id: socketId,
    telegramId: String(user.id),
    username,

    name: text(
      [user.first_name, user.last_name]
        .filter(Boolean)
        .join(" ") || "Player",
      80
    ),

    nickname: text(user.nickname || user.first_name || "Player", 24),

    x: position.x,
    z: position.z,
    angle: Math.random() * Math.PI * 2,

    score: 0,
    length: 5,

    alive: true,
    owner: ownerCheck(username),

    selectedSkin: "default",
    selectedFrame: "default",

    boostUntil: 0,
    elixirUntil: 0,

    disconnectedAt: null,
    disconnectTimer: null,

    joinedAt: Date.now()
  };
}

// ==================================================
// LEADERBOARD
// ==================================================

function broadcastLeaderboard(room) {
  if (!room) return;

  const players = activePlayers(room)
    .filter(player => !player.owner)
    .sort((a, b) => {
      if (b.length !== a.length) {
        return b.length - a.length;
      }

      return b.score - a.score;
    })
    .map(player => ({
      id: player.id,
      name: player.nickname,
      score: player.score,
      length: player.length
    }));

  io.to(room.id).emit("leaderboard", players);
}

// ==================================================
// ROOM COUNT
// ==================================================

function broadcastRoomCount(room) {
  if (!room) return;

  io.to(room.id).emit("room:count", {
    count: activePlayers(room).length,
    limit: MAX_PLAYERS
  });

  broadcastRoomList();
}

// ==================================================
// GAME COUNTDOWN
// ==================================================

function cancelCountdown(room) {
  if (!room || !room.countdown) return;

  clearInterval(room.countdown);

  room.countdown = null;
  room.countdownEnd = null;

  io.to(room.id).emit("game:countdown_cancelled", {
    message: "O‘yinchilar soni yetarli emas."
  });
}

function startCountdown(room) {
  if (
    !room ||
    room.status !== "waiting" ||
    room.countdown
  ) {
    return;
  }

  if (activePlayers(room).length < MIN_PLAYERS) {
    return;
  }

  room.countdownEnd = Date.now() + COUNTDOWN_SECONDS * 1000;

  io.to(room.id).emit("game:countdown", {
    seconds: COUNTDOWN_SECONDS
  });

  room.countdown = setInterval(() => {
    const remaining = Math.max(
      0,
      Math.ceil((room.countdownEnd - Date.now()) / 1000)
    );

    if (activePlayers(room).length < MIN_PLAYERS) {
      cancelCountdown(room);
      return;
    }

    io.to(room.id).emit("game:countdown", {
      seconds: remaining
    });

    if (remaining <= 0) {
      clearInterval(room.countdown);

      room.countdown = null;
      room.countdownEnd = null;

      startGame(room);
    }
  }, 1000);
}

// ==================================================
// GAME START
// ==================================================

function startGame(room) {
  if (!room || room.status !== "waiting") return;

  const players = activePlayers(room);

  if (players.length < MIN_PLAYERS) {
    return;
  }

  room.status = "playing";
  room.endsAt = Date.now() + GAME_DURATION;

  io.to(room.id).emit("game:started", {
    duration: GAME_DURATION,
    endsAt: room.endsAt
  });

  broadcastRoomCount(room);
  broadcastLeaderboard(room);

  room.gameTimer = setTimeout(() => {
    finishGame(room, "time");
  }, GAME_DURATION);
}

// ==================================================
// JOIN ROOM
// ==================================================

function joinRoom(socket, room, user) {
  if (!room || room.status === "finished") {
    emitError(socket, "Bu xona mavjud emas.");
    return false;
  }

  const existing = room.players.get(socket.id);

  if (existing) {
    emitError(socket, "Siz allaqachon shu xonadasiz.");
    return false;
  }

  if (activePlayers(room).length >= MAX_PLAYERS) {
    emitError(socket, "Xona to‘la. Boshqa xonani tanlang.");
    return false;
  }

  if (room.private) {
    const suppliedPassword = text(
      socket.data.roomPassword || "",
      100
    );

    if (suppliedPassword !== room.password) {
      emitError(socket, "Xona paroli noto‘g‘ri.");
      return false;
    }
  }

  const player = createRoomPlayer(user, socket.id);

  room.players.set(socket.id, player);

  socket.data.roomId = room.id;
  socket.join(room.id);

  socket.emit("room:joined", {
    roomId: room.id,
    roomName: room.name,
    self: playerView(player),
    players: [...room.players.values()]
      .filter(other => other.id !== player.id && other.alive)
      .map(playerView),
    foods: [...room.foods.values()]
  });

  socket.to(room.id).emit("player:joined", {
    player: playerView(player)
  });

  broadcastRoomCount(room);
  broadcastLeaderboard(room);

  if (room.status === "waiting") {
    if (activePlayers(room).length >= MIN_PLAYERS) {
      startCountdown(room);
    }
  }

  return true;
}

// ==================================================
// QUICK JOIN
// ==================================================

function quickJoin(socket, user) {
  let room = [...rooms.values()].find(candidate =>
    !candidate.private &&
    candidate.status !== "finished" &&
    activePlayers(candidate).length < MAX_PLAYERS
  );

  if (!room) {
    room = createRoom({
      name: "Snake Arena"
    });

    createInitialFood(room);
  }

  return joinRoom(socket, room, user);
}

// ==================================================
// CREATE ROOM
// ==================================================

function handleCreateRoom(socket, data, user) {
  const name = text(data.roomName || "Snake Arena", 50);
  const isPrivate = Boolean(data.isPrivate);
  const password = text(data.password || "", 100);

  if (isPrivate && password.length < 4) {
    emitError(socket, "Parol kamida 4 ta belgidan iborat bo‘lsin.");
    return;
  }

  const room = createRoom({
    name,
    private: isPrivate,
    password
  });

  createInitialFood(room);

  joinRoom(socket, room, user);
}

// ==================================================
// ROOM EVENTS
// ==================================================

function registerRoomEvents(socket, user) {
  socket.on("rooms:list", () => {
    socket.emit("rooms:list", getRoomList());
  });

  socket.on("room:quick", () => {
    if (getRoom(socket)) {
      emitError(socket, "Avval joriy xonadan chiqing.");
      return;
    }

    quickJoin(socket, user);
  });

  socket.on("room:create", data => {
    if (getRoom(socket)) {
      emitError(socket, "Avval joriy xonadan chiqing.");
      return;
    }

    handleCreateRoom(socket, data || {}, user);
  });

  socket.on("room:join", data => {
    if (getRoom(socket)) {
      emitError(socket, "Avval joriy xonadan chiqing.");
      return;
    }

    const room = rooms.get(String(data?.roomId || ""));

    if (!room) {
      emitError(socket, "Xona topilmadi.");
      return;
    }

    socket.data.roomPassword = text(
      data?.password || "",
      100
    );

    joinRoom(socket, room, user);

    socket.data.roomPassword = "";
  });
    }
  
// ==================================================
// PLAYER MOVEMENT
// ==================================================

function handlePlayerMove(socket, data) {
  const room = getRoom(socket);
  const player = getRoomPlayer(socket);

  if (!room || !player || !player.alive) return;
  if (room.status !== "playing") return;

  const x = Number(data?.x);
  const z = Number(data?.z);
  const angle = Number(data?.angle);

  if (
    !Number.isFinite(x) ||
    !Number.isFinite(z) ||
    !Number.isFinite(angle) ||
    !insideWorld(x, z)
  ) {
    return;
  }

  const now = Date.now();
  const elapsed = Math.min(
    0.25,
    Math.max(0, (now - (player.lastMoveAt || now)) / 1000)
  );

  const boosted = player.boostUntil > now;
  const speed = BASE_SPEED * (boosted ? BOOST_MULTIPLIER : 1);

  const maxDistance = speed * elapsed + 3;
  const actualDistance = Math.sqrt(
    distanceSquared(player, { x, z })
  );

  if (actualDistance > maxDistance) {
    return;
  }

  player.x = x;
  player.z = z;
  player.angle = angle;
  player.lastMoveAt = now;

  socket.to(room.id).emit("player:moved", playerView(player));

  checkPlayerCollisions(room, player);
}

// ==================================================
// SNAKE COLLISION
// ==================================================

function checkPlayerCollisions(room, player) {
  if (!player.alive || room.status !== "playing") return;

  const now = Date.now();

  for (const other of activePlayers(room)) {
    if (other.id === player.id) continue;

    // Bosh bilan bosh to‘qnashuvi alohida qoida
    // sifatida belgilanmagani uchun bu yerda tekshirilmaydi.

    const dx = player.x - other.x;
    const dz = player.z - other.z;

    const headDistance = Math.sqrt(dx * dx + dz * dz);

    if (headDistance < 2.2) continue;

    const segmentCount = Math.max(0, other.length - 1);

    for (let i = 1; i <= segmentCount; i++) {
      const segmentDistance = i * 2.2;

      const bodyX =
        other.x - Math.cos(other.angle) * segmentDistance;

      const bodyZ =
        other.z - Math.sin(other.angle) * segmentDistance;

      const bodyDx = player.x - bodyX;
      const bodyDz = player.z - bodyZ;

      if (bodyDx * bodyDx + bodyDz * bodyDz < 2.2 * 2.2) {
        eliminatePlayer(room, player, "snake_collision");
        return;
      }
    }
  }
}

// ==================================================
// SNAKE FOOD DROP
// ==================================================

function dropPlayerFood(room, player) {
  const amount = Math.min(
    Math.max(3, Math.floor(player.length / 2)),
    30
  );

  for (let i = 0; i < amount; i++) {
    const offsetX = (Math.random() - 0.5) * 30;
    const offsetZ = (Math.random() - 0.5) * 30;

    const food = {
      id: randomId(),
      x: Math.max(
        -HALF_WORLD,
        Math.min(HALF_WORLD, player.x + offsetX)
      ),
      z: Math.max(
        -HALF_WORLD,
        Math.min(HALF_WORLD, player.z + offsetZ)
      ),
      type: "drop",
      value: 1
    };

    room.foods.set(food.id, food);

    io.to(room.id).emit("food:spawned", food);
  }
}

// ==================================================
// FOOD COLLECTION
// ==================================================

async function collectFood(socket, data) {
  const room = getRoom(socket);
  const player = getRoomPlayer(socket);

  if (!room || !player || !player.alive) return;
  if (room.status !== "playing") return;

  const foodId = text(data?.id || "", 100);
  const food = room.foods.get(foodId);

  if (!food) return;

  const distance = Math.sqrt(
    distanceSquared(player, food)
  );

  if (distance > 10) return;

  removeFood(room, foodId);

  const now = Date.now();

  if (food.type === "juice") {
    player.boostUntil = now + JUICE_DURATION;

    socket.emit("player:juice", {
      duration: JUICE_DURATION
    });

    if (JUICE_DURATION > 0) {
      scheduleFoodRespawn(room, "juice", 1);
    }

    return;
  }

  if (food.type === "elixir") {
    player.elixirUntil = now + ELIXIR_DURATION;

    socket.emit("player:elixir", {
      duration: ELIXIR_DURATION
    });

    scheduleFoodRespawn(room, "elixir", 1);
    return;
  }

  if (food.type === "coin") {
    try {
      await DB.addCoins(player.telegramId, 1);

      socket.emit("currency:updated", {
        type: "koin",
        amount: 1
      });
    } catch (error) {
      console.error("Koin berishda xatolik:", error);
    }

    scheduleFoodRespawn(room, "coin", 1);
    return;
  }

  const value = Math.max(1, Number(food.value) || 1);
  const multiplier = player.elixirUntil > now ? 2 : 1;

  const gainedScore = value * multiplier;

  player.score += gainedScore;
  player.length += value;

  socket.emit("food:collected", {
    score: player.score,
    gainedScore,
    length: player.length
  });

  scheduleFoodRespawn(room, "normal", 1);

  broadcastLeaderboard(room);
}

// ==================================================
// PLAYER BOOST
// ==================================================

function handlePlayerBoost(socket) {
  const room = getRoom(socket);
  const player = getRoomPlayer(socket);

  if (!room || !player || !player.alive) return;
  if (room.status !== "playing") return;

  const remaining = Math.max(
    0,
    player.boostUntil - Date.now()
  );

  if (remaining <= 0) {
    socket.emit("player:boost", {
      active: false,
      message: "Tezlik uchun Juice kerak."
    });

    return;
  }

  socket.emit("player:boost", {
    active: true,
    duration: remaining
  });
}

// ==================================================
// PLAYER ELIMINATION
// ==================================================

function eliminatePlayer(room, player, reason) {
  if (!room || !player || !player.alive) return;

  player.alive = false;

  if (player.disconnectTimer) {
    clearTimeout(player.disconnectTimer);
    player.disconnectTimer = null;
  }

  dropPlayerFood(room, player);

  io.to(room.id).emit("player:died", {
    id: player.id,
    reason
  });

  const playerSocket = io.sockets.sockets.get(player.id);

  if (playerSocket) {
    playerSocket.emit("player:eliminated", {
      reason,
      score: player.score,
      length: player.length
    });
  }

  broadcastRoomCount(room);
  broadcastLeaderboard(room);

  const alive = activePlayers(room);

  if (alive.length <= 1 && room.status === "playing") {
    finishGame(room, "last_player");
  }
}

// ==================================================
// PLAYER EVENT REGISTRATION
// ==================================================

function registerGameEvents(socket) {
  socket.on("player:move", data => {
    handlePlayerMove(socket, data);
  });

  socket.on("food:collect", data => {
    collectFood(socket, data).catch(error => {
      console.error("Food collection:", error);
    });
  });

  socket.on("player:boost", () => {
    handlePlayerBoost(socket);
  });
    }

// ==================================================
// FINISH GAME
// ==================================================

async function finishGame(room, reason = "time") {
  if (!room || room.status === "finished") return;

  room.status = "finished";

  if (room.gameTimer) {
    clearTimeout(room.gameTimer);
    room.gameTimer = null;
  }

  if (room.countdown) {
    clearInterval(room.countdown);
    room.countdown = null;
  }

  // CREATOR reyting va sovrinlardan chiqariladi.
  const players = [...room.players.values()]
    .filter(player => !player.owner)
    .sort((a, b) => {
      if (b.length !== a.length) {
        return b.length - a.length;
      }

      return b.score - a.score;
    });

  const results = [];

  for (let i = 0; i < players.length; i++) {
    const player = players[i];
    const place = i + 1;

    const diamonds = DIAMOND_REWARDS[place] || 0;

    try {
      if (diamonds > 0) {
        await DB.addDiamonds(
          player.telegramId,
          diamonds,
          "snake_arena_top_" + place
        );
      }

      await DB.recordGame(
        player.telegramId,
        place === 1,
        player.score,
        player.length,
        {
          placement: place,
          coinsEarned: 0,
          diamondsEarned: diamonds,
          roomId: room.id
        }
      );

      await DB.addXP(
        player.telegramId,
        Math.max(1, Math.floor(player.score / 10))
      );
    } catch (error) {
      console.error("Natijani saqlash xatosi:", error);
    }

    results.push({
      place,
      name: player.nickname,
      score: player.score,
      length: player.length,
      diamonds,
      coins: 0
    });
  }

  const winner = results[0] || null;

  io.to(room.id).emit("game:finished", {
    reason,
    results,
    winner
  });

  broadcastRoomList();

  setTimeout(() => {
    for (const player of room.players.values()) {
      const playerSocket = io.sockets.sockets.get(player.id);

      if (playerSocket) {
        playerSocket.leave(room.id);
        delete playerSocket.data.roomId;
      }
    }

    rooms.delete(room.id);
    broadcastRoomList();
  }, 30000);
}

// ==================================================
// LEAVE ROOM
// ==================================================

function handleLeaveRoom(socket) {
  const room = getRoom(socket);
  const player = getRoomPlayer(socket);

  if (!room || !player) return;

  if (room.status !== "playing") {
    room.players.delete(socket.id);

    socket.leave(room.id);
    delete socket.data.roomId;

    socket.emit("room:left", {
      message: "Xonadan chiqdingiz."
    });

    broadcastRoomCount(room);

    if (activePlayers(room).length < MIN_PLAYERS) {
      cancelCountdown(room);
    }

    return;
  }

  // O'yin boshlangan bo'lsa, ilon 60 soniya qoladi.
  if (player.disconnectTimer) {
    clearTimeout(player.disconnectTimer);
  }

  player.disconnectedAt = Date.now();

  socket.leave(room.id);
  delete socket.data.roomId;

  io.to(room.id).emit("player:disconnected", {
    id: player.id,
    seconds: 60
  });

  player.disconnectTimer = setTimeout(() => {
    if (!player.alive) return;

    eliminatePlayer(room, player, "left_room");
  }, DISCONNECT_TIME);

  broadcastRoomCount(room);
}

// ==================================================
// SOCKET CONNECTION
// ==================================================

io.on("connection", async socket => {
  try {
    const initData = socket.handshake.auth?.initData;
    const telegramUser = verifyTelegram(initData);

    if (!telegramUser) {
      socket.emit("auth:error", {
        message: "Telegram orqali qayta kiring."
      });

      socket.disconnect(true);
      return;
    }

    const username = text(telegramUser.username || "", 64);

    const profile = await DB.getPlayer(
      telegramUser.id,
      username,
      {
        first_name: telegramUser.first_name,
        last_name: telegramUser.last_name,
        photo_url: telegramUser.photo_url
      }
    );

    socket.data.telegramUser = telegramUser;
    socket.data.telegramId = String(telegramUser.id);
    socket.data.username = username;

    socket.emit("auth:success", {
      id: String(telegramUser.id),
      name: profile.nickname || profile.first_name,
      owner: ownerCheck(username)
    });

    registerRoomEvents(socket, telegramUser);
    registerGameEvents(socket);

    socket.on("room:leave", () => {
      handleLeaveRoom(socket);
    });

    socket.on("disconnect", () => {
      handleLeaveRoom(socket);
    });

    socket.on("leaderboard:get", async () => {
      try {
        const players = await DB.getTopPlayers(100);

        socket.emit("leaderboard:global", players);
      } catch (error) {
        console.error("Global leaderboard:", error);
      }
    });

    socket.on("profile:get", async () => {
      try {
        const profileData = await DB.getProfile(
          telegramUser.id
        );

        socket.emit("profile:data", profileData);
      } catch (error) {
        console.error("Profile:", error);
      }
    });

  } catch (error) {
    console.error("Socket connection:", error);

    socket.emit("auth:error", {
      message: "Serverda xatolik yuz berdi."
    });

    socket.disconnect(true);
  }
});

// ==================================================
// TELEGRAM BOT
// ==================================================

if (bot) {
  bot.start(async ctx => {
    try {
      const user = ctx.from;

      await DB.getPlayer(
        user.id,
        user.username || "",
        {
          first_name: user.first_name,
          last_name: user.last_name
        }
      );

      await ctx.reply(
        `🐍 SALOM, ${user.first_name || "O‘YINCHI"}!\n\n` +
        "🎮 SNAKE ARENA olamiga xush kelibsiz!\n" +
        "🏆 Boshqa o‘yinchilar bilan bellashing.\n" +
        "💎 G‘alaba qozoning va Almaz yuting!\n\n" +
        "O‘yinni boshlash uchun tugmani bosing.",
        Markup.inlineKeyboard([
          [
            Markup.button.webApp(
              "🎮 O‘YINNI BOSHLASH",
              GAME_URL
            )
          ]
        ])
      );
    } catch (error) {
      console.error("Bot start:", error);

      ctx.reply("Xatolik yuz berdi. Keyinroq urinib ko‘ring.");
    }
  });

  bot.catch(error => {
    console.error("Telegram bot xatosi:", error);
  });
}

// ==================================================
// SERVER START
// ==================================================

async function startServer() {
  try {
    await DB.initDatabase();

    server.listen(PORT, "0.0.0.0", () => {
      console.log("--------------------------------");
      console.log("SNAKE ARENA SERVER IS ONLINE");
      console.log("Port:", PORT);
      console.log("World:", WORLD_SIZE);
      console.log("Max players:", MAX_PLAYERS);
      console.log("Min players:", MIN_PLAYERS);
      console.log("Game duration: 20 minutes");
      console.log("--------------------------------");
    });

    if (bot) {
      await bot.launch();
      console.log("Telegram bot ishga tushdi.");
    } else {
      console.log("BOT_TOKEN topilmadi. Bot ishga tushmadi.");
    }

  } catch (error) {
    console.error("Server start error:", error);
    process.exit(1);
  }
}

// ==================================================
// GRACEFUL SHUTDOWN
// ==================================================

async function shutdown(signal) {
  if (shuttingDown) return;

  shuttingDown = true;

  console.log(signal, "Server yopilmoqda...");

  if (bot) {
    bot.stop(signal);
  }

  for (const room of rooms.values()) {
    if (room.countdown) clearInterval(room.countdown);
    if (room.gameTimer) clearTimeout(room.gameTimer);

    for (const player of room.players.values()) {
      if (player.disconnectTimer) {
        clearTimeout(player.disconnectTimer);
      }
    }
  }

  io.close();

  server.close(async () => {
    try {
      await DB.closeDatabase();
    } catch (error) {
      console.error("Database shutdown:", error);
    }

    process.exit(0);
  });

  setTimeout(() => process.exit(1), 10000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

startServer();
