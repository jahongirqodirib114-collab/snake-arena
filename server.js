
"use strict";

const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { Server } = require("socket.io");
const { Telegraf, Markup } = require("telegraf");

const {
  pool,
  initDatabase,
  getPlayer,
  getProfile,
  addCoins,
  addDiamonds,
  addXP,
  recordGame,
  getTopPlayers
} = require("./database");

// =====================================================
// ASOSIY SOZLAMALAR
// =====================================================

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: "*" },
  pingInterval: 25000,
  pingTimeout: 20000
});

const PORT = Number(process.env.PORT || 3000);
const WORLD_SIZE = 10000;
const HALF_WORLD = WORLD_SIZE / 2;

const MAX_PLAYERS = 50;
const MIN_PLAYERS = 5;
const COUNTDOWN_SECONDS = 30;
const GAME_DURATION = 20 * 60 * 1000;

const FOOD_TARGET = 500;
const DISCONNECT_TIME = 60 * 1000;

// Juice davomiyligi Railway environment orqali belgilanadi.
// Hali belgilanmagan bo'lsa, boost vaqti o'zboshimchalik bilan tanlanmaydi.
const JUICE_DURATION = Math.max(
  0,
  Number(process.env.JUICE_DURATION_MS || 0)
);

const ELIXIR_DURATION = 20 * 1000;

const OWNER_USERNAME = "dasturchi_qj";

const DIAMOND_REWARDS = {
  1: 20,
  2: 10,
  3: 5
};

const GAME_URL =
  process.env.GAME_URL ||
  "https://snake-arena-production-825f068d.up.railway.app/";

const bot = process.env.BOT_TOKEN
  ? new Telegraf(process.env.BOT_TOKEN)
  : null;

const rooms = new Map();

let nextRoomId = 1;
let serverStarted = false;

// =====================================================
// HTTP
// =====================================================

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname)));

app.get("/health", (_req, res) => {
  res.json({
    status: "online",
    game: "Snake Arena",
    mode: "3D Multiplayer",
    rooms: rooms.size,
    database: "connected"
  });
});

app.get("/api/leaderboard", async (_req, res) => {
  try {
    const players = await getTopPlayers(100);
    res.json({ success: true, players });
  } catch (error) {
    console.error("Leaderboard error:", error);
    res.status(500).json({
      success: false,
      message: "Reytingni olishda xatolik."
    });
  }
});

// =====================================================
// TELEGRAM BOT
// =====================================================

if (bot) {
  bot.start(async (ctx) => {
    const firstName = ctx.from?.first_name || "O'yinchi";

    await ctx.reply(
      `🐍 Snake Arena'ga xush kelibsiz, ${firstName}!\n\n` +
      "🌍 Katta 3D maydonda boshqa o'yinchilar bilan bellashing.\n" +
      "🍎 Oziq-ovqat yig'ing va iloningizni kattalashtiring.\n" +
      "🏆 20 daqiqalik jangda eng katta ilon bo'ling!\n\n" +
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

// =====================================================
// TELEGRAM WEB APP AUTH
// =====================================================

function verifyTelegram(initData) {
  if (!initData || !process.env.BOT_TOKEN) return null;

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
      Date.now() / 1000 - authDate > 86400
    ) {
      return null;
    }

    const user = JSON.parse(params.get("user") || "null");

    if (!user || !user.id) return null;

    return user;
  } catch {
    return null;
  }
}

// =====================================================
// YORDAMCHI FUNKSIYALAR
// =====================================================

function isOwner(username) {
  return String(username || "")
    .replace(/^@/, "")
    .toLowerCase() === OWNER_USERNAME;
}

function randomPosition() {
  const margin = 250;

  return {
    x:
      Math.random() * (WORLD_SIZE - margin * 2) -
      HALF_WORLD + margin,
    z:
      Math.random() * (WORLD_SIZE - margin * 2) -
      HALF_WORLD + margin
  };
}

function randomId() {
  return crypto.randomUUID();
}

function makeFood(type = null, position = null) {
  let foodType = type;

  if (!foodType) {
    const chance = Math.random();

    if (chance > 0.995) foodType = "elixir";
    else if (chance > 0.97) foodType = "juice";
    else if (chance > 0.82) foodType = "big";
    else foodType = "normal";
  }

  const pos = position || randomPosition();

  return {
    id: randomId(),
    x: pos.x,
    z: pos.z,
    type: foodType,
    value:
      foodType === "big" ? 4 :
      foodType === "drop" ? 1 :
      foodType === "normal" ? 1 : 0
  };
}

function playerView(player) {
  return {
    id: player.id,
    name: player.name,
    x: player.x,
    z: player.z,
    angle: player.angle,
    score: player.score,
    length: player.length,
    alive: player.alive,
    owner: player.owner,
    selectedSkin: player.selectedSkin
  };
}

function getRoom(socket) {
  return rooms.get(socket.data.roomId);
}

function getPlayer(socket) {
  const room = getRoom(socket);
  return room?.players.get(socket.id) || null;
}

function activePlayers(room) {
  return [...room.players.values()].filter(
    player => player.alive
  );
}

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

// =====================================================
// XONA YARATISH
// =====================================================

function createRoom(options = {}) {
  const id = String(nextRoomId++);

  const room = {
    id,
    name: String(options.name || `Arena ${id}`).slice(0, 24),
    private: Boolean(options.private),
    password: String(options.password || ""),

    players: new Map(),
    foods: Array.from(
      { length: FOOD_TARGET },
      () => makeFood()
    ),

    status: "waiting",
    countdownStartedAt: null,
    countdownTimer: null,
    gameTimer: null,
    gameStartedAt: null,
    gameEndsAt: null,

    finishing: false
  };

  rooms.set(id, room);
  return room;
}

// =====================================================
// O'YIN BOSHLANISHI
// =====================================================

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
    finishGame(room).catch(console.error);
  }, GAME_DURATION);

  broadcastRooms();
}

// =====================================================
// KOIN MUKOFOTI
// =====================================================

// 4-o'rindan keyin Koin o'yinchining natijasi va o'rniga
// qarab avtomatik hisoblanadi. 1-3-o'rin Olmoslari alohida.

function calculateCoinReward(place, score, length) {
  if (place <= 3) return 0;

  const performance = Math.max(
    0,
    Math.floor(score) + Math.floor(length)
  );

  return Math.max(
    1,
    Math.floor(performance / place)
  );
}

// =====================================================
// O'YIN NATIJASINI BAZAGA YOZISH
// =====================================================

async function savePlayerResult(player, place) {
  if (player.owner || !player.telegramId) return;

  if (player.resultSaved) return;
  player.resultSaved = true;

  const diamonds = DIAMOND_REWARDS[place] || 0;
  const coins = calculateCoinReward(
    place,
    player.score,
    player.length
  );

  if (diamonds > 0) {
    await addDiamonds(
      player.telegramId,
      diamonds,
      `game_place_${place}`
    );
  }

  if (coins > 0) {
    await addCoins(
      player.telegramId,
      coins,
      `game_place_${place}`
    );
  }

  await recordGame(
    player.telegramId,
    place === 1,
    player.score,
    player.length
  );

  await addXP(
    player.telegramId,
    Math.max(1, Math.floor(player.score))
  );

  return { diamonds, coins };
}

// =====================================================
// O'YIN YAKUNI
// =====================================================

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

  const ranking = activePlayers(room).sort(
    (a, b) =>
      b.length - a.length ||
      b.score - a.score
  );

  const results = [];

  for (let index = 0; index < ranking.length; index++) {
    const player = ranking[index];
    const place = index + 1;

    let reward = { diamonds: 0, coins: 0 };

    try {
      if (!player.owner) {
        reward = await savePlayerResult(player, place) || reward;
      }
    } catch (error) {
      console.error("Mukofot berish xatosi:", error);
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
      const socket = io.sockets.sockets.get(player.id);

      if (socket) {
        socket.leave(room.id);
        socket.data.roomId = null;
      }
    }

    rooms.delete(room.id);
    broadcastRooms();
  }, 30000);
}

// =====================================================
// O'YINCHI QO'SHISH
// =====================================================

function joinRoom(socket, room) {
  if (!room || room.status === "finished") {
    socket.emit("room:error", {
      message: "Xona topilmadi yoki o'yin tugagan."
    });
    return;
  }

  if (room.players.size >= MAX_PLAYERS) {
    socket.emit("room:error", {
      message: "Xona to'lgan. Maksimal 50 o'yinchi."
    });
    return;
  }

  if (socket.data.roomId) {
    leaveRoom(socket);
  }

  const pos = randomPosition();

  const player = {
    id: socket.id,
    telegramId: socket.data.telegramId,
    username: socket.data.username,
    name: socket.data.name,
    owner: socket.data.owner,

    x: pos.x,
    z: pos.z,
    angle: Math.random() * Math.PI * 2,

    score: 0,
    length: 5,
    alive: true,

    boostUntil: 0,
    elixirUntil: 0,

    trail: [],
    lastUpdate: Date.now(),

    disconnectedAt: null,
    resultSaved: false,

    selectedSkin: "default"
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

// =====================================================
// OZIQ-OVQAT TASHLASH
// =====================================================

function dropPlayerFood(room, player) {
  const amount = Math.min(
    60,
    Math.max(5, Math.floor(player.length / 2))
  );

  for (let i = 0; i < amount; i++) {
    const angle = Math.random() * Math.PI * 2;
    const distance = Math.random() * 12;

    const food = makeFood("drop", {
      x: player.x + Math.cos(angle) * distance,
      z: player.z + Math.sin(angle) * distance
    });

    room.foods.push(food);

    io.to(room.id).emit("food:spawned", food);
  }
}

// =====================================================
// ILON O'LIMI
// =====================================================

async function killPlayer(room, player, reason = "death") {
  if (!player || !player.alive) return;

  player.alive = false;

  dropPlayerFood(room, player);

  // O'yin davomida o'lgan o'yinchining natijasi yoziladi.
  if (!player.owner && player.telegramId && !player.resultSaved) {
    player.resultSaved = true;

    try {
      await recordGame(
        player.telegramId,
        false,
        player.score,
        player.length
      );

      await addXP(
        player.telegramId,
        Math.max(1, Math.floor(player.score))
      );
    } catch (error) {
      console.error("O'lim natijasini yozish xatosi:", error);
    }
  }

  io.to(room.id).emit("player:died", {
    id: player.id,
    reason
  });

  const socket = io.sockets.sockets.get(player.id);

  if (socket) {
    socket.emit("player:eliminated", {
      message: "Siz yengildingiz!"
    });
  }

  io.to(room.id).emit("room:count", {
    count: activePlayers(room).length,
    limit: MAX_PLAYERS
  });
}

// =====================================================
// XONADAN CHIQISH
// =====================================================

function leaveRoom(socket) {
  const roomId = socket.data.roomId;
  if (!roomId) return;

  const room = rooms.get(roomId);

  if (room) {
    const player = room.players.get(socket.id);

    if (player && player.alive) {
      player.disconnectedAt = Date.now();

      // Ilon 60 soniya xaritada qoladi.
      // Qayta kirgan o'yinchi eski ilonini davom ettirmaydi.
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

// =====================================================
// TELEGRAM AUTH SOCKET MIDDLEWARE
// =====================================================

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

    await getPlayer(
      user.id,
      username || user.first_name || ""
    );

    socket.data.telegramId = user.id;
    socket.data.username = username;
    socket.data.owner = isOwner(username);

    socket.data.name =
      [user.first_name, user.last_name]
        .filter(Boolean)
        .join(" ") ||
      username ||
      "O'yinchi";

    next();
  } catch (error) {
    console.error("Telegram auth xatosi:", error);
    next(new Error("Server yoki ma'lumotlar bazasi xatosi."));
  }
});

// =====================================================
// SOCKET CONNECTION
// =====================================================

io.on("connection", (socket) => {
  console.log("O'yinchi ulandi:", socket.data.name);

  // XONALAR RO'YXATI
  socket.on("rooms:list", () => {
    socket.emit(
      "rooms:list",
      [...rooms.values()]
        .filter(room => !room.private && room.status !== "finished")
        .map(room => ({
          id: room.id,
          name: room.name,
          count: activePlayers(room).length,
          limit: MAX_PLAYERS,
          status: room.status
        }))
    );
  });

  // TEZKOR KIRISH
  socket.on("room:quick", () => {
    let room = [...rooms.values()].find(
      item =>
        !item.private &&
        item.status !== "finished" &&
        item.players.size < MAX_PLAYERS
    );

    if (!room) room = createRoom();

    joinRoom(socket, room);
  });

  // XONA YARATISH
  socket.on("room:create", (data = {}) => {
    const isPrivate = Boolean(data.isPrivate);
    const password = String(data.password || "");

    if (isPrivate && password.length < 4) {
      socket.emit("room:error", {
        message: "Parol kamida 4 ta belgidan iborat bo'lsin."
      });
      return;
    }

    const room = createRoom({
      name: data.roomName || "Yangi xona",
      private: isPrivate,
      password
    });

    joinRoom(socket, room);
  });

  // XONAGA KIRISH
  socket.on("room:join", (data = {}) => {
    const room = rooms.get(String(data.roomId || ""));

    if (!room) {
      socket.emit("room:error", {
        message: "Xona topilmadi."
      });
      return;
    }

    if (
      room.private &&
      String(data.password || "") !== room.password
    ) {
      socket.emit("room:error", {
        message: "Parol noto'g'ri."
      });
      return;
    }

    joinRoom(socket, room);
  });

  // ILON HARAKATI
  socket.on("player:move", (data = {}) => {
    const room = getRoom(socket);
    const player = getPlayer(socket);

    if (
      !room ||
      !player ||
      !player.alive ||
      room.status !== "playing"
    ) return;

    const x = Number(data.x);
    const z = Number(data.z);
    const angle = Number(data.angle);

    if (![x, z, angle].every(Number.isFinite)) return;

    const now = Date.now();

    const dt = Math.min(
      0.15,
      Math.max(0.016, (now - player.lastUpdate) / 1000)
    );

    const boosted = now < player.boostUntil;

    const baseSpeed = 12;
    const speed = boosted ? baseSpeed * 1.5 : baseSpeed;
    const maxStep = speed * dt + 2;

    const dx = x - player.x;
    const dz = z - pla
