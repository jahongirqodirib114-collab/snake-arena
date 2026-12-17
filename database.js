
"use strict";

const { Pool } = require("pg");

const OWNER_USERNAME = "dasturchi_qj";

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL Railway sozlamalarida mavjud emas."
  );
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

pool.on("error", error => {
  console.error("PostgreSQL xatosi:", error);
});

// ==================================================
// HELPERS
// ==================================================

function safeText(value, maxLength = 500) {
  return String(value ?? "")
    .trim()
    .slice(0, maxLength);
}

function normalizeUsername(username) {
  return safeText(username, 64)
    .replace(/^@/, "")
    .toLowerCase();
}

function isOwner(player) {
  return normalizeUsername(player?.username) === OWNER_USERNAME;
}

function requireId(id) {
  const value = String(id ?? "").trim();

  if (!/^\d+$/.test(value)) {
    throw new Error("Telegram ID noto‘g‘ri.");
  }

  return value;
}

function safeNumber(
  value,
  min = 0,
  max = Number.MAX_SAFE_INTEGER
) {
  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number < min ||
    number > max
  ) {
    throw new Error("Raqam qiymati noto‘g‘ri.");
  }

  return number;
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

async function addHistory(
  client,
  playerId,
  currency,
  amount,
  reason
) {
  await client.query(
    `INSERT INTO currency_history
      (player_id, currency, amount, reason)
     VALUES ($1, $2, $3, $4)`,
    [
      playerId,
      currency,
      amount,
      safeText(reason, 120)
    ]
  );
}

// ==================================================
// DATABASE INITIALIZATION
// ==================================================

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

      coins BIGINT NOT NULL DEFAULT 0,
      diamonds BIGINT NOT NULL DEFAULT 0,

      xp BIGINT NOT NULL DEFAULT 0,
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
      player_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      skin_id TEXT NOT NULL,
      unlocked_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (player_id, skin_id)
    );

    CREATE TABLE IF NOT EXISTS player_frames (
      player_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      frame_id TEXT NOT NULL,
      unlocked_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (player_id, frame_id)
    );

    CREATE TABLE IF NOT EXISTS player_achievements (
      player_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      achievement_id TEXT NOT NULL,
      unlocked_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (player_id, achievement_id)
    );

    CREATE TABLE IF NOT EXISTS currency_history (
      id BIGSERIAL PRIMARY KEY,
      player_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      currency TEXT NOT NULL,
      amount BIGINT NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS game_results (
      id BIGSERIAL PRIMARY KEY,
      player_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      room_id TEXT NOT NULL DEFAULT '',
      placement INTEGER NOT NULL DEFAULT 0,
      score BIGINT NOT NULL DEFAULT 0,
      snake_length BIGINT NOT NULL DEFAULT 0,
      coins_earned BIGINT NOT NULL DEFAULT 0,
      diamonds_earned BIGINT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS shop_items (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      item_type TEXT NOT NULL,
      currency TEXT NOT NULL,
      price BIGINT NOT NULL DEFAULT 0,
      image_url TEXT NOT NULL DEFAULT '',
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS friendships (
      id BIGSERIAL PRIMARY KEY,
      requester_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      addressee_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (requester_id, addressee_id)
    );

    CREATE TABLE IF NOT EXISTS private_messages (
      id BIGSERIAL PRIMARY KEY,
      sender_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      receiver_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      read_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS global_messages (
      id BIGSERIAL PRIMARY KEY,
      player_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS room_messages (
      id BIGSERIAL PRIMARY KEY,
      room_id TEXT NOT NULL,
      player_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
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

      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id BIGSERIAL PRIMARY KEY,
      player_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS room_invites (
      id BIGSERIAL PRIMARY KEY,
      sender_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      receiver_id BIGINT REFERENCES players(id) ON DELETE CASCADE,
      room_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_players_score
      ON players(score DESC);

    CREATE INDEX IF NOT EXISTS idx_game_results_player
      ON game_results(player_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_global_messages_date
      ON global_messages(created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_notifications_player
      ON notifications(player_id, created_at DESC);
  `);

  console.log("Snake Arena: PostgreSQL tayyor.");
}

// ==================================================
// CREATE OR UPDATE PLAYER
// ==================================================

async function getPlayer(id, username = "", profile = {}) {
  const playerId = requireId(id);

  const result = await pool.query(
    `INSERT INTO players (
      id,
      username,
      first_name,
      last_name,
      telegram_photo,
      nickname
    )
    VALUES ($1, $2, $3, $4, $5, $6)

    ON CONFLICT (id)
    DO UPDATE SET
      username = CASE
        WHEN EXCLUDED.username <> ''
        THEN EXCLUDED.username
        ELSE players.username
      END,

      first_name = CASE
        WHEN EXCLUDED.first_name <> ''
        THEN EXCLUDED.first_name
        ELSE players.first_name
      END,

      last_name = CASE
        WHEN EXCLUDED.last_name <> ''
        THEN EXCLUDED.last_name
        ELSE players.last_name
      END,

      telegram_photo = CASE
        WHEN EXCLUDED.telegram_photo <> ''
        THEN EXCLUDED.telegram_photo
        ELSE players.telegram_photo
      END,

      updated_at = NOW()

    RETURNING *`,
    [
      playerId,
      safeText(username, 64),
      safeText(profile.first_name, 100),
      safeText(profile.last_name, 100),
      safeText(profile.photo_url, 1000),
      safeText(
        profile.first_name || username || "O‘yinchi",
        100
      )
    ]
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

// ==================================================
// PLAYER PROFILE
// ==================================================

async function getProfile(id) {
  const playerId = requireId(id);

  const result = await pool.query(
    "SELECT * FROM players WHERE id = $1",
    [playerId]
  );

  if (!result.rows[0]) return null;

  const player = result.rows[0];

  const [skins, frames, achievements, settings] =
    await Promise.all([
      getSkins(playerId),
      getFrames(playerId),
      getAchievements(playerId),
      getSettings(playerId)
    ]);

  return {
    ...player,
    isOwner: isOwner(player),
    coins: isOwner(player) ? "UNLIMITED" : Number(player.coins),
    diamonds: isOwner(player) ? "UNLIMITED" : Number(player.diamonds),
    xp: Number(player.xp),
    level: Number(player.level),
    games: Number(player.games),
    wins: Number(player.wins),
    score: Number(player.score),
    best_length: Number(player.best_length),
    skins,
    frames,
    achievements,
    settings
  };
}

async function getPublicProfile(id) {
  const playerId = requireId(id);

  const result = await pool.query(
    `SELECT id, username, first_name, last_name,
      nickname, avatar, telegram_photo, level, xp,
      games, wins, score, best_length,
      selected_skin, selected_frame, created_at
     FROM players
     WHERE id = $1`,
    [playerId]
  );

  if (!result.rows[0]) return null;

  const player = result.rows[0];

  const [frames, achievements] = await Promise.all([
    getFrames(playerId),
    getAchievements(playerId)
  ]);

  return {
    ...player,
    frames,
    achievements
  };
}

// ==================================================
// COINS
// ==================================================

async function addCoins(id, amount, reason = "game_reward") {
  const playerId = requireId(id);
  const value = safeNumber(amount, 1);

  return transaction(async client => {
    const player = await client.query(
      "SELECT * FROM players WHERE id = $1 FOR UPDATE",
      [playerId]
    );

    if (!player.rows[0]) {
      throw new Error("O‘yinchi topilmadi.");
    }

    if (isOwner(player.rows[0])) {
      return {
        owner: true,
        balance: "UNLIMITED"
      };
    }

    const result = await client.query(
      `UPDATE players
       SET coins = coins + $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING coins`,
      [playerId, value]
    );

    await addHistory(
      client,
      playerId,
      "coins",
      value,
      reason
    );

    return {
      balance: Number(result.rows[0].coins)
    };
  });
}

async function spendCoins(id, amount, reason = "shop_purchase") {
  const playerId = requireId(id);
  const value = safeNumber(amount, 1);

  return transaction(async client => {
    const player = await client.query(
      "SELECT * FROM players WHERE id = $1 FOR UPDATE",
      [playerId]
    );

    if (!player.rows[0]) {
      throw new Error("O‘yinchi topilmadi.");
    }

    if (isOwner(player.rows[0])) {
      return {
        owner: true,
        balance: "UNLIMITED"
      };
    }

    const result = await client.query(
      `UPDATE players
       SET coins = coins - $2,
           updated_at = NOW()
       WHERE id = $1 AND coins >= $2
       RETURNING coins`,
      [playerId, value]
    );

    if (!result.rows[0]) {
      throw new Error("Koin yetarli emas.");
    }

    await addHistory(
      client,
      playerId,
      "coins",
      -value,
      reason
    );

    return {
      balance: Number(result.rows[0].coins)
    };
  });
}

// ==================================================
// DIAMONDS
// ==================================================

async function addDiamonds(
  id,
  amount,
  reason = "game_reward"
) {
  const playerId = requireId(id);
  const value = safeNumber(amount, 1);

  return transaction(async client => {
    const player = await client.query(
      "SELECT * FROM players WHERE id = $1 FOR UPDATE",
      [playerId]
    );

    if (!player.rows[0]) {
      throw new Error("O‘yinchi topilmadi.");
    }

    if (isOwner(player.rows[0])) {
      return {
        owner: true,
        balance: "UNLIMITED"
      };
    }

    const result = await client.query(
      `UPDATE players
       SET diamonds = diamonds + $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING diamonds`,
      [playerId, value]
    );

    await addHistory(
      client,
      playerId,
      "diamonds",
      value,
      reason
    );

    return {
      balance: Number(result.rows[0].diamonds)
    };
  });
}

async function spendDiamonds(
  id,
  amount,
  reason = "shop_purchase"
) {
  const playerId = requireId(id);
  const value = safeNumber(amount, 1);

  return transaction(async client => {
    const player = await client.query(
      "SELECT * FROM players WHERE id = $1 FOR UPDATE",
      [playerId]
    );

    if (!player.rows[0]) {
      throw new Error("O‘yinchi topilmadi.");
    }

    if (isOwner(player.rows[0])) {
      return {
        owner: true,
        balance: "UNLIMITED"
      };
    }

    const result = await client.query(
      `UPDATE players
       SET diamonds = diamonds - $2,
           updated_at = NOW()
       WHERE id = $1 AND diamonds >= $2
       RETURNING diamonds`,
      [playerId, value]
    );

    if (!result.rows[0]) {
      throw new Error("Almaz yetarli emas.");
    }

    await addHistory(
      client,
      playerId,
      "diamonds",
      -value,
      reason
    );

    return {
      balance: Number(result.rows[0].diamonds)
    };
  });
}

// ==================================================
// CURRENCY HISTORY
// ==================================================

async function getCurrencyHistory(id, limit = 50) {
  const playerId = requireId(id);
  const count = safeNumber(limit, 1, 200);

  const result = await pool.query(
    `SELECT *
     FROM currency_history
     WHERE player_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [playerId, count]
  );

  return result.rows;
}

// ==================================================
// XP AND LEVEL
// ==================================================

function calculateLevel(xp) {
  const value = Math.max(0, Number(xp) || 0);

  return Math.floor(Math.sqrt(value / 100)) + 1;
}

async function addXP(id, amount) {
  const playerId = requireId(id);
  const value = safeNumber(amount, 1);

  const result = await pool.query(
    `UPDATE players
     SET xp = xp + $2,
         level = FLOOR(
           SQRT((xp + $2)::numeric / 100)
         ) + 1,
         updated_at = NOW()
     WHERE id = $1
     RETURNING xp, level`,
    [playerId, value]
  );

  if (!result.rows[0]) {
    throw new Error("O‘yinchi topilmadi.");
  }

  return {
    xp: Number(result.rows[0].xp),
    level: Number(result.rows[0].level)
  };
}

// ==================================================
// GAME RESULTS
// ==================================================

async function recordGame(
  id,
  won,
  score,
  length = 0,
  details = {}
) {
  const playerId = requireId(id);

  const gameScore = safeNumber(score);
  const snakeLength = safeNumber(length);
  const placement = safeNumber(details.placement || 0);

  const coinsEarned = safeNumber(
    details.coinsEarned || 0
  );

  const diamondsEarned = safeNumber(
    details.diamondsEarned || 0
  );

  const roomId = safeText(details.roomId || "", 100);

  return transaction(async client => {
    const player = await client.query(
      "SELECT * FROM players WHERE id = $1 FOR UPDATE",
      [playerId]
    );

    if (!player.rows[0]) {
      throw new Error("O‘yinchi topilmadi.");
    }

    await client.query(
      `UPDATE players
       SET games = games + 1,
           wins = wins + $2,
           score = score + $3,
           best_length = GREATEST(best_length, $4),
           updated_at = NOW()
       WHERE id = $1`,
      [
        playerId,
        won ? 1 : 0,
        gameScore,
        snakeLength
      ]
    );

    await client.query(
      `INSERT INTO game_results (
        player_id,
        room_id,
        placement,
        score,
        snake_length,
        coins_earned,
        diamonds_earned
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        playerId,
        roomId,
        placement,
        gameScore,
        snakeLength,
        coinsEarned,
        diamondsEarned
      ]
    );

    return {
      success: true,
      placement,
      score: gameScore,
      length: snakeLength
    };
  });
}

async function getGameHistory(id, limit = 30) {
  const playerId = requireId(id);
  const count = safeNumber(limit, 1, 200);

  const result = await pool.query(
    `SELECT *
     FROM game_results
     WHERE player_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [playerId, count]
  );

  return result.rows;
}

// ==================================================
// NICKNAME AND AVATAR
// ==================================================

async function updateNickname(id, nickname) {
  const playerId = requireId(id);
  const name = safeText(nickname, 24);

  if (name.length < 3) {
    throw new Error("Nickname kamida 3 ta belgidan iborat bo‘lsin.");
  }

  const result = await pool.query(
    `UPDATE players
     SET nickname = $2,
         updated_at = NOW()
     WHERE id = $1
     RETURNING nickname`,
    [playerId, name]
  );

  if (!result.rows[0]) {
    throw new Error("O‘yinchi topilmadi.");
  }

  return result.rows[0];
}

async function updateAvatar(id, avatar) {
  const playerId = requireId(id);
  const value = safeText(avatar, 1000);

  const result = await pool.query(
    `UPDATE players
     SET avatar = $2,
         updated_at = NOW()
     WHERE id = $1
     RETURNING avatar`,
    [playerId, value]
  );

  if (!result.rows[0]) {
    throw new Error("O‘yinchi topilmadi.");
  }

  return result.rows[0];
}

// ==================================================
// SKINS
// ==================================================

async function unlockSkin(id, skinId) {
  const playerId = requireId(id);
  const item = safeText(skinId, 80);

  await pool.query(
    `INSERT INTO player_skins (player_id, skin_id)
     VALUES ($1, $2)
     ON CONFLICT DO NOTHING`,
    [playerId, item]
  );

  return getSkins(playerId);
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
  const item = safeText(skinId, 80);

  const result = await pool.query(
    `UPDATE players
     SET selected_skin = $2,
         updated_at = NOW()
     WHERE id = $1
       AND EXISTS (
         SELECT 1 FROM player_skins
         WHERE player_id = $1 AND skin_id = $2
       )
     RETURNING selected_skin`,
    [playerId, item]
  );

  if (!result.rows[0]) {
    throw new Error("Bu skin sizda ochilmagan.");
  }

  return result.rows[0];
}

// ==================================================
// FRAMES
// ==================================================

async function unlockFrame(id, frameId) {
  const playerId = requireId(id);
  const item = safeText(frameId, 80);

  await pool.query(
    `INSERT INTO player_frames (player_id, frame_id)
     VALUES ($1, $2)
     ON CONFLICT DO NOTHING`,
    [playerId, item]
  );

  return getFrames(playerId);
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
  const item = safeText(frameId, 80);

  const result = await pool.query(
    `UPDATE players
     SET selected_frame = $2,
         updated_at = NOW()
     WHERE id = $1
       AND EXISTS (
         SELECT 1 FROM player_frames
         WHERE player_id = $1 AND frame_id = $2
       )
     RETURNING selected_frame`,
    [playerId, item]
  );

  if (!result.rows[0]) {
    throw new Error("Bu ramka sizda ochilmagan.");
  }

  return result.rows[0];
}

// ==================================================
// ACHIEVEMENTS
// ==================================================

async function unlockAchievement(id, achievementId) {
  const playerId = requireId(id);
  const item = safeText(achievementId, 100);

  await pool.query(
    `INSERT INTO player_achievements
      (player_id, achievement_id)
     VALUES ($1, $2)
     ON CONFLICT DO NOTHING`,
    [playerId, item]
  );

  return getAchievements(playerId);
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

// ==================================================
// SHOP
// ==================================================

async function saveShopItem(item) {
  if (!item?.id || !item?.name) {
    throw new Error("Do‘kon mahsuloti ma’lumoti noto‘g‘ri.");
  }

  const id = safeText(item.id, 80);
  const name = safeText(item.name, 100);
  const description = safeText(item.description || "", 500);
  const type = safeText(item.item_type || item.type, 20);
  const currency = safeText(item.currency, 20);
  const price = safeNumber(item.price);
  const image = safeText(item.image_url || "", 1000);

  if (!["skin", "frame"].includes(type)) {
    throw new Error("Mahsulot turi noto‘g‘ri.");
  }

  if (!["coins", "diamonds"].includes(currency)) {
    throw new Error("Valyuta turi noto‘g‘ri.");
  }

  const result = await pool.query(
    `INSERT INTO shop_items (
      id, name, description, item_type,
      currency, price, image_url
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7)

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
    throw new Error("Mahsulot turi noto‘g‘ri.");
  }

  const result = type
    ? await pool.query(
        `SELECT * FROM shop_items
         WHERE active = TRUE AND item_type = $1
         ORDER BY price`,
        [type]
      )
    : await pool.query(
        `SELECT * FROM shop_items
         WHERE active = TRUE
         ORDER BY item_type, price`
      );

  return result.rows;
}

async function purchaseShopItem(playerId, itemId) {
  const id = requireId(playerId);
  const productId = safeText(itemId, 80);

  return transaction(async client => {
    const playerResult = await client.query(
      "SELECT * FROM players WHERE id = $1 FOR UPDATE",
      [id]
    );

    const player = playerResult.rows[0];

    if (!player) {
      throw new Error("O‘yinchi topilmadi.");
    }

    const itemResult = await client.query(
      `SELECT * FROM shop_items
       WHERE id = $1 AND active = TRUE`,
      [productId]
    );

    const item = itemResult.rows[0];

    if (!item) {
      throw new Error("Mahsulot topilmadi.");
    }

    if (!["skin", "frame"].includes(item.item_type)) {
      throw new Error("Mahsulot turi noto‘g‘ri.");
    }

    if (!["coins", "diamonds"].includes(item.currency)) {
      throw new Error("Mahsulot valyutasi noto‘g‘ri.");
    }

    const table = item.item_type === "skin"
      ? "player_skins"
      : "player_frames";

    const column = item.item_type === "skin"
      ? "skin_id"
      : "frame_id";

    const owned = await client.query(
      `SELECT 1 FROM ${table}
       WHERE player_id = $1 AND ${column} = $2`,
      [id, productId]
    );

    if (owned.rows.length) {
      throw new Error("Bu mahsulot sizda mavjud.");
    }

    if (!isOwner(player)) {
      const balanceColumn = item.currency === "coins"
        ? "coins"
        : "diamonds";

      const payment = await client.query(
        `UPDATE players
         SET ${balanceColumn} = ${balanceColumn} - $2,
             updated_at = NOW()
         WHERE id = $1 AND ${balanceColumn} >= $2
         RETURNING ${balanceColumn}`,
        [id, item.price]
      );

      if (!payment.rows[0]) {
        throw new Error(
          item.currency === "coins"
            ? "Koin yetarli emas."
            : "Almaz yetarli emas."
        );
      }

      await addHistory(
        client,
        id,
        item.currency,
        -Number(item.price),
        "shop_purchase:" + productId
      );
    }

    await client.query(
      `INSERT INTO ${table} (player_id, ${column})
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [id, productId]
    );

    return {
      success: true,
      item,
      owner: isOwner(player)
    };
  });
}

// ==================================================
// GLOBAL LEADERBOARD
// ==================================================

async function getTopPlayers(limit = 100) {
  const count = safeNumber(limit, 1, 500);

  const result = await pool.query(
    `SELECT id, username, nickname, avatar,
      level, xp, games, wins, score, best_length
     FROM players
     WHERE LOWER(REPLACE(username, '@', '')) <> $1
     ORDER BY wins DESC, score DESC, level DESC
     LIMIT $2`,
    [OWNER_USERNAME, count]
  );

  return result.rows;
}

// ==================================================
// FRIENDS
// ==================================================

async function sendFriendRequest(requesterId, addresseeId) {
  const from = requireId(requesterId);
  const to = requireId(addresseeId);

  if (from === to) {
    throw new Error("O‘zingizga so‘rov yubora olmaysiz.");
  }

  const result = await pool.query(
    `INSERT INTO friendships (requester_id, addressee_id)
     VALUES ($1, $2)
     ON CONFLICT (requester_id, addressee_id)
     DO UPDATE SET
       status = 'pending',
       updated_at = NOW()
     WHERE friendships.status <> 'accepted'
     RETURNING *`,
    [from, to]
  );

  if (!result.rows[0]) {
    throw new Error("Bu foydalanuvchi bilan allaqachon do‘stsiz.");
  }

  return result.rows[0];
}

async function respondFriendRequest(playerId, friendshipId, accept) {
  const id = requireId(playerId);
  const requestId = safeNumber(friendshipId, 1);

  const result = await pool.query(
    `UPDATE friendships
     SET status = $3,
         updated_at = NOW()
     WHERE id = $1
       AND addressee_id = $2
       AND status = 'pending'
     RETURNING *`,
    [requestId, id, accept ? "accepted" : "rejected"]
  );

  if (!result.rows[0]) {
    throw new Error("Do‘stlik so‘rovi topilmadi.");
  }

  return result.rows[0];
}

async function getFriends(playerId) {
  const id = requireId(playerId);

  const result = await pool.query(
    `SELECT p.id, p.username, p.nickname,
       p.avatar, p.level, p.wins
     FROM friendships f
     JOIN players p ON p.id =
       CASE
         WHEN f.requester_id = $1
         THEN f.addressee_id
         ELSE f.requester_id
       END
     WHERE (
       f.requester_id = $1 OR f.addressee_id = $1
     )
     AND f.status = 'accepted'
     ORDER BY p.nickname`,
    [id]
  );

  return result.rows;
}

async function getFriendRequests(playerId) {
  const id = requireId(playerId);

  const result = await pool.query(
    `SELECT f.*, p.username, p.nickname, p.avatar
     FROM friendships f
     JOIN players p ON p.id = f.requester_id
     WHERE f.addressee_id = $1
       AND f.status = 'pending'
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
         OR
         (requester_id = $2 AND addressee_id = $1)
       )
     RETURNING id`,
    [id, other]
  );

  return {
    removed: result.rowCount > 0
  };
}

// ==================================================
// PRIVATE MESSAGES
// ==================================================

async function sendPrivateMessage(senderId, receiverId, message) {
  const from = requireId(senderId);
  const to = requireId(receiverId);
  const body = safeText(message, 1000);

  if (from === to) {
    throw new Error("O‘zingizga xabar yubora olmaysiz.");
  }

  if (!body) {
    throw new Error("Xabar bo‘sh.");
  }

  const result = await pool.query(
    `INSERT INTO private_messages
      (sender_id, receiver_id, message)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [from, to, body]
  );

  return result.rows[0];
}

async function getPrivateMessages(playerId, otherPlayerId, limit = 50) {
  const id = requireId(playerId);
  const other = requireId(otherPlayerId);
  const count = safeNumber(limit, 1, 200);

  const result = await pool.query(
    `SELECT * FROM private_messages
     WHERE (
       sender_id = $1 AND receiver_id = $2
     ) OR (
       sender_id = $2 AND receiver_id = $1
     )
     ORDER BY created_at DESC
     LIMIT $3`,
    [id, other, count]
  );

  return result.rows.reverse();
}

// ==================================================
// GLOBAL CHAT
// ==================================================

async function sendGlobalMessage(playerId, message) {
  const id = requireId(playerId);
  const body = safeText(message, 1000);

  if (!body) {
    throw new Error("Xabar bo‘sh.");
  }

  const result = await pool.query(
    `INSERT INTO global_messages (player_id, message)
     VALUES ($1, $2)
     RETURNING *`,
    [id, body]
  );

  return result.rows[0];
}

async function getGlobalMessages(limit = 50, beforeId = null) {
  const count = safeNumber(limit, 1, 200);

  const result = beforeId
    ? await pool.query(
        `SELECT m.*, p.username, p.nickname, p.avatar
         FROM global_messages m
         JOIN players p ON p.id = m.player_id
         WHERE m.id < $1
         ORDER BY m.id DESC
         LIMIT $2`,
        [safeNumber(beforeId, 1), count]
      )
    : await pool.query(
        `SELECT m.*, p.username, p.nickname, p.avatar
         FROM global_messages m
         JOIN players p ON p.id = m.player_id
         ORDER BY m.id DESC
         LIMIT $1`,
        [count]
      );

  return result.rows.reverse();
}

// ==================================================
// ROOM CHAT
// ==================================================

async function sendRoomMessage(roomId, playerId, message) {
  const room = safeText(roomId, 100);
  const id = requireId(playerId);
  const body = safeText(message, 1000);

  if (!room || !body) {
    throw new Error("Xona yoki xabar noto‘g‘ri.");
  }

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
  const count = safeNumber(limit, 1, 200);

  const result = await pool.query(
    `SELECT m.*, p.username, p.nickname, p.avatar
     FROM room_messages m
     JOIN players p ON p.id = m.player_id
     WHERE m.room_id = $1
     ORDER BY m.id DESC
     LIMIT $2`,
    [room, count]
  );

  return result.rows.reverse();
}

// ==================================================
// PLAYER SETTINGS
// ==================================================

async function getSettings(playerId) {
  const id = requireId(playerId);

  await pool.query(
    `INSERT INTO player_settings (player_id)
     VALUES ($1)
     ON CONFLICT DO NOTHING`,
    [id]
  );

  const result = await pool.query(
    "SELECT * FROM player_settings WHERE player_id = $1",
    [id]
  );

  return result.rows[0];
}

async function updateSettings(playerId, settings = {}) {
  const id = requireId(playerId);

  const allowed = {
    joystick_x: "number",
    joystick_y: "number",
    joystick_size: "integer",
    boost_x: "number",
    boost_y: "number",
    boost_size: "integer",
    music_enabled: "boolean",
    music_volume: "number",
    sound_enabled: "boolean",
    sound_volume: "number"
  };

  const fields = [];
  const values = [id];
  let index = 2;

  for (const [key, type] of Object.entries(allowed)) {
    if (settings[key] === undefined) continue;

    let value = settings[key];

    if (type === "boolean") {
      if (typeof value !== "boolean") {
        throw new Error("Sozlama qiymati noto‘g‘ri.");
      }
    } else {
      value = Number(value);

      if (!Number.isFinite(value)) {
        throw new Error("Sozlama qiymati noto‘g‘ri.");
      }

      if (
        key.endsWith("_volume") &&
        (value < 0 || value > 1)
      ) {
        throw new Error("Ovoz balandligi 0 dan 1 gacha bo‘lsin.");
      }

      if (
        key.endsWith("_size") &&
        (value < 40 || value > 250)
      ) {
        throw new Error("Tugma o‘lchami 40 dan 250 gacha bo‘lsin.");
      }

      if (
        ["joystick_x", "joystick_y", "boost_x", "boost_y"].includes(key) &&
        (value < 0 || value > 1)
      ) {
        throw new Error("Tugma joylashuvi 0 dan 1 gacha bo‘lsin.");
      }

      if (type === "integer" && !Number.isInteger(value)) {
        throw new Error("Tugma o‘lchami butun son bo‘lishi kerak.");
      }
    }

    fields.push(`${key} = $${index}`);
    values.push(value);
    index++;
  }

  if (!fields.length) {
    return getSettings(id);
  }

  fields.push("updated_at = NOW()");

  await pool.query(
    `INSERT INTO player_settings (player_id)
     VALUES ($1)
     ON CONFLICT DO NOTHING`,
    [id]
  );

  await pool.query(
    `UPDATE player_settings
     SET ${fields.join(", ")}
     WHERE player_id = $1`,
    values
  );

  return getSettings(id);
}

// ==================================================
// NOTIFICATIONS
// ==================================================

async function createNotification(
  playerId,
  type,
  title,
  body = "",
  data = {}
) {
  const id = requireId(playerId);

  const result = await pool.query(
    `INSERT INTO notifications
      (player_id, type, title, body, data)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [
      id,
      safeText(type, 50),
      safeText(title, 150),
      safeText(body, 1000),
      JSON.stringify(data || {})
    ]
  );

  return result.rows[0];
}

async function getNotifications(playerId, limit = 50) {
  const id = requireId(playerId);
  const count = safeNumber(limit, 1, 200);

  const result = await pool.query(
    `SELECT * FROM notifications
     WHERE player_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [id, count]
  );

  return result.rows;
}

async function markNotificationRead(playerId, notificationId) {
  const id = requireId(playerId);
  const notification = safeNumber(notificationId, 1);

  const result = await pool.query(
    `UPDATE notifications
     SET is_read = TRUE
     WHERE id = $1 AND player_id = $2
     RETURNING *`,
    [notification, id]
  );

  return result.rows[0] || null;
}

async function markAllNotificationsRead(playerId) {
  const id = requireId(playerId);

  const result = await pool.query(
    `UPDATE notifications
     SET is_read = TRUE
     WHERE player_id = $1 AND is_read = FALSE`,
    [id]
  );

  return {
    updated: result.rowCount
  };
}

// ==================================================
// ROOM INVITATIONS
// ==================================================

async function createRoomInvite(senderId, receiverId, roomId) {
  const sender = requireId(senderId);
  const receiver = requireId(receiverId);
  const room = safeText(roomId, 100);

  if (sender === receiver) {
    throw new Error("O‘zingizga taklif yubora olmaysiz.");
  }

  if (!room) {
    throw new Error("Xona ID noto‘g‘ri.");
  }

  const result = await pool.query(
    `INSERT INTO room_invites
      (sender_id, receiver_id, room_id)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [sender, receiver, room]
  );

  return result.rows[0];
}

async function respondRoomInvite(playerId, inviteId, accept) {
  const id = requireId(playerId);
  const invitation = safeNumber(inviteId, 1);

  const result = await pool.query(
    `UPDATE room_invites
     SET status = $3
     WHERE id = $1
       AND receiver_id = $2
       AND status = 'pending'
     RETURNING *`,
    [invitation, id, accept ? "accepted" : "rejected"]
  );

  if (!result.rows[0]) {
    throw new Error("Taklifnoma topilmadi yoki eskirgan.");
  }

  return result.rows[0];
}

// ==================================================
// PLAYER LOOKUP
// ==================================================

async function getPlayerByUsername(username) {
  const user = normalizeUsername(username);

  if (!user) return null;

  const result = await pool.query(
    `SELECT * FROM players
     WHERE LOWER(REPLACE(username, '@', '')) = $1
     LIMIT 1`,
    [user]
  );

  return result.rows[0] || null;
}

// ==================================================
// OWNER CURRENCY MANAGEMENT
// ==================================================

async function ownerSetCurrency(playerId, currency, amount) {
  const id = requireId(playerId);
  const value = safeNumber(amount);
  const type = safeText(currency, 20);

  if (!["coins", "diamonds"].includes(type)) {
    throw new Error("Valyuta turi noto‘g‘ri.");
  }

  const result = await pool.query(
    `UPDATE players
     SET ${type} = $2,
         updated_at = NOW()
     WHERE id = $1
     RETURNING id, username, coins, diamonds`,
    [id, value]
  );

 if (!result.rows[0]) {
    throw new Error("O‘yinchi topilmadi.");
  }

  return result.rows[0];
 }
// ==================================================
// CLOSE DATABASE
// ==================================================

async function closeDatabase() {
  await pool.end();
  console.log("PostgreSQL aloqasi yopildi.");
}

// ==================================================
// EXPORTS
// ==================================================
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
  getCurrencyHistory,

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

    
