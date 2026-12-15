
const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: "*" }
});

const PORT = process.env.PORT || 3000;
const ROOM_LIMIT = 100;

const rooms = new Map();

app.use(express.static(path.join(__dirname)));

app.get("/health", (req, res) => {
  res.json({
    status: "online",
    game: "Snake Arena",
    rooms: rooms.size
  });
});

function createFood() {
  const random = Math.random();

  let type = "normal";
  let value = 1;

  if (random > 0.82 && random < 0.96) {
    type = "big";
    value = 4;
  } else if (random >= 0.96) {
    type = "juice";
    value = 0;
  }

  return {
    id: Math.random().toString(36).slice(2),
    x: (Math.random() - 0.5) * 160,
    z: (Math.random() - 0.5) * 160,
    type,
    value
  };
}

function createRoom() {
  const id = String(rooms.size + 1);

  const room = {
    id,
    players: new Map(),
    foods: Array.from({ length: 100 }, createFood)
  };

  rooms.set(id, room);

  return room;
}

function findRoom() {
  for (const room of rooms.values()) {
    if (room.players.size < ROOM_LIMIT) {
      return room;
    }
  }

  return createRoom();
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
  for (let i = 0; i < player.length; i++) {
    const food = {
      id: Math.random().toString(36).slice(2),
      x: player.x + (Math.random() - 0.5) * 9,
      z: player.z + (Math.random() - 0.5) * 9,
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
}

io.on("connection", (socket) => {

  // O'yinchini xonaga qo'shish
  socket.on("player:join", (data = {}) => {

    leaveRoom(socket);

    const room = findRoom();

    const player = {
      id: socket.id,
      name: String(data.name || "O‘yinchi").slice(0, 20),
      x: (Math.random() - 0.5) * 100,
      z: (Math.random() - 0.5) * 100,
      angle: Math.random() * Math.PI * 2,
      score: 0,
      length: 5,
      alive: true,
      lastUpdate: Date.now()
    };

    room.players.set(socket.id, player);

    socket.join(room.id);
    socket.data.roomId = room.id;

    socket.emit("room:joined", {
      roomId: room.id,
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
      0.12,
      Math.max(0.016, (now - player.lastUpdate) / 1000)
    );

    const maxStep = 13 * dt + 1.5;

    const dx = x - player.x;
    const dz = z - player.z;
    const distance = Math.hypot(dx, dz);

    if (distance > maxStep) {
      const scale = maxStep / distance;
      player.x += dx * scale;
      player.z += dz * scale;
    } else {
      player.x = x;
      player.z = z;
    }

    player.angle = angle;
    player.lastUpdate = now;

    socket.to(room.id).volatile.emit(
      "player:moved",
      publicPlayer(player)
    );
  });

  // Ovqat yeyish
  socket.on("food:collect", ({ id } = {}) => {

    const room = rooms.get(socket.data.roomId);
    const player = room?.players.get(socket.id);

    if (!room || !player || !player.alive) return;
    if (typeof id !== "string") return;

    const index = room.foods.findIndex(
      food => food.id === id
    );

    if (index === -1) return;

    const food = room.foods[index];

    if (
      Math.hypot(
        food.x - player.x,
        food.z - player.z
      ) > 3.2
    ) return;

    room.foods.splice(index, 1);

    if (food.type !== "juice") {
      player.score += food.value * 10;
      player.length += food.value;
    }

    socket.emit("food:collected", {
      id,
      food,
      score: player.score,
      length: player.length
    });

    io.to(room.id).emit("food:removed", { id });

    const replacement = createFood();

    room.foods.push(replacement);

    io.to(room.id).emit(
      "food:spawned",
      replacement
    );
  });

  // Ilon o'lishi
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

// TOP 5 va 60 soniyalik yemishlarni tozalash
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

      for (const id of ids) {
        io.to(room.id).emit("food:removed", { id });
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
  console.log("Snake Arena server: " + PORT);
});
    
