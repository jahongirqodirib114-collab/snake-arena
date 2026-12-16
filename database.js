
"use strict";

const { Pool } = require("pg");

// ============================================================
// SNAKE ARENA — DATABASE
// PostgreSQL | Node.js 20+
// ============================================================

const OWNER_USERNAME = "dasturchi_qj";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL Railway sozlamalarida mavjud emas.");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes("localhost")
    ? false
    : { rejectUnauthorized: false },
  max: 15,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

pool.on("error", (error) => {
  console.error("PostgreSQL ulanish xatosi:", error);
});

// ============================================================
// YORDAMCHI FUNKSIYALAR
// ============================================================

function normalizeUsername(username) {
  return String(username || "").replace(/^@/, "").trim().toLowerCase();
}

function isOwner(player) {
  return normalizeUsername(player?.username) === OWNER_USERNAME;
}

function safeNumber(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);

  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error("Noto'g'ri raqam qiymati.");
  }

  return number;
}

function safeText(value, maxLength = 500) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function requireId(id) {
  const value = String(id ?? "").trim();

  if (!/^\d+$/.test(value)) {
    throw new Error("O'yinchi ID noto'g'ri.");
  }

  return value;
}

async function transaction(callback) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function addHistory(client, playerId, currency, amount, reason) {
  await client.query(
    `INSERT INTO currency_history
      (player_id, currency, amount, reason)
     VALUES ($1, $2, $3, $4)`,
    [playerId, currency, amount, safeText(reason, 120)]
  );
}

// ============================================================
// DATABASE INITIALIZATION
// ============================================================

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS players (
      id BIGINT PRIMARY KEY,
      username TEXT NOT NULL DEFAULT '',
      first_name TEXT NOT NULL DEFAULT '',
      last_name TEXT NOT NULL DEFAULT '',
      telegram_photo TEXT NOT NULL DEFAULT '',
      nickname TEXT NOT NULL DEFAULT '',
      avatar TEXT NOT NULL DEFAULT '',
      coins BIGINT NOT NULL DEFAULT 0 CHECK (coins >= 0),
      diamonds BIGINT NOT NULL DEFAULT 0 CHECK (diamonds >= 0),
      xp BIGINT NOT NULL DEFAULT 0 CHECK (xp >= 0),
      level INTEGER NOT NULL DEFAULT 1,
      games BIGINT NOT NULL DEFAULT 0,
      wins BIGINT NOT NULL DEFAULT 0,
      score BIGINT NOT NULL DEFAULT 0,
      best_length BIGINT NOT NULL DEFAULT 0,
      selected_skin TEXT NOT NULL DEFAULT 'default',
      selected_frame TEXT NOT NULL DEFAULT 'default',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS player_skins (
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      skin_id TEXT NOT NULL,
      unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (player_id, skin_id)
    );

    CREATE TABLE IF NOT EXISTS player_frames (
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      frame_id TEXT NOT NULL,
      unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (player_id, frame_id)
    );

    CREATE TABLE IF NOT EXISTS player_achievements (
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      achievement_id TEXT NOT NULL,
      unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (player_id, achievement_id)
    );

    CREATE TABLE IF NOT EXISTS shop_items (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      item_type TEXT NOT NULL CHECK (item_type IN ('skin', 'frame')),
      currency TEXT NOT NULL CHECK (currency IN ('coins', 'diamonds')),
      price BIGINT NOT NULL CHECK (price >= 0),
      image_url TEXT NOT NULL DEFAULT '',
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS currency_history (
      id BIGSERIAL PRIMARY KEY,
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      currency TEXT NOT NULL CHECK (currency IN ('coins', 'diamonds')),
      amount BIGINT NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS game_results (
      id BIGSERIAL PRIMARY KEY,
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      room_id TEXT NOT NULL DEFAULT '',
      placement INTEGER NOT NULL DEFAULT 0,
      score BIGINT NOT NULL DEFAULT 0,
      snake_length BIGINT NOT NULL DEFAULT 0,
      coins_earned BIGINT NOT NULL DEFAULT 0,
      diamonds_earned BIGINT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS friendships (
      id BIGSERIAL PRIMARY KEY,
      requester_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      addressee_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'rejected')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (requester_id <> addressee_id),
      UNIQUE (requester_id, addressee_id)
    );

    CREATE TABLE IF NOT EXISTS private_messages (
      id BIGSERIAL PRIMARY KEY,
      sender_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      receiver_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      read_at TIMESTAMPTZ,
      CHECK (sender_id <> receiver_id)
    );

    CREATE TABLE IF NOT EXISTS global_messages (
      id BIGSERIAL PRIMARY KEY,
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS room_messages (
      id BIGSERIAL PRIMARY KEY,
      room_id TEXT NOT NULL,
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS player_settings (
      player_id BIGINT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
      joystick_x REAL NOT NULL DEFAULT 0.12,
      joystick_y REAL NOT NULL DEFAULT 0.82,
      joystick_size INTEGER NOT NULL DEFAULT 125,
      boost_x REAL NOT NULL DEFAULT 0.88,
      boost_y REAL NOT NULL DEFAULT 0.78,
      boost_size INTEGER NOT NULL DEFAULT 90,
      music_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      music_volume REAL NOT NULL DEFAULT 0.5,
      sound_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      sound_volume REAL NOT NULL DEFAULT 0.7,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id BIGSERIAL PRIMARY KEY,
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS room_invites (
      id BIGSERIAL PRIMARY KEY,
      sender_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      receiver_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      room_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'rejected')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_players_wins
      ON players(wins DESC, score DESC);

    CREATE INDEX IF NOT EXISTS idx_players_score
      ON players(score DESC);

    CREATE INDEX IF NOT EXISTS idx_currency_history_player
      ON currency_history(player_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_game_results_player
      ON game_results(player_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_global_messages_date
      ON global_messages(created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_room_messages_room
      ON room_messages(room_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_private_messages_pair
      ON private_messages(sender_id, receiver_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_friendships_requester
      ON friendships(requester_id, status);

    CREATE INDEX IF NOT EXISTS idx_friendships_addressee
      ON friendships(addressee_id, status);

    CREATE INDEX IF NOT EXISTS idx_notifications_player
      ON notifications(player_id, created_at DESC);
  `);

  // Eski bazalarga yangi ustunlarni xavfsiz qo'shish.
  await pool.query(`
    ALTER TABLE players
      ADD COLUMN IF NOT EXISTS first_name TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS last_name TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS telegram_photo TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS avatar TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS nickname TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS diamonds BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS best_length BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS selected_frame TEXT NOT NULL DEFAULT 'default';

    ALTER TABLE players
      ALTER COLUMN username SET DEFAULT '';

    ALTER TABLE players
      ALTER COLUMN nickname SET DEFAULT '';
  `);

  console.log("Snake Arena: PostgreSQL bazasi tayyor.");
}

// ============================================================
// PLAYER CREATE / GET
// ============================================================

async function getPlayer(id, username = "", profile = {}) {
  const playerId = requireId(id);
  const user = safeText(username, 64);
  const firstName = safeText(profile.first_name, 100);
  const lastName = safeText(profile.last_name, 100);
  const photo = safeText(profile.photo_url, 1000);

  const result = await pool.query(
    `INSERT INTO players
      (id, username, first_name, last_name, telegram_photo, nickname)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (id)
     DO UPDATE SET
       username = CASE
         WHEN EXCLUDED.username <> '' THEN EXCLUDED.username
         ELSE players.username
       END,
       first_name = CASE
         WHEN EXCLUDED.first_name <> '' THEN EXCLUDED.first_name
         ELSE players.first_name
       END,
       last_name = CASE
         WHEN EXCLUDED.last_name <> '' THEN EXCLUDED.last_name
         ELSE players.last_name
       END,
       telegram_photo = CASE
         WHEN EXCLUDED.telegram_photo <> '' THEN EXCLUDED.telegram_photo
         ELSE players.telegram_photo
       END,
       nickname = CASE
         WHEN players.nickname = '' THEN EXCLUDED.nickname
         ELSE players.nickname
       END,
       updated_at = NOW()
     RETURNING *`,
    [playerId, user, firstName, lastName, photo, firstName || user || "O'yinchi"]
  );

  await Promise.all([
    pool.query(
      `INSERT INTO player_skins (player_id, skin_id)
       VALUES ($1, 'default')
       ON CONFLICT DO NOTHING`,
      [playerId]
    ),
    pool.query(
      `INSERT INTO player_frames (player_id, frame_id)
       VALUES ($1, 'default')
       ON CONFLICT DO NOTHING`,
      [playerId]
    ),
    pool.query(
      `INSERT INTO player_settings (player_id)
       VALUES ($1)
       ON CONFLICT DO NOTHING`,
      [playerId]
    )
  ]);

  return result.rows[0];
}

// ============================================================
// PROFILE
// ============================================================

async function getProfile(id) {
  const playerId = requireId(id);

  const result = await pool.query(
    `SELECT * FROM players WHERE id = $1`,
    [playerId]
  );

  if (!result.rows.length) return null;

  const player = result.rows[0];

  const [
    skins,
    frames,
    achievements,
    settings
  ] = await Promise.all([
    getSkins(playerId),
    getFrames(playerId),
    getAchievements(playerId),
    getSettings(playerId)
  ]);

  const owner = isOwner(player);

  return {
    ...player,
    owner,
    coins: owner ? "UNLIMITED" : player.coins,
    diamonds: owner ? "UNLIMITED" : player.diamonds,
    skins,
    frames,
    achievements,
    settings
  };
}

async function getPublicProfile(id) {
  const playerId = requireId(id);

  const result = await pool.query(
    `SELECT
       id, username, first_name, last_name, nickname,
       avatar, telegram_photo, level, xp, games, wins,
       score, best_length, selected_skin, selected_frame,
       created_at
     FROM players
     WHERE id = $1`,
    [playerId]
  );

  if (!result.rows.length) return null;

  const player = result.rows[0];

  const [frames, achievements] = await Promise.all([
    getFrames(playerId),
    getAchievements(playerId)
  ]);

  return { ...player, frames, achievements };
}

// ============================================================
// CURRENCY: KOIN
// ============================================================

async function addCoins(id, amount, reason = "game_reward") {
  const playerId = requireId(id);
  const value = safeNumber(amount, 1);

  return transaction(async (client) => {
    const check = await client.query(
      "SELECT username FROM players WHERE id = $1 FOR UPDATE",
      [playerId]
    );

    if (!check.rows.length) return null;
    if (isOwner(check.rows[0])) return { owner: true };

    const result = await client.query(
      `UPDATE players
       SET coins = coins + $2, updated_at = NOW()
       WHERE id = $1
       RETURNING coins`,
      [playerId, value]
    );

    await addHistory(client, playerId, "coins", value, reason);
    return result.rows[0];
  });
}

async function spendCoins(id, amount, reason = "shop_purchase") {
  const playerId = requireId(id);
  const value = safeNumber(amount, 1);

  return transaction(async (client) => {
    const check = await client.query(
      "SELECT username FROM players WHERE id = $1 FOR UPDATE",
      [playerId]
    );

    if (!check.rows.length) return null;
    if (isOwner(check.rows[0])) return { owner: true };

    const result = await client.query(
      `UPDATE players
       SET coins = coins - $2, updated_at = NOW()
       WHERE id = $1 AND coins >= $2
       RETURNING coins`,
      [playerId, value]
    );

    if (!result.rows.length) return null;

    await addHistory(client, playerId, "coins", -value, reason);
    return result.rows[0];
  });
}

// ============================================================
// CURRENCY: DIAMONDS
// ============================================================

async function addDiamonds(id, amount, reason = "game_reward") {
  const playerId = requireId(id);
  const value = safeNumber(amount, 1);

  return transaction(async (client) => {
    const check = await client.query(
      "SELECT username FROM players WHERE id = $1 FOR UPDATE",
      [playerId]
    );

    if (!check.rows.length) return null;
    if (isOwner(check.rows[0])) return { owner: true };

    const result = await client.query(
      `UPDATE players
       SET diamonds = diamonds + $2, updated_at = NOW()
       WHERE id = $1
       RETURNING diamonds`,
      [playerId, value]
    );

    await addHistory(client, playerId, "diamonds", value, reason);
    return result.rows[0];
  });
}

async function spendDiamonds(id, amount, reason = "shop_purchase") {
  const playerId = requireId(id);
  const value = safeNumber(amount, 1);

  return transaction(async (client) => {
    const check = await client.query(
      "SELECT username FROM players WHERE id = $1 FOR UPDATE",
      [playerId]
    );

    if (!check.rows.length) return null;
    if (isOwner(check.rows[0])) return { owner: true };

    const result = await client.query(
      `UPDATE players
       SET diamonds = diamonds - $2, updated_at = NOW()
       WHERE id = $1 AND diamonds >= $2
       RETURNING diamonds`,
      [playerId, value]
    );

    if (!result.rows.length) return null;

    await addHistory(client, playerId, "diamonds", -value, reason);
    return result.rows[0];
  });
}

async function getCurrencyHistory(id, limit = 50) {
  const playerId = requireId(id);
  const safeLimit = safeNumber(limit, 1, 100);

  const result = await pool.query(
    `SELECT currency, amount, reason, created_at
     FROM currency_history
     WHERE player_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [playerId, safeLimit]
  );

  return result.rows;
}

// ============================================================
// XP AND LEVEL
// ============================================================

function calculateLevel(xp) {
  // Har 1000 XP uchun bitta yangi daraja.
  return Math.floor(Math.max(0, Number(xp)) / 1000) + 1;
}

async function addXP(id, amount) {
  const playerId = requireId(id);
  const value = safeNumber(amount, 1);

  const result = await pool.query(
    `UPDATE players
     SET xp = xp + $2,
         level = FLOOR((xp + $2) / 1000.0) + 1,
         updated_at = NOW()
     WHERE id = $1
     RETURNING xp, level`,
    [playerId, value]
  );

  return result.rows[0] || null;
}

// ============================================================
// GAME RESULTS
// ============================================================

async function recordGame(id, won, score, length = 0, details = {}) {
  const playerId = requireId(id);
  const safeScore = safeNumber(Math.floor(Number(score) || 0));
  const safeLength = safeNumber(Math.floor(Number(length) || 0));
  const placement = safeNumber(details.placement || 0);
  const coins = safeNumber(details.coins_earned || 0);
  const diamonds = safeNumber(details.diamonds_earned || 0);
  const roomId = safeText(details.room_id, 100);

  return transaction(async (client) => {
    const result = await client.query(
      `UPDATE players
       SET games = games + 1,
           wins = wins + $2,
           score = score + $3,
           best_length = GREATEST(best_length, $4),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [playerId, won ? 1 : 0, safeScore, safeLength]
    );

    if (!result.rows.length) return null;

    await client.query(
      `INSERT INTO game_results
       (player_id, room_id, placement, score, snake_length,
        coins_earned, diamonds_earned)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [playerId, roomId, placement, safeScore, safeLength, coins, diamonds]
    );

    return result.rows[0];
  });
}

async function getGameHistory(id, limit = 30) {
  const playerId = requireId(id);
  const safeLimit = safeNumber(limit, 1, 100);

  const result = await pool.query(
    `SELECT room_id, placement, score, snake_length,
            coins_earned, diamonds_earned, created_at
     FROM game_results
     WHERE player_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [playerId, safeLimit]
  );

  return result.rows;
}

// ============================================================
// NICKNAME AND AVATAR
// ============================================================

async function updateNickname(id, nickname) {
  const playerId = requireId(id);
  const value = safeText(nickname, 20);

  if (value.length < 2) {
    throw new Error("Nik kamida 2 ta belgidan iborat bo'lishi kerak.");
  }

  const result = await pool.query(
      `UPDATE players
     SET nickname = $2, updated_at = NOW()
     WHERE id = $1
     RETURNING nickname`,
    [playerId, value]
  );

  return result.rows[0] || null;
}

async function updateAvatar(id, avatar) {
  const playerId = requireId(id);
  const value = safeText(avatar, 1000);

  const result = await pool.query(
    `UPDATE players
     SET avatar = $2, updated_at = NOW()
     WHERE id = $1
     RETURNING avatar`,
    [playerId, value]
  );
  return result.rows[0] || null;
}

// ============================================================
// SKINS
// ============================================================

async function unlockSkin(id, skinId) {
  const playerId = requireId(id);
  const itemId = safeText(skinId, 80);

  const result = await pool.query(
    `INSERT INTO player_skins (player_id, skin_id)
     VALUES ($1, $2)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [playerId, itemId]
  );

  return result.rows[0] || null;
}

async function getSkins(id) {
  const playerId = requireId(id);

  const result = await pool.query(
    `SELECT skin_id, unlocked_at
     FROM player_skins
     WHERE player_id = $1
     ORDER BY unlocked_at`,
    [playerId]
 );

  return result.rows;
}

async function selectSkin(id, skinId) {
  const playerId = requireId(id);
  const itemId = safeText(skinId, 80);

  const result = await pool.query(
    `UPDATE players
     SET selected_skin = $2, updated_at = NOW()
     WHERE id = $1
       AND EXISTS (
         SELECT 1 FROM player_skins
         WHERE player_id = $1 AND skin_id = $2
       )
     RETURNING selected_skin`,
    [playerId, itemId]
  );

  return result.rows[0] || null;
}
// ============================================================
// PROFILE FRAMES
// ============================================================

async function unlockFrame(id, frameId) {
  const playerId = requireId(id);
  const itemId = safeText(frameId, 80);

  const result = await pool.query(
    `INSERT INTO player_frames (player_id, frame_id)
     VALUES ($1, $2)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [playerId, itemId]
  );

  return result.rows[0] || null;
}

async function getFrames(id) {
  const playerId = requireId(id);
  const result = await pool.query(
    `SELECT frame_id, unlocked_at
     FROM player_frames
     WHERE player_id = $1
     ORDER BY unlocked_at`,
    [playerId]
  );

  return result.rows;
}

async function selectFrame(id, frameId) {
  const playerId = requireId(id);
  const itemId = safeText(frameId, 80);

  const result = await pool.query(
    `UPDATE players
     SET selected_frame = $2, updated_at = NOW()
     WHERE id = $1
       AND EXISTS (
         SELECT 1 FROM player_frames
         WHERE player_id = $1 AND frame_id = $2
       )
     RETURNING selected_frame`,
    [playerId, itemId]
  );
  return result.rows;
}

async function selectFrame(id, frameId) {
  const playerId = requireId(id);
  const itemId = safeText(frameId, 80);

  const result = await pool.query(
    `UPDATE players
     SET selected_frame = $2, updated_at = NOW()
     WHERE id = $1
       AND EXISTS (
         SELECT 1 FROM player_frames
         WHERE player_id = $1 AND frame_id = $2
       )
     RETURNING selected_frame`,
    [playerId, itemId]
  );

  return result.rows[0] || null;
}
// ============================================================
// ACHIEVEMENTS
// ============================================================

async function unlockAchievement(id, achievementId) {
  const playerId = requireId(id);
  const itemId = safeText(achievementId, 100);

  const result = await pool.query(
    `INSERT INTO player_achievements (player_id, achievement_id)
     VALUES ($1, $2)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [playerId, itemId]
  );
  return result.rows[0] || null;
}

async function getAchievements(id) {
  const playerId = requireId(id);

  const result = await pool.query(
    `SELECT achievement_id, unlocked_at
     FROM player_achievements
     WHERE player_id = $1
     ORDER BY unlocked_at`,
    [playerId]
  );

  return result.rows;
}
// ============================================================
// SHOP CATALOG
// Narxlar loyiha egasi belgilagan qiymatlar asosida kiritiladi.
// ============================================================

async function saveShopItem(item) {
  const id = safeText(item.id, 80);
  const name = safeText(item.name, 100);
  const description = safeText(item.description, 500);
  const type = item.item_type;
  const currency = item.currency;
  const price = safeNumber(item.price);
  const image = safeText(item.image_url, 1000);

  if (!id || !name) throw new Error("Do'kon mahsuloti nomi yoki ID yo'q.");
  if (!["skin", "frame"].includes(type)) throw new Error("Mahsulot turi noto'g'ri.");
  if (!["coins", "diamonds"].includes(currency)) throw new Error("Valyuta noto'g'ri.");

  const result = await pool.query(
    `INSERT INTO shop_items
      (id, name, description, item_type, currency, price, image_url, active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
     ON CONFLICT (id)
     DO UPDATE SET
       name = EXCLUDED.name,
       description = EXCLUDED.description,
       item_type = EXCLUDED.item_type,
       currency = EXCLUDED.currency,
       price = EXCLUDED.price,
       image_url = EXCLUDED.image_url,
       active = TRUE
     RETURNING *`,
    [id, name, description, type, currency, price, image]
  );

  return result.rows[0];
}

async function getShopItems(type = null) {
  if (type && !["skin", "frame"].includes(type)) {
    throw new Error("Do'kon turi noto'g'ri.");
  }

  const result = await pool.query(
    `SELECT * FROM shop_items
     WHERE active = TRUE AND ($1::text IS NULL OR item_type = $1)
     ORDER BY item_type, price, name`,
    [type]
  );
  return result.rows;
}

async function purchaseShopItem(playerId, itemId) {
  const id = requireId(playerId);
  const productId = safeText(itemId, 80);

  return transaction(async (client) => {
    const playerResult = await client.query(
      "SELECT * FROM players WHERE id = $1 FOR UPDATE",
      [id]
    );

    if (!playerResult.rows.length) {
      return { success: false, reason: "player_not_found" };
    }

    const player = playerResult.rows[0];
    const owner = isOwner(player);
  const player = playerResult.rows[0];
    const owner = isOwner(player);

    const itemResult = await client.query(
      "SELECT * FROM shop_items WHERE id = $1 AND active = TRUE",
      [productId]
    );

    if (!itemResult.rows.length) {
      return { success: false, reason: "item_not_found" };
    }

    const item = itemResult.rows[0];

    const table = item.item_type === "skin"
      ? "player_skins"
      : "player_frames";

    const column = item.item_type === "skin"
      ? "skin_id"
      : "frame_id";

    const already = await client.query(
      `SELECT 1 FROM ${table}
       WHERE player_id = $1 AND ${column} = $2`,
      [id, productId]
    );
    if (already.rows.length) {
      return { success: false, reason: "already_owned" };
    }

    if (!owner) {
      const balanceColumn = item.currency === "coins" ? "coins" : "diamonds";

      const payment = await client.query(
        `UPDATE players
         SET ${balanceColumn} = ${balanceColumn} - $2,
             updated_at = NOW()
         WHERE id = $1 AND ${balanceColumn} >= $2
         RETURNING id`,
        [id, item.price]
      );

      if (!payment.rows.length) {
        return { success: false, reason: "insufficient_funds" };
      }

      if (Number(item.price) > 0) {
        await addHistory(
          client,
          id,
          item.currency,
          -Number(item.price),
          `shop:${productId}`
        );
      }
    }
    await client.query(
      `INSERT INTO ${table} (player_id, ${column})
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [id, productId]
    );

    return { success: true, item };
  });
}

// ============================================================
// LEADERBOARD
// OWNER REYTINGDAN CHIQARILADI
// ============================================================

async function getTopPlayers(limit = 100) {
  const safeLimit = safeNumber(limit, 1, 100);

  const result = await pool.query(
    `SELECT
       id, username, nickname, level, xp, games,
       wins, score, best_length, selected_skin, selected_frame
     FROM players
     WHERE LOWER(REPLACE(username, '@', '')) <> $1
     ORDER BY wins DESC, score DESC, best_length DESC
     LIMIT $2`,
    [OWNER_USERNAME, safeLimit]
  );
  return result.rows;
}

// ============================================================
// FRIENDS
// ============================================================

async function sendFriendRequest(requesterId, addresseeId) {
  const from = requireId(requesterId);
  const to = requireId(addresseeId);

  if (from === to) throw new Error("O'zingizga do'stlik so'rovi yubora olmaysiz.");

  return transaction(async (client) => {
    const [a, b] = await Promise.all([
      client.query("SELECT id FROM players WHERE id = $1", [from]),
      client.query("SELECT id FROM players WHERE id = $1", [to])
    ]);
    if (!a.rows.length || !b.rows.length) {
      return { success: false, reason: "player_not_found" };
    }

    const existing = await client.query(
      `SELECT * FROM friendships
       WHERE (requester_id = $1 AND addressee_id = $2)
          OR (requester_id = $2 AND addressee_id = $1)
       LIMIT 1`,
      [from, to]
    );

    if (existing.rows.length) {
      const friendship = existing.rows[0];

      if (friendship.status === "accepted") {
        return { success: false, reason: "already_friends" };
      }

      if (friendship.status === "pending") {
        return { success: false, reason: "request_pending" };
      }

      await client.query(
        `DELETE FROM friendships WHERE id = $1`,
        [friendship.id]
      );
    }

    const result = await client.query(
      `INSERT INTO friendships (requester_id, addressee_id)
       VALUES ($1, $2)
       RETURNING *`,
      [from, to]
    );
    await client.query(
      `INSERT INTO notifications (player_id, type, title, body, data)
       VALUES ($1, 'friend_request', 'Do''stlik so''rovi',
               'Sizga yangi do''stlik so''rovi keldi.',
               jsonb_build_object('from', $2))`,
      [to, from]
    );

    return { success: true, friendship: result.rows[0] };
  });
}

async function respondFriendRequest(playerId, friendshipId, accept) {
  const id = requireId(playerId);
  const requestId = safeNumber(friendshipId, 1);

  return transaction(async (client) => {
    const result = await client.query(
      `SELECT * FROM friendships
       WHERE id = $1 AND addressee_id = $2 AND status = 'pending'
       FOR UPDATE`,
      [requestId, id]
    );

    if (!result.rows.length) {
      return { success: false, reason: "request_not_found" };
    }

    const request = result.rows[0];
    const status = accept ? "accepted" : "rejected";
    await client.query(
      `UPDATE friendships
       SET status = $2, updated_at = NOW()
       WHERE id = $1`,
      [requestId, status]
    );

    if (accept) {
      await client.query(
        `INSERT INTO notifications (player_id, type, title, body, data)
         VALUES ($1, 'friend_accepted', 'Do''stlik qabul qilindi',
                 'Do''stlik so''rovingiz qabul qilindi.',
                 jsonb_build_object('from', $2))`,
        [request.requester_id, id]
      );
    }

    return { success: true, status };
  });
}
async function getFriends(playerId) {
  const id = requireId(playerId);

  const result = await pool.query(
    `SELECT
       p.id, p.username, p.nickname, p.avatar,
       p.telegram_photo, p.level, p.selected_frame,
       f.id AS friendship_id
     FROM friendships f
     JOIN players p
       ON p.id = CASE
         WHEN f.requester_id = $1 THEN f.addressee_id
         ELSE f.requester_id
       END
     WHERE (f.requester_id = $1 OR f.addressee_id = $1)
       AND f.status = 'accepted'
     ORDER BY p.nickname`,
    [id]
  );

  return result.rows;
}

async function getFriendRequests(playerId) {
  const id = requireId(playerId);

  const result = await pool.query(
    `SELECT
       f.id AS friendship_id,
       f.created_at,
       p.id, p.username, p.nickname, p.avatar, p.level
     FROM friendships f
     JOIN players p ON p.id = f.requester_id
     WHERE f.addressee_id = $1 AND f.status = 'pending'
     ORDER BY f.created_at DESC`,
    [id]
   );

  return result.rows;
}

async function removeFriend(playerId, friendId) {
  const id = requireId(playerId);
  const other = requireId(friendId);

  const result = await pool.query(
    `DELETE FROM friendships
     WHERE status = 'accepted'
       AND (
         (requester_id = $1 AND addressee_id = $2)
         OR (requester_id = $2 AND addressee_id = $1)
       )
     RETURNING id`,
    [id, other]
  );

  return result.rowCount > 0;
}
// ============================================================
// PRIVATE MESSAGES — TEXT AND EMOJI
// ============================================================

async function sendPrivateMessage(senderId, receiverId, message) {
  const from = requireId(senderId);
  const to = requireId(receiverId);
  const body = safeText(message, 1000);

  if (from === to) throw new Error("O'zingizga xabar yubora olmaysiz.");
  if (!body) throw new Error("Xabar bo'sh bo'lmasligi kerak.");

  const friendship = await pool.query(
    `SELECT 1 FROM friendships
     WHERE status = 'accepted'
       AND (
         (requester_id = $1 AND addressee_id = $2)
         OR (requester_id = $2 AND addressee_id = $1)
       )`,
    [from, to]
  );

  if (!friendship.rows.length) {
    return { success: false, reason: "not_friends" };
  }

  return transaction(async (client) => {
    const result = await client.query(
      `INSERT INTO private_messages (sender_id, receiver_id, message)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [from, to, body]
    );
   await client.query(
      `INSERT INTO notifications (player_id, type, title, body, data)
       VALUES ($1, 'private_message', 'Yangi xabar',
               'Sizga yangi shaxsiy xabar keldi.',
               jsonb_build_object('from', $2))`,
      [to, from]
    );

    return { success: true, message: result.rows[0] };
  });
}

async function getPrivateMessages(playerId, otherPlayerId, limit = 50) {
  const id = requireId(playerId);
  const other = requireId(otherPlayerId);
  const safeLimit = safeNumber(limit, 1, 100);

  const result = await pool.query(
    `SELECT *
     FROM (
       SELECT * FROM private_messages
       WHERE (sender_id = $1 AND receiver_id = $2)
          OR (sender_id = $2 AND receiver_id = $1)
       ORDER BY created_at DESC
       LIMIT $3
     ) messages
     ORDER BY created_at ASC`,
    [id, other, safeLimit]
  );

  await pool.query(
    `UPDATE private_messages
     SET read_at = NOW()
     WHERE sender_id = $1 AND receiver_id = $2 AND read_at IS NULL`,
    [other, id]
  );

  return result.rows;
} 
// ============================================================
// GLOBAL CHAT
// ============================================================

async function sendGlobalMessage(playerId, message) {
  const id = requireId(playerId);
  const body = safeText(message, 500);

  if (!body) throw new Error("Xabar bo'sh bo'lmasligi kerak.");

  const result = await pool.query(
    `INSERT INTO global_messages (player_id, message)
     VALUES ($1, $2)
     RETURNING id, player_id, message, created_at`,
    [id, body]
  );

  return result.rows[0];
}

async function getGlobalMessages(limit = 50, beforeId = null) {
  const safeLimit = safeNumber(limit, 1, 100);
  const cursor = beforeId ? safeNumber(beforeId, 1) : null;

  const result = await pool.query(
    `SELECT
       m.id, m.player_id, m.message, m.created_at,
       p.nickname, p.username, p.avatar, p.selected_frame
     FROM global_messages m
     JOIN players p ON p.id = m.player_id
     WHERE ($1::bigint IS NULL OR m.id < $1)
     ORDER BY m.id DESC
     LIMIT $2`,
    [cursor, safeLimit]
  );

  return result.rows.reverse();
}
// ============================================================
// ROOM CHAT
// ============================================================

async function sendRoomMessage(roomId, playerId, message) {
  const room = safeText(roomId, 100);
  const id = requireId(playerId);
  const body = safeText(message, 500);

  if (!room || !body) throw new Error("Xabar yoki xona ID noto'g'ri.");

  const result = await pool.query(
    `INSERT INTO room_messages (room_id, player_id, message)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [room, id, body]
  );

  return result.rows[0];
}

async function getRoomMessages(roomId, limit = 50) {
  const room = safeText(roomId, 100);
  const safeLimit = safeNumber(limit, 1, 100);
  const result = await pool.query(
    `SELECT
       m.id, m.room_id, m.player_id, m.message, m.created_at,
       p.nickname, p.avatar
     FROM room_messages m
     JOIN players p ON p.id = m.player_id
     WHERE m.room_id = $1
     ORDER BY m.id DESC
     LIMIT $2`,
    [room, safeLimit]
  );

  return result.rows.reverse();
}
// ============================================================
// PLAYER SETTINGS
// ============================================================

async function getSettings(playerId) {
  const id = requireId(playerId);

  const result = await pool.query(
    `SELECT * FROM player_settings WHERE player_id = $1`,
    [id]
  );

  return result.rows[0] || null;
}
async function updateSettings(playerId, settings) {
  const id = requireId(playerId);
  const current = await getSettings(id);

  if (!current) {
    await pool.query(
      `INSERT INTO player_settings (player_id)
       VALUES ($1) ON CONFLICT DO NOTHING`,
      [id]
    );
  }

  const numberFields = [
    "joystick_x", "joystick_y", "boost_x", "boost_y",
    "music_volume", "sound_volume"
  ];

  const integerFields = ["joystick_size", "boost_size"];
  const booleanFields = ["music_enabled", "sound_enabled"];

  const values = { ...settings };

  for (const field of numberFields) {
    if (values[field] !== undefined) {
      const n = Number(values[field]);
      if (!Number.isFinite(n)) throw new Error(`${field} noto'g'ri.`);
      if (field.includes("volume") && (n < 0 || n > 1)) {
        throw new Error("Ovoz balandligi 0 va 1 orasida bo'lishi kerak.");
      }
      if (field.endsWith("_x") || field.endsWith("_y")) {
        if (n < 0 || n > 1) throw new Error("Tugma joylashuvi noto'g'ri.");
      }
      values[field] = n;
    }
  }
  for (const field of integerFields) {
    if (values[field] !== undefined) {
      values[field] = safeNumber(values[field], 50, 250);
    }
  }

  for (const field of booleanFields) {
    if (values[field] !== undefined && typeof values[field] !== "boolean") {
      throw new Error(`${field} boolean bo'lishi kerak.`);
    }
  }

  const allowed = [...numberFields, ...integerFields, ...booleanFields];
  const fields = allowed.filter((field) => values[field] !== undefined);

  if (!fields.length) return getSettings(id);

  const assignments = fields.map(
    (field, index) => `${field} = $${index + 2}`
  );

  const params = [id, ...fields.map((field) => values[field])];

  const result = await pool.query(
    `UPDATE player_settings
     SET ${assignments.join(", ")}, updated_at = NOW()
     WHERE player_id = $1
     RETURNING *`,
    params
  );

  return result.rows[0] || null;
}
// ============================================================
// NOTIFICATIONS
// ============================================================

async function createNotification(playerId, type, title, body = "", data = {}) {
  const id = requireId(playerId);

  const result = await pool.query(
    `INSERT INTO notifications
      (player_id, type, title, body, data)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING *`,
    [
      id,
      safeText(type, 60),
      safeText(title, 150),
      safeText(body, 500),
      JSON.stringify(data || {})
    ]
  );

  return result.rows[0];
}

async function getNotifications(playerId, limit = 50) {
  const id = requireId(playerId);
  const safeLimit = safeNumber(limit, 1, 100);

  const result = await pool.query(
    `SELECT * FROM notifications
     WHERE player_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [id, safeLimit]
  );
  async function markNotificationRead(playerId, notificationId) {
  const id = requireId(playerId);
  const notification = safeNumber(notificationId, 1);

  const result = await pool.query(
    `UPDATE notifications
     SET is_read = TRUE
     WHERE id = $1 AND player_id = $2
     RETURNING id`,
    [notification, id]
  );

  return result.rowCount > 0;
}

async function markAllNotificationsRead(playerId) {
  const id = requireId(playerId);

  const result = await pool.query(
    `UPDATE notifications
     SET is_read = TRUE
     WHERE player_id = $1 AND is_read = FALSE`,
    [id]
  );

  return result.rowCount;
}
  // ============================================================
// ROOM INVITES
// ============================================================

async function createRoomInvite(senderId, receiverId, roomId) {
  const from = requireId(senderId);
  const to = requireId(receiverId);
  const room = safeText(roomId, 100);

  if (from === to) throw new Error("O'zingizga taklif yubora olmaysiz.");

  const friends = await pool.query(
    `SELECT 1 FROM friendships
     WHERE status = 'accepted'
       AND (
         (requester_id = $1 AND addressee_id = $2)
         OR (requester_id = $2 AND addressee_id = $1)
       )`,
    [from, to]
  );

  if (!friends.rows.length) {
    return { success: false, reason: "not_friends" };
  }

  return transaction(async (client) => {
    const result = await client.query(
      `INSERT INTO room_invites (sender_id, receiver_id, room_id)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [from, to, room]
    );

    await client.query(
      `INSERT INTO notifications (player_id, type, title, body, data)
       VALUES ($1, 'room_invite', 'Xona taklifi',
               'Do''stingiz sizni o''yinga taklif qildi.',
               jsonb_build_object('from', $2, 'room_id', $3))`,
      [to, from, room]
    );

    return { success: true, invite: result.rows[0] };
  });
}
  async function respondRoomInvite(playerId, inviteId, accept) {
  const id = requireId(playerId);
  const invite = safeNumber(inviteId, 1);

  const result = await pool.query(
    `UPDATE room_invites
     SET status = $3
     WHERE id = $1 AND receiver_id = $2 AND status = 'pending'
     RETURNING *`,
    [invite, id, accept ? "accepted" : "rejected"]
  );

  if (!result.rows.length) return null;
  return result.rows[0];
}

// ============================================================
// OWNER UTILITIES
// ============================================================

async function getPlayerByUsername(username) {
  const user = normalizeUsername(username);

  const result = await pool.query(
    `SELECT * FROM players
     WHERE LOWER(REPLACE(username, '@', '')) = $1
     LIMIT 1`,
    [user]
  );

  return result.rows[0] || null;
}

async function ownerSetCurrency(playerId, currency, amount) {
  const id = requireId(playerId);
  const value = safeNumber(amount);
  const column = currency === "coins"
    ? "coins"
    : currency === "diamonds"
      ? "diamonds"
      : null;
  if (!column) throw new Error("Valyuta turi noto'g'ri.");

  const result = await pool.query(
    `UPDATE players
     SET ${column} = $2, updated_at = NOW()
     WHERE id = $1
     RETURNING ${column}`,
    [id, value]
  );

  return result.rows[0] || null;
} 
// ============================================================
// DATABASE CLOSE
// ============================================================

async function closeDatabase() {
  await pool.end();
}

// ============================================================
// EXPORTS
// ============================================================

module.exports = {
  pool,
  initDatabase,
  closeDatabase,

  isOwner,
  getPlayer,
  getProfile,
  getPublicProfile,
  getPlayerByUsername,

  addCoins,
  spendCoins,
  addDiamonds,
  spendDiamonds,
  getCurrencyHistory
   addXP,
  calculateLevel,

  recordGame,
  getGameHistory,

  updateNickname,
  updateAvatar,

  unlockSkin,
  getSkins,
  selectSkin,

  unlockFrame,
  getFrames,
  selectFrame,

  unlockAchievement,
  getAchievements,

  saveShopItem,
  getShopItems,
  purchaseShopItem,
  
  getTopPlayers,

  sendFriendRequest,
  respondFriendRequest,
  getFriends,
  getFriendRequests,
  removeFriend,

  sendPrivateMessage,
  getPrivateMessages,

  sendGlobalMessage,
  getGlobalMessages,

  sendRoomMessage,
  getRoomMessages,

  getSettings,
  updateSettings,

  createNotification,
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,

  createRoomInvite,
  respondRoomInvite,

  ownerSetCurrency
};
