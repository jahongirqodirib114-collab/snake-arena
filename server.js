
const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" }
});

const PORT = process.env.PORT || 3000;
const ROOM_LIMIT = 100;
const WORLD_SIZE = 10000;
const FOOD_TARGET = 1000;

const rooms = new Map();
let nextRoomNumber = 1;

app.use(express.static(path.join(__dirname)));

app.get("/health", (_req, res) => {
  res.json({
    status: "online",
    game: "Snake Arena",
    worldSize: WORLD_SIZE,
    rooms: rooms.size
  });
});

const makeId = () => crypto.randomUUID();
const rand = (min, max) =>
  Math.random() * (max - min) + min;

function createFood() {
  const roll = Math.random();

  let type = "normal";

  if (roll > 0.965) {
    type = "juice";
  } else if (roll > 0.82) {
    type = "big";
  }

  return {
    id: makeId(),
    x: rand(-WORLD_SIZE / 2 + 30, WORLD_SIZE / 2 - 30),
    z: rand(-WORLD_SIZE / 2 + 30, WORLD_SIZE / 2 - 30),
    type,
    value: type === "big" ? 4 : type === "normal" ? 1 : 0
  };
}

function createRoom(options = {}) {
  const roomId = String(nextRoomNumber++);

  const room = {
    id: roomId,
    name: String(options.name || `Arena ${roomId}`).slice(0, 24),
    isPrivate: Boolean(options.isPrivate),
    password: options.isPrivate ? String(options.password || "") : "",
    players: new Map(),
    foods: Array.from(
      { length: FOOD_TARGET },
      createFood
    )
  };

  rooms.set(roomId, room);

  return room;
}

function publicRoom(room) {
  return {
    id: room.id,
    name: room.name,
    isPrivate: room.isPrivate,
    count: room.players.size,
    limit: ROOM_LIMIT
  };
}

function listRooms() {
  return [...rooms.values()]
    .filter(room => room.players.size > 0)
    .map(publicRoom)
    .sort((a, b) => b.count - a.count);
}

function emitRoomList() {
  io.emit("rooms:list", listRooms());
}

function randomSpawn() {
  const margin = 150;

  return {
    x: rand(-WORLD_SIZE / 2 + margin, WORLD_SIZE / 2 - margin),
    z: rand(-WORLD_SIZE / 2 + margin, WORLD_SIZE / 2 - margin)
  };
}

function publicPlayer(player) {
  return {
    id: player.id,
    name: player.name,
    x: player.x,
    z: player.z,
    angle: player.angle,
    score: player.score,
    length: player.length,
    alive: player.alive
  };
}

function dropSnakeFood(room, player) {
  const amount = Math.min(player.length, 150);

  for (let i = 0; i < amount; i++) {
    const food = {
      id: makeId(),
      x: player.x + rand(-18, 18),
      z: player.z + rand(-18, 18),
      type: "drop",
      value: 1,
      expiresAt: Date.now() + 60000
    };

    room.foods.push(food);
    io.to(room.id).emit("food:spawned", food);
  }
}

function leaveRoom(socket) {
  const roomId = socket.data.roomId;

  if (!roomId) return;

  const room = rooms.get(roomId);

  if (room) {
    const player = room.players.get(socket.id);

    if (player && player.alive) {
      dropSnakeFood(room, player);
    }

    room.players.delete(socket.id);

    io.to(roomId).emit("player:left", {
      id: socket.id
    });

    io.to(roomId).emit("room:count", {
      count: room.players.size,
      limit: ROOM_LIMIT
    });

    if (room.players.size === 0) {
      rooms.delete(roomId);
    }
  }

  socket.leave(roomId);
  socket.data.roomId = null;

  emitRoomList();
}

function joinRoom(socket, room, data = {}) {
  if (!room || room.players.size >= ROOM_LIMIT) {
    socket.emit("room:error", {
      message: "Bu xona to‘la."
    });
    return;
  }

  leaveRoom(socket);

  const spawn = randomSpawn();

  const player = {
    id: socket.id,
    name: String(data.name || "O‘yinchi")
      .trim()
      .slice(0, 20) || "O‘yinchi",
    x: spawn.x,
    z: spawn.z,
    angle: rand(0, Math.PI * 2),
    score: 0,
    length: 5,
    alive: true,
    boostUntil: 0,
    lastUpdate: Date.now()
  };

  room.players.set(socket.id, player);

  socket.join(room.id);
  socket.data.roomId = room.id;

  socket.emit("room:joined", {
    roomId: room.id,
    roomName: room.name,
    worldSize: WORLD_SIZE,
    limit: ROOM_LIMIT,
    players: [...room.players.values()].map(publicPlayer),
    foods: room.foods
  });

  socket.to(room.id).emit(
    "player:joined",
    publicPlayer(player)
  );

  io.to(room.id).emit("room:count", {
    count: room.players.size,
    limit: ROOM_LIMIT
  });

  emitRoomList();
}

io.on("connection", socket => {

  // Xonalar ro‘yxati
  socket.on("rooms:list", () => {
    socket.emit("rooms:list", listRooms());
  });

  // Tezkor o‘yin
  socket.on("room:quick", (data = {}) => {
    let room = [...rooms.values()].find(
      r => !r.isPrivate && r.players.size < ROOM_LIMIT
    );

    if (!room) {
      room = createRoom();
    }

    joinRoom(socket, room, data);
  });

  // Yangi xona yaratish
  socket.on("room:create", (data = {}) => {
    const isPrivate = Boolean(data.isPrivate);
    const password = String(data.password || "");

    if (isPrivate && password.length < 4) {
      socket.emit("room:error", {
        message: "Parol kamida 4 ta belgidan iborat bo‘lsin."
      });
      return;
    }

    const room = createRoom({
      name: data.roomName || "Yangi xona",
      isPrivate,
      password
    });

    joinRoom(socket, room, data);
  });

  // Mavjud xonaga qo‘shilish
  socket.on("room:join", (data = {}) => {
    const room = rooms.get(String(data.roomId || ""));

    if (!room) {
      socket.emit("room:error", {
        message: "Xona topilmadi yoki yopilgan."
      });
      return;
    }

    if (
      room.isPrivate &&
      String(data.password || "") !== room.password
    ) {
      socket.emit("room:error", {
        message: "Xona paroli noto‘g‘ri."
      });
      return;
    }

    joinRoom(socket, room, data);
  });

  // Eski frontend bilan moslik
  socket.on("player:join", (data = {}) => {
    let room = [...rooms.values()].find(
      r => !r.isPrivate && r.players.size < ROOM_LIMIT
    );

    if (!room) {
      room = createRoom();
    }

    joinRoom(socket, room, data);
  });

  // Xonadan chiqish
  socket.on("room:leave", () => {
    leaveRoom(socket);
  });

  // Ilon harakati
  socket.on("player:move", (data = {}) => {
    const room = rooms.get(socket.data.roomId);
    const player = room?.players.get(socket.id);

    if (!player || !player.alive) return;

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
    const maxSpeed = boosted ? 20 : 12;
    const maxStep = maxSpeed * dt + 2;

    const dx = x - player.x;
    const dz = z - player.z;
    const distance = Math.hypot(dx, dz);

    const scale = distance > maxStep
      ? maxStep / distance
      : 1;

    player.x += dx * scale;
    player.z += dz * scale;

    player.x = Math.max(
      -WORLD_SIZE / 2,
      Math.min(WORLD_SIZE / 2, player.x)
    );

    player.z = Math.max(
      -WORLD_SIZE / 2,
      Math.min(WORLD_SIZE / 2, player.z)
    );

    player.angle = angle;
    player.lastUpdate = now;

    socket.to(room.id).volatile.emit(
      "player:moved",
      publicPlayer(player)
    );
  });

  // Ovqat yig‘ish
  socket.on("food:collect", ({ id: foodId } = {}) => {
    const room = rooms.get(socket.data.roomId);
    const player = room?.players.get(socket.id);

    if (!room || !player || !player.alive) return;
    if (typeof foodId !== "string") return;

    const index = room.foods.findIndex(
      food => food.id === foodId
    );

    if (index < 0) return;

    const food = room.foods[index];

    if (
      Math.hypot(
        food.x - player.x,
        food.z - player.z
      ) > 5
    ) return;

    room.foods.splice(index, 1);

    if (food.type === "juice") {
      player.boostUntil =
        Math.max(Date.now(), player.boostUntil) + 30000;

      socket.emit("player:boost", {
        until: player.boostUntil
      });
    } else {
      player.score += food.value * 10;
      player.length += food.value;
    }

    socket.emit("food:collected", {
      id: foodId,
      food,
      score: player.score,
      length: player.length
    });

    io.to(room.id).emit("food:removed", {
      id: foodId
    });

    if (room.foods.length < FOOD_TARGET) {
      const replacement = createFood();

      room.foods.push(replacement);

      io.to(room.id).emit(
        "food:spawned",
        replacement
      );
    }
  });

  // O‘yinchi halok bo‘lishi
  socket.on("player:die", () => {
    const room = rooms.get(socket.data.roomId);
    const player = room?.players.get(socket.id);

    if (!room || !player || !player.alive) return;

    player.alive = false;

    dropSnakeFood(room, player);

    io.to(room.id).emit("player:died", {
      id: player.id
    });
  });

  // Yozma chat
  socket.on("chat:message", (data = {}) => {
    const room = rooms.get(socket.data.roomId);

    if (!room) return;

    const text = String(data.text || "")
      .trim()
      .slice(0, 180);

    if (!text) return;

    io.to(room.id).emit("chat:message", {
      id: socket.id,
      name: room.players.get(socket.id)?.name || "O‘yinchi",
      text,
      at: Date.now()
    });
  });

  socket.on("disconnect", () => {
    leaveRoom(socket);
  });
});

// TOP 5 va muddati tugagan ovqatlarni tekshirish
setInterval(() => {
  const now = Date.now();

  for (const room of rooms.values()) {
    const expired = room.foods.filter(
      food => food.expiresAt && food.expiresAt <= now
    );

    if (expired.length) {
      const ids = new Set(expired.map(food => food.id));

      room.foods = room.foods.filter(
        food => !ids.has(food.id)
      );

      for (const foodId of ids) {
        io.to(room.id).emit("food:removed", {
          id: foodId
        });
      }
    }

    const top = [...room.players.values()]
      .filter(player => player.alive)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map(publicPlayer);

    io.to(room.id).emit("leaderboard", top);
  }
}, 1000);

server.listen(PORT, "0.0.0.0", () => {
  console.log(
    `Snake Arena server listening on ${PORT}; world ${WORLD_SIZE}x${WORLD_SIZE}`
  );
});
                       
