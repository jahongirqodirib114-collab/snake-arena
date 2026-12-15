
const { Pool } = require("pg");

// =====================================================
// DATABASE CONNECTION
// =====================================================

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes("localhost")
    ? false
    : { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

const OWNER_USERNAME = "dasturchi_qj";

// =====================================================
// DATABASE INITIALIZATION
// =====================================================

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS players (
      id BIGINT PRIMARY KEY,
      username TEXT DEFAULT '',
      nickname TEXT DEFAULT '',
      coins BIGINT NOT NULL DEFAULT 0,
      diamonds BIGINT NOT NULL DEFAULT 0,
      xp BIGINT NOT NULL DEFAULT 0,
      level INTEGER NOT NULL DEFAULT 1,
      games BIGINT NOT NULL DEFAULT 0,
      wins BIGINT NOT NULL DEFAULT 0,
      score BIGINT NOT NULL DEFAULT 0,
      best_length BIGINT NOT NULL DEFAULT 0,
      selected_skin TEXT DEFAULT 'default',
      selected_frame TEXT DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS player_skins (
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      skin_id TEXT NOT NULL,
      unlocked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (player_id, skin_id)
    );

    CREATE TABLE IF NOT EXISTS player_frames (
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      frame_id TEXT NOT NULL,
      unlocked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (player_id, frame_id)
    );

    CREATE TABLE IF NOT EXISTS player_achievements (
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      achievement_id TEXT NOT NULL,
      unlocked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (player_id, achievement_id)
    );

    CREATE TABLE IF NOT EXISTS currency_history (
      id BIGSERIAL PRIMARY KEY,
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      currency TEXT NOT NULL,
      amount BIGINT NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_players_wins
      ON players(wins DESC);

    CREATE INDEX IF NOT EXISTS idx_players_score
      ON players(score DESC);

    CREATE INDEX IF NOT EXISTS idx_currency_history_player
      ON currency_history(player_id);
  `);

  // Eski bazalarda yetishmaydigan ustunlarni qo'shish.
  await pool.query(`
    ALTER TABLE players
      ADD COLUMN IF NOT EXISTS nickname TEXT DEFAULT '',
      ADD COLUMN IF NOT EXISTS diamonds BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS best_length BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS selected_frame TEXT DEFAULT 'default';
  `);

  console.log("Snake Arena database tayyor!");
}

// =====================================================
// OWNER CHECK
// =====================================================

function isOwner(player) {
  return String(player?.username || "")
    .replace(/^@/, "")
    .toLowerCase() === OWNER_USERNAME;
}

// =====================================================
// PLAYER CREATE / GET
// =====================================================

async function getPlayer(id, username = "") {
  const result = await pool.query(
    `INSERT INTO players (id, username, nickname)
     VALUES ($1, $2, $2)
     ON CONFLICT (id)
     DO UPDATE SET
       username = EXCLUDED.username,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [id, username]
  );

  await pool.query(
    `INSERT INTO player_skins (player_id, skin_id)
     VALUES ($1, 'default')
     ON CONFLICT DO NOTHING`,
    [id]
  );

  await pool.query(
    `INSERT INTO player_frames (player_id, frame_id)
     VALUES ($1, 'default')
     ON CONFLICT DO NOTHING`,
    [id]
  );

  return result.rows[0];
}

// =====================================================
// PROFILE
// =====================================================

async function getProfile(id) {
  const result = await pool.query(
    `SELECT
       id,
       username,
       nickname,
       coins,
       diamonds,
       xp,
       level,
       games,
       wins,
       score,
       best_length,
       selected_skin,
       selected_frame,
       created_at
     FROM players
     WHERE id = $1`,
    [id]
  );

  if (!result.rows.length) return null;

  const player = result.rows[0];

  const [skins, frames, achievements] = await Promise.all([
    getSkins(id),
    getFrames(id),
    getAchievements(id)
  ]);

  const owner = isOwner(player);

  return {
    ...player,
    owner,
    coins: owner ? "UNLIMITED" : player.coins,
    diamonds: owner ? "UNLIMITED" : player.diamonds,
    skins,
    frames,
    achievements
  };
}

// =====================================================
// CURRENCY HISTORY
// =====================================================

async function addCurrencyHistory(
  id,
  currency,
  amount,
  reason
) {
  await pool.query(
    `INSERT INTO currency_history
      (player_id, currency, amount, reason)
     VALUES ($1, $2, $3, $4)`,
    [id, currency, amount, reason]
  );
}

// =====================================================
// KOIN
// =====================================================

async function addCoins(id, amount, reason = "game_reward") {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("Koin miqdori noto'g'ri.");
  }

  const playerResult = await pool.query(
    "SELECT username FROM players WHERE id = $1",
    [id]
  );

  if (!playerResult.rows.length) return null;

  if (isOwner(playerResult.rows[0])) {
    return getProfile(id);
  }

  const result = await pool.query(
    `UPDATE players
     SET coins = coins + $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING *`,
    [id, amount]
  );

  await addCurrencyHistory(id, "coins", amount, reason);

  return result.rows[0] || null;
}

async function spendCoins(id, amount, reason = "shop_purchase") {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("Koin miqdori noto'g'ri.");
  }

  const playerResult = await pool.query(
    "SELECT username FROM players WHERE id = $1",
    [id]
  );

  if (!playerResult.rows.length) return null;

  if (isOwner(playerResult.rows[0])) {
    return getProfile(id);
  }

  const result = await pool.query(
    `UPDATE players
     SET coins = coins - $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
       AND coins >= $2
     RETURNING *`,
    [id, amount]
  );

  if (!result.rows.length) return null;

  await addCurrencyHistory(id, "coins", -amount, reason);

  return result.rows[0];
}

// =====================================================
// DIAMONDS
// =====================================================

async function addDiamonds(
  id,
  amount,
  reason = "game_reward"
) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("Olmos miqdori noto'g'ri.");
  }

  const playerResult = await pool.query(
    "SELECT username FROM players WHERE id = $1",
    [id]
  );

  if (!playerResult.rows.length) return null;

  if (isOwner(playerResult.rows[0])) {
    return getProfile(id);
  }

  const result = await pool.query(
    `UPDATE players
     SET diamonds = diamonds + $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING *`,
    [id, amount]
  );

  await addCurrencyHistory(id, "diamonds", amount, reason);

  return result.rows[0] || null;
}

async function spendDiamonds(
  id,
  amount,
  reason = "shop_purchase"
) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("Olmos miqdori noto'g'ri.");
  }

  const playerResult = await pool.query(
    "SELECT username FROM players WHERE id = $1",
    [id]
  );

  if (!playerResult.rows.length) return null;

  if (isOwner(playerResult.rows[0])) {
    return getProfile(id);
  }

  const result = await pool.query(
    `UPDATE players
     SET diamonds = diamonds - $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
       AND diamonds >= $2
     RETURNING *`,
    [id, amount]
  );

  if (!result.rows.length) return null;

  await addCurrencyHistory(id, "diamonds", -amount, reason);

  return result.rows[0];
}

// =====================================================
// XP AND LEVEL
// =====================================================

async function addXP(id, amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("XP miqdori noto'g'ri.");
  }

  const result = await pool.query(
    `UPDATE players
     SET xp = xp + $2,
         level = FLOOR(SQRT((xp + $2) / 100.0)) + 1,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING *`,
    [id, amount]
  );

  return result.rows[0] || null;
}

// =====================================================
// GAME RESULT
// =====================================================

async function recordGame(id, won, score, length = 0) {
  const safeScore = Math.max(0, Math.floor(score || 0));
  const safeLength = Math.max(0, Math.floor(length || 0));

  const result = await pool.query(
    `UPDATE players
     SET games = games + 1,
         wins = wins + $2,
         score = score + $3,
         best_length = GREATEST(best_length, $4),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING *`,
    [id, won ? 1 : 0, safeScore, safeLength]
  );

  return result.rows[0] || null;
}

// =====================================================
// NICKNAME
// =====================================================

async function updateNickname(id, nickname) {
  const value = String(nickname || "").trim().slice(0, 20);

  if (!value) return null;

  const result = await pool.query(
    `UPDATE players
     SET nickname = $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING *`,
    [id, value]
  );

  return result.rows[0] || null;
}

// =====================================================
// SNAKE SKINS
// =====================================================

async function unlockSkin(id, skinId) {
  const result = await pool.query(
    `INSERT INTO player_skins (player_id, skin_id)
     VALUES ($1, $2)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [id, skinId]
  );

  return result.rows[0] || null;
}

async function getSkins(id) {
  const result = await pool.query(
    `SELECT skin_id, unlocked_at
     FROM player_skins
     WHERE player_id = $1
     ORDER BY unlocked_at`,
    [id]
  );

  return result.rows;
}

async function selectSkin(id, skinId) {
  const result = await pool.query(
    `UPDATE players
     SET selected_skin = $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
       AND EXISTS (
         SELECT 1
         FROM player_skins
         WHERE player_id = $1
           AND skin_id = $2
       )
     RETURNING *`,
    [id, skinId]
  );

  return result.rows[0] || null;
}

// =====================================================
// PROFILE FRAMES
// =====================================================

async function unlockFrame(id, frameId) {
  const result = await pool.query(
    `INSERT INTO player_frames (player_id, frame_id)
     VALUES ($1, $2)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [id, frameId]
  );

  return result.rows[0] || null;
}

async function getFrames(id) {
  const result = await pool.query(
    `SELECT frame_id, unlocked_at
     FROM player_frames
     WHERE player_id = $1
     ORDER BY unlocked_at`,
    [id]
  );

  return result.rows;
}

async function selectFrame(id, frameId) {
  const result = await pool.query(
    `UPDATE players
     SET selected_frame = $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
       AND EXISTS (
         SELECT 1
         FROM player_frames
         WHERE player_id = $1
           AND frame_id = $2
       )
     RETURNING *`,
    [id, frameId]
  );

  return result.rows[0] || null;
}

// =====================================================
// ACHIEVEMENTS
// =====================================================

async function unlockAchievement(id, achievementId) {
  const result = await pool.query(
    `INSERT INTO player_achievements
      (player_id, achievement_id)
     VALUES ($1, $2)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [id, achievementId]
  );

  return result.rows[0] || null;
}

async function getAchievements(id) {
  const result = await pool.query(
    `SELECT achievement_id, unlocked_at
     FROM player_achievements
     WHERE player_id = $1
     ORDER BY unlocked_at`,
    [id]
  );

  return result.rows;
}

// =====================================================
// CURRENCY HISTORY GET
// =====================================================

async function getCurrencyHistory(id, limit = 50) {
  const safeLimit = Math.min(
    100,
    Math.max(1, Math.floor(limit))
  );

  const result = await pool.query(
    `SELECT currency, amount, reason, created_at
     FROM currency_history
     WHERE player_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [id, safeLimit]
  );

  return result.rows;
}

// =====================================================
// GLOBAL LEADERBOARD
// OWNER IS EXCLUDED
// =====================================================

async function getTopPlayers(limit = 100) {
  const safeLimit = Math.min(
    100,
    Math.max(1, Math.floor(limit))
  );

  const result = await pool.query(
    `SELECT
       id,
       username,
       nickname,
       coins,
       diamonds,
       level,
       xp,
       games,
       wins,
       score,
       best_length
     FROM players
     WHERE LOWER(REPLACE(username, '@', '')) <> $1
     ORDER BY wins DESC, score DESC
     LIMIT $2`,
    [OWNER_USERNAME, safeLimit]
  );

  return result.rows;
}

// =====================================================
// CLOSE DATABASE
// =====================================================

async function closeDatabase() {
  await pool.end();
}

// =====================================================
// EXPORTS
// =====================================================

module.exports = {
  pool,
  initDatabase,

  getPlayer,
  getProfile,

  addCoins,
  spendCoins,

  addDiamonds,
  spendDiamonds,

  addXP,
  recordGame,

  updateNickname,

  unlockSkin,
  getSkins,
  selectSkin,

  unlockFrame,
  getFrames,
  selectFrame,

  unlockAchievement,
  getAchievements,

  getCurrencyHistory,
  getTopPlayers,

  closeDatabase
};
    
