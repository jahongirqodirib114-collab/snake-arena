
"use strict";

// ============================================================
// SNAKE ARENA — GAME SERVER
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
// HTTP ROUTES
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

    res.json({ success: true, players });
  } catch (error) {
    console.error("Leaderboard:", error);

    res.status(500).json({
      success: false,
      message: "Reytingni olishda xatolik."
    });
  }
});

// ============================================================
// HELPERS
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
    console.error("Telegram auth:", error);
    return null;
  }
}

// ============================================================
// FOOD SYSTEM
// ============================================================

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

// ============================================================
// ROOM CREATION
// ============================================================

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

// ============================================================
// ROOM LIST
// ============================================================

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

// ============================================================
// COUNTDOWN
// ============================================================

function stopCountdown(room) {
  if (room.countdown) {
    clearInterval(room.countdown);
    room.countdown = null;
  }

  room.countdownEnd = null;
}

function startCountdown(room) {
  if (room.status !== "waiting") return;
  if (room.countdown) return;
  if (activePlayers(room).length < MIN_PLAYERS) return;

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
      stopCountdown(room);

      io.to(room.id).emit("game:countdown_cancelled", {
        message: "O'yinchilar soni 5 tadan kamaydi."
      });

      return;
    }

    io.to(room.id).emit("game:countdown", {
      seconds: remaining
    });

    if (remaining <= 0) {
      stopCountdown(room);
      startGame(room);
    }
  }, 1000);
}

// ============================================================
// ROOM PLAYER COUNT
// ============================================================

function broadcastRoomCount(room) {
  io.to(room.id).emit("room:count", {
    count: activePlayers(room).length,
    limit: MAX_PLAYERS
  });

  broadcastRoomList();
}

// ============================================================
// PLAYER CREATION
// ============================================================

function createRoomPlayer(socket, room, profile) {
  const position = randomPosition();

  const username = text(profile.username || "", 64);
  const firstName = text(profile.first_name || "", 100);

  const player = {
    id: socket.id,
    telegramId: String(profile.id),

    username,
    name: firstName || username || "O'yinchi",
    nickname: text(profile.nickname || firstName || username || "O'yinchi", 24),

    owner: ownerCheck(username),

    x: position.x,
    z: position.z,
    angle: Math.random() * Math.PI * 2,

    score: 0,
    length: 5,

    alive: true,
    disconnectedAt: null,
    disconnectTimer: null,

    selectedSkin: "default",
    selectedFrame: "default",

    boostUntil: 0,
    elixirUntil: 0,

    trail: []
  };

  return player;
}

// ============================================================
// ROOM JOIN
// ============================================================

async function joinRoom(socket, room) {
  if (!room || room.status === "finished") {
    emitError(socket, "Xona topilmadi.");
    return;
  }

  const previousRoom = getRoom(socket);

  if (previousRoom) {
    leaveRoom(socket);
  }

  if (room.players.size >= MAX_PLAYERS) {
    emitError(socket, "Xona to'la.");
    return;
  }

  try {
    const profile = await DB.getProfile(socket.data.telegramId);

    if (!profile) {
      emitError(socket, "Profil topilmadi.");
      return;
    }

    const player = createRoomPlayer(
      socket,
      room,
      {
        id: socket.data.telegramId,
        username: socket.data.username,
        first_name: socket.data.name,
        nickname: profile.nickname
      }
    );

    player.selectedSkin = profile.selected_skin || "default";
    player.selectedFrame = profile.selected_frame || "default";

    room.players.set(socket.id, player);

    socket.join(room.id);
    socket.data.roomId = room.id;

    socket.emit("room:joined", {
      roomId: room.id,
      roomName: room.name,
      self: playerView(player),
      players: activePlayers(room)
        .filter(other => other.id !== player.id)
        .map(playerView),
      foods: [...room.foods.values()]
    });

    socket.to(room.id).emit("player:joined", playerView(player));

    broadcastRoomCount(room);

    if (room.status === "waiting") {
      startCountdown(room);
    }

    if (room.status === "playing") {
      socket.emit("game:started", {
        endsAt: room.endsAt
      });
    }
  } catch (error) {
    console.error("Xonaga qo'shilish:", error);
    emitError(socket, "Xonaga kirishda xatolik.");
  }
}

// ============================================================
// LEAVE ROOM
// ============================================================

function leaveRoom(socket) {
  const room = getRoom(socket);

  if (!room) return;

  const player = room.players.get(socket.id);

  if (!player) {
    socket.data.roomId = null;
    return;
  }

  socket.leave(room.id);
  socket.data.roomId = null;

  if (room.status === "waiting") {
    room.players.delete(socket.id);

    io.to(room.id).emit("player:left", {
      id: socket.id
    });

    if (activePlayers(room).length < MIN_PLAYERS) {
      stopCountdown(room);
    }

    broadcastRoomCount(room);
    return;
  }

  if (room.status === "playing" && player.alive) {
    player.disconnectedAt = Date.now();

    player.disconnectTimer = setTimeout(() => {
      const current = room.players.get(player.id);

      if (!current || !current.alive) return;

      eliminatePlayer(room, current, "disconnect");
    }, DISCONNECT_TIME);
  }
}

// ============================================================
// GAME START
// ============================================================

function startGame(room) {
  if (room.status !== "waiting") return;

  const players = activePlayers(room);

  if (players.length < MIN_PLAYERS) return;

  room.status = "playing";
  room.endsAt = Date.now() + GAME_DURATION;

  createInitialFood(room);

  io.to(room.id).emit("game:started", {
    duration: GAME_DURATION,
    endsAt: room.endsAt
  });

  room.gameTimer = setTimeout(() => {
    finishGame(room);
  }, GAME_DURATION);

  broadcastRoomList();
  }
    
// ============================================================
// FOOD COLLECTION
// ============================================================

async function collectFood(socket, data = {}) {
  const room = getRoom(socket);
  const player = getRoomPlayer(socket);

  if (!room || room.status !== "playing" || !player || !player.alive) {
    return;
  }

  const foodId = text(data.id, 100);
  const food = room.foods.get(foodId);

  if (!food) return;

  // Ovqatni faqat ilon boshiga yaqin bo'lganda olish mumkin.
  if (distanceSquared(player, food) > 100) return;

  removeFood(room, foodId);

  if (food.type === "juice") {
    if (JUICE_DURATION > 0) {
      player.boostUntil = Date.now() + JUICE_DURATION;
    }

    socket.emit("player:boost", {
      duration: JUICE_DURATION
    });

    scheduleFoodRespawn(room, "juice", 1);
  } else if (food.type === "elixir") {
    player.elixirUntil = Date.now() + ELIXIR_DURATION;
    scheduleFoodRespawn(room, "elixir", 1);
  } else if (food.type === "coin") {
    if (!player.owner) {
      try {
        await DB.addCoins(
          player.telegramId,
          1,
          "arena_coin"
        );
      } catch (error) {
        console.error("Koin mukofoti:", error);
      }
    }

    scheduleFoodRespawn(room, "coin", 1);
  } else {
    const multiplier = player.elixirUntil > Date.now() ? 2 : 1;
    const points = Math.max(1, Number(food.value) || 1);

    player.score += points * multiplier;
    player.length += points;

    socket.emit("food:collected", {
      score: player.score,
      length: player.length
    });

    scheduleFoodRespawn(room, "normal", 1);
  }

  broadcastLeaderboard(room);
}

// ============================================================
// LEADERBOARD
// ============================================================

function broadcastLeaderboard(room) {
  const ranking = activePlayers(room)
    .sort((a, b) => b.length - a.length || b.score - a.score)
    .slice(0, 10)
    .map(player => ({
      id: player.id,
      name: player.nickname || player.name,
      score: player.score,
      length: player.length
    }));

  io.to(room.id).emit("leaderboard", ranking);
}

// ============================================================
// PLAYER MOVEMENT
// ============================================================

function handlePlayerMove(socket, data = {}) {
  const room = getRoom(socket);
  const player = getRoomPlayer(socket);

  if (!room || room.status !== "playing" || !player || !player.alive) {
    return;
  }

  const x = Number(data.x);
  const z = Number(data.z);
  const angle = Number(data.angle);

  if (
    !Number.isFinite(x) ||
    !Number.isFinite(z) ||
    !Number.isFinite(angle)
  ) {
    return;
  }

  if (!insideWorld(x, z)) {
    eliminatePlayer(room, player, "boundary");
    return;
  }

  // Harakat tezligini server nazorat qiladi.
  const now = Date.now();
  const elapsed = Math.max(0.01, (now - (player.lastMoveAt || now)) / 1000);
  const distance = Math.sqrt(
    distanceSquared(player, { x, z })
  );

  const boosted = player.boostUntil > now;
  const maxSpeed = BASE_SPEED * (boosted ? BOOST_MULTIPLIER : 1);
  const allowedDistance = maxSpeed * elapsed + 3;

  if (distance > allowedDistance) {
    return;
  }

  player.x = x;
  player.z = z;
  player.angle = angle;
  player.lastMoveAt = now;

  socket.to(room.id).emit("player:moved", playerView(player));

  checkPlayerCollisions(room, player);
}

// ============================================================
// PLAYER COLLISIONS
// ============================================================

function checkPlayerCollisions(room, player) {
  if (!player.alive) return;

  for (const other of activePlayers(room)) {
    if (other.id === player.id) continue;

    const collisionDistance = 2.2;

    if (
      distanceSquared(player, other) <
      collisionDistance * collisionDistance
    ) {
      eliminatePlayer(room, player, "snake_collision");
      return;
    }
  }
}

// ============================================================
// DROP FOOD WHEN PLAYER DIES
// ============================================================

function dropPlayerFood(room, player) {
  const amount = Math.min(30, Math.max(3, Math.floor(player.length / 2)));

  for (let i = 0; i < amount; i++) {
    const offsetX = (Math.random() - 0.5) * 30;
    const offsetZ = (Math.random() - 0.5) * 30;

    const food = {
      id: randomId(),
      x: Math.max(-HALF_WORLD + 10, Math.min(HALF_WORLD - 10, player.x + offsetX)),
      z: Math.max(-HALF_WORLD + 10, Math.min(HALF_WORLD - 10, player.z + offsetZ)),
      type: "drop",
      value: 1
    };

    room.foods.set(food.id, food);
    io.to(room.id).emit("food:spawned", food);
  }
}

// ============================================================
// PLAYER ELIMINATION
// ============================================================

function eliminatePlayer(room, player, reason = "eliminated") {
  if (!player || !player.alive) return;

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

  const socket = io.sockets.sockets.get(player.id);

  if (socket) {
    socket.emit("player:eliminated", {
      reason,
      score: player.score,
      length: player.length
    });
  }

  saveEliminatedPlayer(player, room.id).catch(error => {
    console.error("Eliminated player result:", error);
  });

  const alive = activePlayers(room);

  if (alive.length <= 1 && room.status === "playing") {
    finishGame(room).catch(error => {
      console.error("Game finish:", error);
    });
  }

  broadcastRoomCount(room);
  broadcastLeaderboard(room);
}

// ============================================================
// PLAYER MANUAL DEATH
// ============================================================

function handlePlayerDeath(socket) {
  const room = getRoom(socket);
  const player = getRoomPlayer(socket);

  if (!room || !player || !player.alive) return;

  eliminatePlayer(room, player, "manual");
}
  
// ============================================================
// SAVE GAME RESULTS
// ============================================================

async function savePlayerResult(player, place, roomId) {
  if (player.owner || !player.telegramId || player.resultSaved) {
    return { diamonds: 0, coins: 0 };
  }

  player.resultSaved = true;

  const diamonds = DIAMOND_REWARDS[place] || 0;

  try {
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
        roomId,
        diamondsEarned: diamonds,
        coinsEarned: 0
      }
    );

    await DB.addXP(
      player.telegramId,
      Math.max(1, Math.floor(player.score))
    );

    return { diamonds, coins: 0 };
  } catch (error) {
    player.resultSaved = false;
    throw error;
  }
}

async function saveEliminatedPlayer(player, roomId, place = 0) {
  if (player.owner || !player.telegramId || player.resultSaved) {
    return;
  }

  player.resultSaved = true;

  try {
    await DB.recordGame(
      player.telegramId,
      false,
      player.score,
      player.length,
      {
        placement: place,
        roomId,
        coinsEarned: 0,
        diamondsEarned: 0
      }
    );

    await DB.addXP(
      player.telegramId,
      Math.max(1, Math.floor(player.score))
    );
  } catch (error) {
    player.resultSaved = false;
    throw error;
  }
}

// ============================================================
// FINISH GAME
// ============================================================

async function finishGame(room) {
  if (!room || room.status !== "playing" || room.finishing) {
    return;
  }

  room.finishing = true;
  room.status = "finished";

  if (room.gameTimer) {
    clearTimeout(room.gameTimer);
    room.gameTimer = null;
  }

  const ranking = [...room.players.values()]
    .filter(player => !player.owner)
    .sort((a, b) =>
      b.length - a.length ||
      b.score - a.score
    );

  const results = [];

  for (let i = 0; i < ranking.length; i++) {
    const player = ranking[i];
    const place = i + 1;

    try {
      const reward = await savePlayerResult(
        player,
        place,
        room.id
      );

      results.push({
        place,
        name: player.nickname || player.name,
        score: player.score,
        length: player.length,
        diamonds: reward.diamonds,
        coins: reward.coins
      });
    } catch (error) {
      console.error("Natijani saqlash:", error);

      results.push({
        place,
        name: player.nickname || player.name,
        score: player.score,
        length: player.length,
        diamonds: 0,
        coins: 0,
        saveError: true
      });
    }
  }

  // O'yin tugashidan oldin halok bo'lganlar ham hisobga olinadi.
  const eliminated = [...room.players.values()]
    .filter(player => !player.owner && !player.resultSaved)
    .sort((a, b) =>
      b.length - a.length ||
      b.score - a.score
    );

  for (const player of eliminated) {
    try {
      const place = ranking.length + 1;

      await saveEliminatedPlayer(
        player,
        room.id,
        place
      );

      results.push({
        place,
        name: player.nickname || player.name,
        score: player.score,
        length: player.length,
        diamonds: 0,
        coins: 0
      });
    } catch (error) {
      console.error("Eliminated result:", error);
    }
  }

  io.to(room.id).emit("game:finished", {
    results,
    winner: results[0] || null
  });

  for (const player of room.players.values()) {
    if (player.disconnectTimer) {
      clearTimeout(player.disconnectTimer);
    }
  }

  room.players.clear();
  room.foods.clear();

  broadcastRoomList();

  setTimeout(() => {
    rooms.delete(room.id);
    broadcastRoomList();
  }, 30000);
}

// ============================================================
// ROOM EVENTS
// ============================================================

function registerRoomEvents(socket) {
  socket.on("rooms:list", () => {
    socket.emit("rooms:list", getRoomList());
  });

  socket.on("room:quick", () => {
    let room = [...rooms.values()].find(item =>
      !item.private &&
      item.status !== "finished" &&
      item.players.size < MAX_PLAYERS
    );

    if (!room) {
      room = createRoom();
    }

    joinRoom(socket, room);
  });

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

  socket.on("room:leave", () => {
    leaveRoom(socket);
  });

  socket.on("player:move", (data = {}) => {
    handlePlayerMove(socket, data);
  });

  socket.on("food:collect", (data = {}) => {
    collectFood(socket, data).catch(error => {
      console.error("Food collection:", error);
    });
  });

  socket.on("player:die", () => {
    handlePlayerDeath(socket);
  });

  socket.on("player:boost", () => {
    const player = getRoomPlayer(socket);

    if (!player || !player.alive) return;
    if (JUICE_DURATION <= 0) return;
    if (player.boostUntil <= Date.now()) return;

    socket.emit("player:boost", {
      duration: player.boostUntil - Date.now()
    });
  });
}

// ============================================================
// PROFILE AND MINI APP EVENTS
// ============================================================

function registerProfileEvents(socket) {
  socket.on("profile:get", async () => {
    try {
      const profile = await DB.getProfile(socket.data.telegramId);
      socket.emit("profile:data", profile);
    } catch (error) {
      console.error("Profile:", error);
      emitError(socket, "Profilni olishda xatolik.");
    }
  });

  socket.on("profile:public", async (data = {}) => {
    try {
      const profile = await DB.getPublicProfile(data.playerId);

      socket.emit("profile:public:data", profile);
    } catch (error) {
      console.error("Public profile:", error);
      emitError(socket, "Profil topilmadi.");
    }
  });

  socket.on("profile:nickname", async (data = {}) => {
    try {
      const result = await DB.updateNickname(
        socket.data.telegramId,
        data.nickname
      );

      socket.emit("profile:nickname:success", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("shop:list", async (data = {}) => {
    try {
      const items = await DB.getShopItems(data.type || null);

      socket.emit("shop:list", items);
    } catch (error) {
      console.error("Shop:", error);
      emitError(socket, "Do'konni yuklashda xatolik.");
    }
  });

  socket.on("shop:purchase", async (data = {}) => {
    try {
      const result = await DB.purchaseShopItem(
        socket.data.telegramId,
        data.itemId
      );

      socket.emit("shop:purchase:success", result);

      const profile = await DB.getProfile(
        socket.data.telegramId
      );

      socket.emit("profile:data", profile);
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

      socket.emit("frame:selected", result);

      socket.emit(
        "profile:data",
        await DB.getProfile(socket.data.telegramId)
      );
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("leaderboard:get", async () => {
    try {
      socket.emit(
        "leaderboard:global",
        await DB.getTopPlayers(100)
      );
    } catch (error) {
      emitError(socket, "Reytingni olishda xatolik.");
    }
  });
}

// ============================================================
// SOCIAL EVENTS
// ============================================================

function registerSocialEvents(socket) {
  socket.on("chat:global:get", async () => {
    try {
      socket.emit(
        "chat:global:data",
        await DB.getGlobalMessages(50)
      );
    } catch (error) {
      emitError(socket, "Chatni yuklashda xatolik.");
    }
  });

  socket.on("chat:global:send", async data => {
    try {
      const message = await DB.sendGlobalMessage(
        socket.data.telegramId,
        data.message
      );

      io.emit("chat:global:new", message);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("chat:room:get", async () => {
    try {
      const room = getRoom(socket);
      if (!room) return;

      socket.emit(
        "chat:room:data",
        await DB.getRoomMessages(room.id, 50)
      );
    } catch (error) {
      emitError(socket, "Xona chatini yuklashda xatolik.");
    }
  });

  socket.on("chat:room:send", async data => {
    try {
      const room = getRoom(socket);
      if (!room) return;

      const message = await DB.sendRoomMessage(
        room.id,
        socket.data.telegramId,
        data.message
      );

      io.to(room.id).emit("chat:room:new", message);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("friends:get", async () => {
    try {
      socket.emit(
        "friends:data",
        await DB.getFriends(socket.data.telegramId)
      );
    } catch (error) {
      emitError(socket, "Do'stlarni olishda xatolik.");
    }
  });

  socket.on("friends:requests", async () => {
    try {
      socket.emit(
        "friends:requests:data",
        await DB.getFriendRequests(socket.data.telegramId)
      );
    } catch (error) {
      emitError(socket, "So'rovlarni olishda xatolik.");
    }
  });

  socket.on("friends:request", async data => {
    try {
      const result = await DB.sendFriendRequest(
        socket.data.telegramId,
        data.playerId
      );

      socket.emit("friends:request:success", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("friends:respond", async data => {
    try {
      const result = await DB.respondFriendRequest(
        socket.data.telegramId,
        data.requestId,
        Boolean(data.accept)
      );

      socket.emit("friends:respond:success", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("friends:remove", async data => {
    try {
      const result = await DB.removeFriend(
        socket.data.telegramId,
        data.playerId
      );

      socket.emit("friends:remove:success", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("chat:private:get", async data => {
    try {
      socket.emit(
        "chat:private:data",
        await DB.getPrivateMessages(
          socket.data.telegramId,
          data.playerId,
          50
        )
      );
    } catch (error) {
      emitError(socket, "Xabarlarni olishda xatolik.");
    }
  });

  socket.on("chat:private:send", async data => {
    try {
      const message = await DB.sendPrivateMessage(
        socket.data.telegramId,
        data.playerId,
        data.message
      );

      socket.emit("chat:private:sent", message);
    } catch (error) {
      emitError(socket, error.message);
    }
  });
}

// ============================================================
// SETTINGS AND NOTIFICATIONS
// ============================================================

function registerSettingsEvents(socket) {
  socket.on("settings:get", async () => {
    try {
      socket.emit(
        "settings:data",
        await DB.getSettings(socket.data.telegramId)
      );
    } catch (error) {
      emitError(socket, "Sozlamalarni olishda xatolik.");
    }
  });

  socket.on("settings:update", async data => {
    try {
      const settings = await DB.updateSettings(
        socket.data.telegramId,
        data
      );

      socket.emit("settings:data", settings);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("notifications:get", async () => {
    try {
      socket.emit(
        "notifications:data",
        await DB.getNotifications(socket.data.telegramId)
      );
    } catch (error) {
      emitError(socket, "Bildirishnomalarni olishda xatolik.");
    }
  });

  socket.on("notifications:read", async data => {
    try {
      const result = await DB.markNotificationRead(
        socket.data.telegramId,
        data.id
      );

      socket.emit("notifications:read:success", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("notifications:read_all", async () => {
    try {
      const result = await DB.markAllNotificationsRead(
        socket.data.telegramId
      );

      socket.emit("notifications:read_all:success", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("room:invite", async data => {
    try {
      const result = await DB.createRoomInvite(
        socket.data.telegramId,
        data.playerId,
        data.roomId
      );

      socket.emit("room:invite:success", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });

  socket.on("room:invite:respond", async data => {
    try {
      const result = await DB.respondRoomInvite(
        socket.data.telegramId,
        data.inviteId,
        Boolean(data.accept)
      );

      socket.emit("room:invite:respond:success", result);
    } catch (error) {
      emitError(socket, error.message);
    }
  });
}

// ============================================================
// SOCKET CONNECTION
// ============================================================

io.use((socket, next) => {
  try {
    const initData = socket.handshake.auth?.initData;
    const user = verifyTelegram(initData);

    if (!user) {
      return next(new Error("Telegram tasdiqlash muvaffaqiyatsiz."));
    }

    socket.data.telegramId = String(user.id);
    socket.data.username = user.username || "";
    socket.data.name = user.first_name || "O'yinchi";

    next();
  } catch (error) {
    next(new Error("Ulanishda xatolik."));
  }
});

io.on("connection", async socket => {
  console.log("O'yinchi ulandi:", socket.data.telegramId);

  try {
    await DB.getPlayer(
      socket.data.telegramId,
      socket.data.username,
      { first_name: socket.data.name }
    );

    socket.emit(
      "profile:data",
      await DB.getProfile(socket.data.telegramId)
    );

    socket.emit(
      "settings:data",
      await DB.getSettings(socket.data.telegramId)
    );

    registerRoomEvents(socket);
    registerProfileEvents(socket);
    registerSocialEvents(socket);
    registerSettingsEvents(socket);

  } catch (error) {
    console.error("Socket connection:", error);
    socket.disconnect(true);
  }

  socket.on("disconnect", () => {
    console.log("O'yinchi uzildi:", socket.data.telegramId);
    leaveRoom(socket);
  });
});

// ============================================================
// TELEGRAM BOT
// ============================================================

if (bot) {
  bot.start(async ctx => {
    try {
      const user = ctx.from;

      await DB.getPlayer(
        String(user.id),
        user.username || "",
        {
          first_name: user.first_name || "",
          last_name: user.last_name || ""
        }
      );

      const keyboard = Markup.inlineKeyboard([
        [
          Markup.button.webApp(
            "🎮 O'YINNI BOSHLASH",
            GAME_URL
          )
        ]
      ]);

      await ctx.reply(
        `🐍 SALOM, ${text(user.first_name, 50)}!\n\n` +
        "Snake Arena olamiga xush kelibsiz!\n" +
        "O'zingizning iloningizni boshqaring, ovqat yig'ing " +
        "va boshqa o'yinchilar bilan bellashing.",
        keyboard
      );
    } catch (error) {
      console.error("Bot start:", error);
      ctx.reply("Xatolik yuz berdi. Keyinroq urinib ko'ring.");
    }
  });

  bot.catch(error => {
    console.error("Telegram bot:", error);
  });
}

// ============================================================
// SERVER START
// ============================================================

async function startServer() {
  try {
    await DB.initDatabase();

    server.listen(PORT, () => {
      console.log("==================================");
      console.log("SNAKE ARENA SERVER ONLINE");
      console.log("Port:", PORT);
      console.log("World:", WORLD_SIZE);
      console.log("Maximum players:", MAX_PLAYERS);
      console.log("Minimum players:", MIN_PLAYERS);
      console.log("Game duration: 20 minutes");
      console.log("PostgreSQL: connected");
      console.log("==================================");
    });

    if (bot) {
      await bot.launch();
      console.log("Telegram bot ishga tushdi.");
    }
  } catch (error) {
    console.error("Server start error:", error);
    process.exit(1);
  }
}

// ============================================================
// GRACEFUL SHUTDOWN
// ============================================================

async function shutdown(signal) {
  if (shuttingDown) return;

  shuttingDown = true;
  console.log(signal, "Server to'xtatilmoqda...");

  for (const room of rooms.values()) {
    stopCountdown(room);

    if (room.gameTimer) {
      clearTimeout(room.gameTimer);
    }

    for (const player of room.players.values()) {
      if (player.disconnectTimer) {
        clearTimeout(player.disconnectTimer);
      }
    }
  }

  if (bot) {
    try {
      await bot.stop(signal);
    } catch (error) {
      console.error("Bot shutdown:", error);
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

process.on("unhandledRejection", error => {
  console.error("Unhandled rejection:", error);
});

process.on("uncaughtException", error => {
  console.error("Uncaught exception:", error);
  shutdown("uncaughtException");
});

// ============================================================
// START
// ============================================================

startServer();
