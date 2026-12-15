
const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes("localhost")
    ? false
    : { rejectUnauthorized: false }
});

// Ma'lumotlar bazasini tayyorlash
async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS players (
      id BIGINT PRIMARY KEY,
      username TEXT DEFAULT '',
      coins BIGINT NOT NULL DEFAULT 0,
      xp BIGINT NOT NULL DEFAULT 0,
      level INTEGER NOT NULL DEFAULT 1,
      games BIGINT NOT NULL DEFAULT 0,
      wins BIGINT NOT NULL DEFAULT 0,
      score BIGINT NOT NULL DEFAULT 0,
      selected_skin TEXT DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS player_skins (
      player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      skin_id TEXT NOT NULL,
      unlocked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (player_id, skin_id)
    );
  `);

  console.log("Database connected and ready!");
}

// O'yinchi yaratish yoki topish
async function getPlayer(id, username = "") {
  const result = await pool.query(
    `INSERT INTO players (id, username)
     VALUES ($1, $2)
     ON CONFLICT (id)
     DO UPDATE SET username = EXCLUDED.username,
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

  return result.rows[0];
}

// Profilni olish
async function getProfile(id) {
  const result = await pool.query(
    "SELECT * FROM players WHERE id = $1",
    [id]
  );

  return result.rows[0] || null;
}

// Tanga qo'shish
async function addCoins(id, amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("Invalid coin amount");
  }

  const result = await pool.query(
    `UPDATE players
     SET coins = coins + $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING *`,
    [id, amount]
  );

  return result.rows[0] || null;
}

// Tanga sarflash
async function spendCoins(id, amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("Invalid coin amount");
  }

  const result = await pool.query(
    `UPDATE players
     SET coins = coins - $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND coins >= $2
     RETURNING *`,
    [id, amount]
  );

  return result.rows[0] || null;
}

// XP qo'shish va darajani hisoblash
async function addXP(id, amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("Invalid XP amount");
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

// O'yin yakunini qayd etish
async function recordGame(id, won, score) {
  const result = await pool.query(
    `UPDATE players
     SET games = games + 1,
         wins = wins + $2,
         score = score + $3,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING *`,
    [id, won ? 1 : 0, Math.max(0, Math.floor(score))]
  );

  return result.rows[0] || null;
}

// Skin ochish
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

// O'yinchining skinlari
async function getSkins(id) {
  const result = await pool.query(
    "SELECT skin_id FROM player_skins WHERE player_id = $1",
    [id]
  );

  return result.rows.map(row => row.skin_id);
}

// Skin tanlash
async function selectSkin(id, skinId) {
  const result = await pool.query(
    `UPDATE players
     SET selected_skin = $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
       AND EXISTS (
         SELECT 1 FROM player_skins
         WHERE player_id = $1 AND skin_id = $2
       )
     RETURNING *`,
    [id, skinId]
  );

  return result.rows[0] || null;
}

// TOP reyting
async function getTopPlayers(limit = 100) {
  const result = await pool.query(
    `SELECT id, username, coins, level, xp, games, wins, score
     FROM players
     ORDER BY wins DESC, score DESC
     LIMIT $1`,
    [limit]
  );

  return result.rows;
}

// Bazani yopish
async function closeDatabase() {
  await pool.end();
}

module.exports = {
  pool,
  initDatabase,
  getPlayer,
  getProfile,
  addCoins,
  spendCoins,
  addXP,
  recordGame,
  unlockSkin,
  getSkins,
  selectSkin,
  getTopPlayers,
  closeDatabase
};
