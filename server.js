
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
  addXP,
  recordGame,
  getTopPlayers
} = require("./database");

// =====================================================
// SERVER SOZLAMALARI
// =====================================================

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
  pingInterval: 25000,
  pingTimeout: 20000
});

const PORT = process.env.PORT || 3000;

const WORLD_SIZE = 10000;
const HALF_WORLD = WORLD_SIZE / 2;

const ROOM_LIMIT = 50;
const MIN_PLAYERS = 5;
const COUNTDOWN_SECONDS = 30;
const GAME_DURATION = 20 * 60 * 1000;

const FOOD_TARGET = 500;
const JUICE_DURATION = Number(process.env.JUICE_DURATION_MS || 10000);
const ELIXIR_DURATION = 20 * 1000;

const OWNER_USERNAME = "dasturchi_qj";

const DIAMOND_REWARDS = {
  1: 20,
  2: 10,
  3: 5
};

// Koin miqdorlari hali yakuniy belgilanmagan.
// Keyinchalik kelishilgan miqdorlar shu yerga qo'shiladi.
const RANK_COIN_REWARDS = {};

const GAME_URL =
  "https://snake-arena-production-825f068d.up.railway.app/";

const bot = process.env.BOT_TOKEN
  ? new Telegraf(process.env.BOT_TOKEN)
  : null;

const rooms = new Map();
let roomNumber = 1;

// =====================================================
// HTTP
// =====================================================

app.use(express.static(path.join(__dirname)));

app.get("/health", (_req, res) => {
  res.json({
    status: "online",
    game: "Snake Arena",
    mode: "3D Multiplayer",
    rooms: rooms.size
  });
});

// =====================================================
// TELEGRAM BOT
// =====================================================

if (bot) {
  bot.start(async (ctx) => {
    const user = ctx.from;
    const firstName = user?.first_name || "O'yinchi";

    await ctx.reply(
      `🐍 Snake Arena'ga xush kelibsiz, ${firstName}!\n\n` +
      "🌍 Katta 3D maydonda boshqa o'yinchilar bilan bellashing.\n" +
      "🍎 Oziq-ovqat to'plang va iloningizni kattalashtiring.\n" +
      "🏆 20 daqiqalik jangda eng katta ilon egasi bo'ling!\n\n" +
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
// TELEGRAM AUTHENTICATION
// =====================================================

function verifyTelegram(initData) {
  if (!initData || !process.env.BOT_TOKEN) return null;

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");

  if (!hash) return null;

  params.delete("hash");

  const dataCheck = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secret = crypto
    .createHmac("sha256", "WebAppData")
    .update(process.env.BOT_TOKEN)
    .digest();

  const calculated = crypto
    .createHmac("sha256", secret)
    .update(dataCheck)
    .digest("hex");

  const receivedBuffer = Buffer.from(hash, "hex");
  const calculatedBuffer = Buffer.from(calculated, "hex");

  if (
    receivedBuffer.length !== calculatedBuffer.length ||
    !crypto.timingSafeEqual(receivedBuffer, calculatedBuffer)
  ) {
    return null;
  }

  const authDate = Number(params.get("auth_date"));

  if (!authDate || Date.now() / 1000 - authDate > 86400) {
    return null;
  }

  try {
    return JSON.parse(params.get("user") || "null");
  } catch {
    return null;
  }
}

// =====================================================
// YORDAMCHI FUNKSIYALAR
// =====================================================

function isOwner(player) {
  return String(player?.username || "").toLowerCase() === OWNER_USERNAME;
}

function randomPosition() {
  const margin = 200;

  return {
    x: Math.random() * (WORLD_SIZE - margin * 2) -
      WORLD_SIZE / 2 + margin,

    z: Math.random() * (WORLD_SIZE - margin * 2) -
      WORLD_SIZE / 2 + margin
  };
}

function makeFood(typeOverride = null, position = null) {
  const roll = Math.random();

  let type = "normal";

  if (typeOverride) {
    type = typeOverride;
  } else if (roll > 0.995) {
    type = "elixir";
  } else if (roll > 0.97) {
    type = "juice";
  } else if (roll > 0.82) {
    type = "big";
  }

  const pos = position || randomPosition();

  return {
    id: crypto.randomUUID(),
    x: pos.x,
    z: pos.z,
    type,
    value:
      type === "big" ? 4 :
      type === "normal" ? 1 :
      type === "drop" ? 1 : 0
  };
}

function playerView(player) {
  return {
    id: player.id,
    name: player.name,
    x: player.x,
    z: player.z,
    score: player.score,
    length: player.length,
    angle: player.angle,
    alive: player.alive,
    owner: player.owner
  };
}

function getRoom(socket) {
  return rooms.get(socket.data.roomId);
}

function getPlayerInRoom(socket) {
  const room = getRoom(socket);
  return room?.players.get(socket.id) || null;
}

function broadcastRooms() {
  const list = [...rooms.values()]
    .filter(room => !room.private)
    .map(room => ({
      id: room.id,
      name: room.name,
      count: [...room.players.values()].filter(p => p.alive).length,
      limit: ROOM_LIMIT,
      isPrivate: false,
      status: room.status
    }));

  io.emit("rooms:list", list);
}

// =====================================================
// XONA YARATISH
// =====================================================

function createRoom(options = {}) {
  const id = String(roomNumber++);

  const room = {
    id,
    name: String(options.name || `Arena ${id}`).slice(0, 24),
    private: Boolean(options.private),
    password: options.password || "",

    players: new Map(),
    foods: Array.from({ length: FOOD_TARGET }, () => makeFood()),

    status: "waiting",
    createdAt: Date.now(),
    countdownStartedAt: null,
    gameStartedAt: null,
    gameEndsAt: null,

    countdownTimer: null,
    gameTimer: null
  };

  rooms.set(id, room);
  return room;
}

// =====================================================
// XONA VAQTINI BOSHQARISH
// =====================================================

function activePlayers(room) {
  return [...room.players.values()].filter(p => p.alive);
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
    const count = activePlayers(room).length;

    if (count < MIN_PLAYERS) {
      stopCountdown(room);

      io.to(room.id).emit("game:countdown_cancelled", {
        message: "O'yinni boshlash uchun kamida 5 o'yinchi kerak."
      });

      return;
    }

    const elapsed = Math.floor(
      (Date.now() - room.countdownStartedAt) / 1000
    );

    const remaining = Math.max(0, COUNTDOWN_SECONDS - elapsed);

    io.to(room.id).emit("game:countdown", {
      seconds: remaining
    });

    if (remaining <= 0) {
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
    finishGame(room);
  }, GAME_DURATION);

  broadcastRooms();
}

// =====================================================
// O'YIN YAKUNI VA MUKOFOTLAR
// =====================================================

async function giveDiamondReward(player, amount) {
  if (!player.telegramId || amount <= 0) return;

  await pool.query(
    `UPDATE players
     SET diamonds = COALESCE(diamonds, 0) + $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1`,
    [player.telegramId, amount]
  );
}

async function finishGame(room) {
  if (room.status !== "playing") return;

  room.status = "finished";

  if (room.gameTimer) {
    clearTimeout(room.gameTimer);
    room.gameTimer = null;
  }

  const ranking = activePlayers(room)
    .sort((a, b) => b.length - a.length);

  const results = [];

  for (let i = 0; i < ranking.length; i++) {
    const player = ranking[i];
    const place = i + 1;

    if (!player.owner && player.telegramId) {
      const diamonds = DIAMOND_REWARDS[place] || 0;
      const coins = RANK_COIN_REWARDS[place] || 0;

      if (diamonds > 0) {
        await giveDiamondReward(player, diamonds);
      }

      if (coins > 0) {
        await addCoins(player.telegramId, coins);
      }

      await recordGame(
        player.telegramId,
        place === 1,
        player.score
      );
    }

    results.push({
      id: player.id,
      name: player.name,
      place,
      length: player.length,
      score: player.score,
      diamonds: player.owner ? 0 : (DIAMOND_REWARDS[place] || 0),
      coins: player.owner ? 0 : (RANK_COIN_REWARDS[place] || 0),
      owner: player.owner
    });
  }

  io.to(room.id).emit("game:finished", {
    results,
    winner: results[0] || null
  });

  broadcastRooms();

  setTimeout(() => {
    if (rooms.has(room.id)) {
      for (const player of room.players.values()) {
        const socket = io.sockets.sockets.get(player.id);

        if (socket) {
          socket.data.roomId = null;
          socket.leave(room.id);
        }
      }

      rooms.delete(room.id);
      broadcastRooms();
    }
  }, 30000);
}

// =====================================================
// XONAGA O'YINCHI QO'SHISH
// =====================================================

function joinRoom(socket, room) {
  if (!room || room.status === "finished") {
    socket.emit("room:error", {
      message: "Xona topilmadi yoki o'yin tugagan."
    });
    return;
  }

  if (room.players.size >= ROOM_LIMIT) {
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

    x: pos.x,
    z: pos.z,
    angle: Math.random() * Math.PI * 2,

    score: 0,
    length: 5,
    alive: true,

    owner: socket.data.owner,

    boostUntil: 0,
    elixirUntil: 0,

    trail: [],
    lastUpdate: Date.now(),
    disconnectedAt: null
  };

  room.players.set(socket.id, player);

  socket.join(room.id);
  socket.data.roomId = room.id;

  socket.emit("room:joined", {
    roomId: room.id,
    roomName: room.name,
    worldSize: WORLD_SIZE,
    limit: ROOM_LIMIT,
    status: room.status,
    gameEndsAt: room.gameEndsAt,
    self: playerView(player),
    players: [...room.players.values()].map(playerView),
    foods: room.foods
  });

  socket.to(room.id).emit("player:joined", playerView(player));

  io.to(room.id).emit("room:count", {
    count: activePlayers(room).length,
    limit: ROOM_LIMIT
  });

  if (room.status === "waiting") {
    startCountdown(room);
  }

  broadcastRooms();
}

// =====================================================
// ILON O'LISHI VA OZIQ-OVQAT TASHLASH
// =====================================================

function dropPlayerFood(room, player) {
  const amount = Math.min(
    Math.max(5, Math.floor(player.length / 2)),
    60
  );

  for (let i = 0; i < amount; i++) {
    const angle = Math.random() * Math.PI * 2;
    const distance = Math.random() * 12;

    const position = {
      x: player.x + Math.cos(angle) * distance,
      z: player.z + Math.sin(angle) * distance
    };

    const food = makeFood("drop", position);

    room.foods.push(food);
    io.to(room.id).emit("food:spawned", food);
  }
}

async function killPlayer(room, player, reason = "death") {
  if (!player || !player.alive) return;

  player.alive = false;

  dropPlayerFood(room, player);

  if (!player.owner && player.telegramId) {
    await recordGame(
      player.telegramId,
      false,
      player.score
    );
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
    limit: ROOM_LIMIT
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

      // O'yinchi iloni xaritada 60 soniya qoladi.
      const playerId = player.id;

      setTimeout(async () => {
        const currentRoom = rooms.get(roomId);
        const currentPlayer = currentRoom?.players.get(playerId);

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
      }, 60000);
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
// TELEGRAM SOCKET AUTH
// =====================================================

io.use(async (socket, next) => {
  try {
    const user = verifyTelegram(
      socket.handshake.auth?.initData
    );

    if (!user || !user.id) {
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
    socket.data.owner =
      username.toLowerCase() === OWNER_USERNAME;

    socket.data.name =
      [user.first_name, user.last_name]
        .filter(Boolean)
        .join(" ") ||
      username ||
      "O'yinchi";

    next();
  } catch (error) {
    console.error("Authentication error:", error);
    next(new Error("Server yoki ma'lumotlar bazasi xatosi."));
  }
});

// =====================================================
// SOCKET EVENTS
// =====================================================

io.on("connection", socket => {

  // XONALAR RO'YXATI
  socket.on("rooms:list", () => {
    socket.emit(
      "rooms:list",
      [...rooms.values()]
        .filter(r => !r.private)
        .map(r => ({
          id: r.id,
          name: r.name,
          count: activePlayers(r).length,
          limit: ROOM_LIMIT,
          isPrivate: false,
          status: r.status
        }))
    );
  });

  // TEZKOR KIRISH
  socket.on("room:quick", () => {
    let room = [...rooms.values()].find(
      r =>
        !r.private &&
        r.status !== "finished" &&
        r.players.size < ROOM_LIMIT
    );

    if (!room) {
      room = createRoom();
    }

    joinRoom(socket, room);
  });

  // XONA YARATISH
  socket.on("room:create", data => {
    const isPrivate = Boolean(data?.isPrivate);
    const password = String(data?.password || "");

    if (isPrivate && password.length < 4) {
      socket.emit("room:error", {
        message: "Parol kamida 4 ta belgi bo'lsin."
      });
      return;
    }

    const room = createRoom({
      name: data?.roomName || "Yangi xona",
      private: isPrivate,
      password
    });

    joinRoom(socket, room);
  });

  // XONAGA KIRISH
  socket.on("room:join", data => {
    const room = rooms.get(String(data?.roomId || ""));

    if (!room) {
      socket.emit("room:error", {
        message: "Xona topilmadi."
      });
      return;
    }

    if (
      room.private &&
      String(data?.password || "") !== room.password
    ) {
      socket.emit("room:error", {
        message: "Parol noto'g'ri."
      });
      return;
    }

    joinRoom(socket, room);
  });

  // ILON HARAKATI
  socket.on("player:move", data => {
    const room = getRoom(socket);
    const player = getPlayerInRoom(socket);

    if (!room || !player || !player.alive) return;
    if (room.status !== "playing") return;

    const x = Number(data?.x);
    const z = Number(data?.z);
    const angle = Number(data?.angle);

    if (![x, z, angle].every(Number.isFinite)) return;

    const now = Date.now();

    const dt = Math.min(
      0.15,
      Math.max(0.016, (now - player.lastUpdate) / 1000)
    );

    const boosted =
      now < player.boostUntil;

    const maxStep = (boosted ? 20 : 12) * dt + 2;

    const dx = x - player.x;
    const dz = z - player.z;
    const distance = Math.hypot(dx, dz);

    const scale =
      distance > maxStep ? maxStep / distance : 1;

    const oldX = player.x;
    const oldZ = player.z;

    player.x = Math.max(
      -HALF_WORLD,
      Math.min(HALF_WORLD, player.x + dx * scale)
    );

    player.z = Math.max(
      -HALF_WORLD,
      Math.min(HALF_WORLD, player.z + dz * scale)
    );

    player.angle = angle;
    player.lastUpdate = now;

    player.trail.unshift({
      x: oldX,
      z: oldZ
    });

    const maxTrail = Math.max(100, player.length * 8);

    if (player.trail.length > maxTrail) {
      player.trail.length = maxTrail;
    }

    // MAYDON CHEGARASI
    if (
      Math.abs(player.x) >= HALF_WORLD - 2 ||
      Math.abs(player.z) >= HALF_WORLD - 2
    ) {
      killPlayer(room, player, "border");
      return;
    }

    // BOSHQA ILONLAR BILAN TO'QNASHUV
    for (const other of room.players.values()) {
      if (
        other.id === player.id ||
        !other.alive
      ) continue;

      const headDistance = Math.hypot(
        player.x - other.x,
        player.z - other.z
      );

      if (headDistance < 1.5) {
        killPlayer(room, player, "snake_collision");
        return;
      }

      for (let i = 0; i < other.trail.length; i += 3) {
        const segment = other.trail[i];

        const bodyDistance = Math.hypot(
          player.x - segment.x,
          player.z - segment.z
        );

        if (bodyDistance < 1.5) {
          killPlayer(room, player, "snake_collision");
          return;
        }
      }
    }

    socket.to(room.id).volatile.emit(
      "player:moved",
      playerView(player)
    );
  });

  // OZIQ-OVQAT YIG'ISH
  socket.on("food:collect", async data => {
    const room = getRoom(socket);
    const player = getPlayerInRoom(socket);

    if (
      !room ||
      !player ||
      !player.alive ||
      room.status !== "playing"
    ) return;

    const index = room.foods.findIndex(
      food => food.id === data?.id
    );

    if (index < 0) return;

    const food = room.foods[index];

    const distance = Math.hypot(
      food.x - player.x,
      food.z - player.z
    );

    if (distance > 6) return;

    room.foods.splice(index, 1);

    const now = Date.now();

    if (food.type === "juice") {
      player.boostUntil = Math.max(
        now,
        player.boostUntil
      ) + JUICE_DURATION;

      socket.emit("player:boost", {
      
