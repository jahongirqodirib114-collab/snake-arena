
const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { Server } = require("socket.io");
const {
  initDatabase,
  getPlayer,
  getProfile,
  addCoins,
  addXP,
  recordGame,
  getTopPlayers
} = require("./database");
const { Telegraf, Markup } = require("telegraf");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const WORLD_SIZE = 10000;
const ROOM_LIMIT = 100;
const FOOD_TARGET = 500;

const GAME_URL =
  "https://snake-arena-production-825f068d.up.railway.app/";

const bot = process.env.BOT_TOKEN
  ? new Telegraf(process.env.BOT_TOKEN)
  : null;

const rooms = new Map();
let roomNumber = 1;

app.use(express.static(path.join(__dirname)));

app.get("/health", (_req, res) => {
  res.json({
    status: "online",
    game: "Snake Arena",
    rooms: rooms.size
  });
});

// TELEGRAM BOT
if (bot) {
  bot.start(async (ctx) => {
    await ctx.reply(
      "🐍 Snake Arena’ga xush kelibsiz!\n\n" +
      "🎮 Katta 3D maydonda boshqa o‘yinchilar bilan bellashing.\n" +
      "🏆 Ball to‘plang va TOP 1 bo‘ling!\n\n" +
      "O‘yinni boshlash uchun tugmani bosing.",
      Markup.inlineKeyboard([
        Markup.button.webApp("🎮 O‘yinni boshlash", GAME_URL)
      ])
    );
  });

  bot.catch((err) => {
    console.error("Telegram bot error:", err);
  });
}

// TELEGRAM INIT DATA TEKSHIRISH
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

  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(calculated, "hex");

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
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

function randomPosition() {
  return {
    x: Math.random() * (WORLD_SIZE - 300) - WORLD_SIZE / 2 + 150,
    z: Math.random() * (WORLD_SIZE - 300) - WORLD_SIZE / 2 + 150
  };
}

function makeFood() {
  const roll = Math.random();
  const type = roll > 0.97 ? "juice" : roll > 0.82 ? "big" : "normal";
  const pos = randomPosition();

  return {
    id: crypto.randomUUID(),
    x: pos.x,
    z: pos.z,
    type,
    value: type === "big" ? 4 : type === "normal" ? 1 : 0
  };
}

function createRoom(options = {}) {
  const id = String(roomNumber++);

  const room = {
    id,
    name: String(options.name || `Arena ${id}`).slice(0, 24),
    private: Boolean(options.private),
    password: options.password || "",
    players: new Map(),
    foods: Array.from({ length: FOOD_TARGET }, makeFood)
  };

  rooms.set(id, room);
  return room;
}

function playerView(p) {
  return {
    id: p.id,
    name: p.name,
    x: p.x,
    z: p.z,
    score: p.score,
    length: p.length,
    angle: p.angle,
    alive: p.alive
  };
}

function roomList() {
  return [...rooms.values()]
    .filter(r => !r.private && r.players.size > 0)
    .map(r => ({
      id: r.id,
      name: r.name,
      count: r.players.size,
      limit: ROOM_LIMIT,
      isPrivate: false
    }));
}

function broadcastRooms() {
  io.emit("rooms:list", roomList());
}

async function joinRoom(socket, room) {
  if (!room || room.players.size >= ROOM_LIMIT) {
    socket.emit("room:error", {
      message: "Xona to‘la yoki topilmadi."
    });
    return;
  }

  if (socket.data.roomId) leaveRoom(socket);

  const pos = randomPosition();

  const p = {
    id: socket.id,
    telegramId: socket.data.telegramId,
    name: socket.data.name || "O‘yinchi",
    x: pos.x,
    z: pos.z,
    angle: Math.random() * Math.PI * 2,
    score: 0,
    length: 5,
    alive: true,
    boostUntil: 0,
    lastUpdate: Date.now()
  };

  room.players.set(socket.id, p);
  socket.join(room.id);
  socket.data.roomId = room.id;

  socket.emit("room:joined", {
    roomId: room.id,
    roomName: room.name,
    worldSize: WORLD_SIZE,
    limit: ROOM_LIMIT,
    self: playerView(p),
    players: [...room.players.values()].map(playerView),
    foods: room.foods
  });

  socket.to(room.id).emit("player:joined", playerView(p));

  io.to(room.id).emit("room:count", {
    count: room.players.size,
    limit: ROOM_LIMIT
  });

  broadcastRooms();
}

function leaveRoom(socket) {
  const id = socket.data.roomId;
  if (!id) return;

  const room = rooms.get(id);

  if (room) {
    room.players.delete(socket.id);
    socket.to(id).emit("player:left", { id: socket.id });

    if (!room.players.size) rooms.delete(id);
  }

  socket.leave(id);
  socket.data.roomId = null;
  broadcastRooms();
}

// TELEGRAM AUTH
io.use(async (socket, next) => {
  try {
    const user = verifyTelegram(socket.handshake.auth?.initData);

    if (!user || !user.id) {
      return next(
        new Error("Telegram tasdiqlanmadi. Bot orqali kiring.")
      );
    }

    await getPlayer(
      user.id,
      user.username || user.first_name || ""
    );

    socket.data.telegramId = user.id;
    socket.data.name =
      [user.first_name, user.last_name].filter(Boolean).join(" ") ||
      user.username ||
      "O‘yinchi";

    next();
  } catch (err) {
    console.error("Authentication error:", err);
    next(new Error("Server yoki ma'lumotlar bazasi xatosi."));
  }
});

io.on("connection", socket => {
  socket.on("rooms:list", () => {
    socket.emit("rooms:list", roomList());
  });

  socket.on("room:quick", () => {
    let room = [...rooms.values()].find(
      r => !r.private && r.players.size < ROOM_LIMIT
    );

    if (!room) room = createRoom();

    joinRoom(socket, room);
  });

  socket.on("room:create", data => {
    const isPrivate = Boolean(data.isPrivate);
    const password = String(data.password || "");

    if (isPrivate && password.length < 4) {
      socket.emit("room:error", {
        message: "Parol kamida 4 ta belgi bo‘lsin."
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

  socket.on("room:join", data => {
    const room = rooms.get(String(data.roomId || ""));

    if (!room) {
      return socket.emit("room:error", {
        message: "Xona topilmadi."
      });
    }

    if (
      room.private &&
      String(data.password || "") !== room.password
    ) {
      return socket.emit("room:error", {
        message: "Parol noto‘g‘ri."
      });
    }

    joinRoom(socket, room);
  });

  socket.on("player:move", data => {
    const room = rooms.get(socket.data.roomId);
    const p = room?.players.get(socket.id);

    if (!p || !p.alive) return;

    const x = Number(data.x);
    const z = Number(data.z);
    const angle = Number(data.angle);

    if (![x, z, angle].every(Number.isFinite)) return;

    const now = Date.now();
    const dt = Math.min(
      0.15,
      Math.max(0.016, (now - p.lastUpdate) / 1000)
    );

    const maxStep = (now < p.boostUntil ? 20 : 12) * dt + 2;

    const dx = x - p.x;
    const dz = z - p.z;
    const distance = Math.hypot(dx, dz);
    const scale = distance > maxStep ? maxStep / distance : 1;

    p.x = Math.max(
      -WORLD_SIZE / 2,
      Math.min(WORLD_SIZE / 2, p.x + dx * scale)
    );

    p.z = Math.max(
      -WORLD_SIZE / 2,
      Math.min(WORLD_SIZE / 2, p.z + dz * scale)
    );

    p.angle = angle;
    p.lastUpdate = now;

    socket.to(room.id).volatile.emit(
      "player:moved",
      playerView(p)
    );
  });

  socket.on("food:collect", async data => {
    const room = rooms.get(socket.data.roomId);
    const p = room?.players.get(socket.id);

    if (!room || !p || !p.alive) return;

    const index = room.foods.findIndex(
      f => f.id === data?.id
    );

    if (index < 0) return;

    const food = room.foods[index];

    if (Math.hypot(food.x - p.x, food.z - p.z) > 5) return;

    room.foods.splice(index, 1);

    if (food.type === "juice") {
      p.boostUntil = Math.max(Date.now(), p.boostUntil) + 30000;

      socket.emit("player:boost", {
        until: p.boostUntil
      });
    } else {
      p.score += food.value * 10;
      p.length += food.value;
      await addXP(p.telegramId, food.value * 2);
    }

    socket.emit("food:collected", {
      id: food.id,
      food,
      score: p.score,
      length: p.length
    });

    io.to(room.id).emit("food:removed", {
      id: food.id
    });

    const replacement = makeFood();
    room.foods.push(replacement);

    io.to(room.id).emit("food:spawned", replacement);
  });

  socket.on("player:die", async () => {
    const room = rooms.get(socket.data.roomId);
    const p = room?.players.get(socket.id);

    if (!room || !p || !p.alive) return;

    p.alive = false;

    await recordGame(p.telegramId, false, p.score);

    io.to(room.id).emit("player:died", {
      id: socket.id
    });
  });

  socket.on("profile:get", async () => {
    const profile = await getProfile(socket.data.telegramId);
    socket.emit("profile:data", profile);
  });

  socket.on("leaderboard:global", async () => {
    socket.emit(
      "leaderboard:global",
      await getTopPlayers(100)
    );
  });

  socket.on("chat:message", data => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return;

    const text = String(data?.text || "").trim().slice(0, 180);
    if (!text) return;

    io.to(room.id).emit("chat:message", {
      id: socket.id,
      name: socket.data.name,
      text,
      at: Date.now()
    });
  });

  socket.on("room:leave", () => leaveRoom(socket));
  socket.on("disconnect", () => leaveRoom(socket));
});

// ROOM LEADERBOARD
setInterval(() => {
  for (const room of rooms.values()) {
    const top = [...room.players.values()]
      .filter(p => p.alive)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map(playerView);

    io.to(room.id).emit("leaderboard", top);
  }
}, 1000);

// SERVER START
async function start() {
  await initDatabase();

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Snake Arena running on port ${PORT}`);
  });

  if (bot) {
    bot.launch()
      .then(() => {
        console.log("Telegram bot is running");
      })
      .catch(err => {
        console.error("Telegram bot launch failed:", err);
      });
  } else {
    console.error("BOT_TOKEN topilmadi. Bot ishga tushmadi.");
  }
}

start().catch(err => {
  console.error("Server startup failed:", err);
  process.exit(1);
});

process.once("SIGINT", () => bot?.stop("SIGINT"));
process.once("SIGTERM", () => bot?.stop("SIGTERM"));
  
