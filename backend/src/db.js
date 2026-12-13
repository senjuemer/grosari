import mysql from 'mysql2/promise'
import { config } from './config.js'
import { createLocalPostgres } from './localPostgres.js'
import { createLocalMysql } from './localMysql.js'

export function createDatabaseResources(runtimeConfig = config) {
  // Supabase mode deliberately does not construct a MySQL pool.
  const runtimePool = runtimeConfig.backendMode === 'mysql' ? mysql.createPool(runtimeConfig.database) : null

  async function initializeDatabase() {
    if (runtimeConfig.backendMode !== 'mysql') return { status: 'not_applicable' }

    await runtimePool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      email VARCHAR(254) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      role ENUM('admin', 'cashier') NOT NULL DEFAULT 'cashier',
      token_version INT UNSIGNED NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `)
    try {
      await runtimePool.query('ALTER TABLE users ADD COLUMN token_version INT UNSIGNED NOT NULL DEFAULT 0')
  } catch (error) {
    if (error.code !== 'ER_DUP_FIELDNAME') throw error
  }
    await runtimePool.query(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      user_id INT UNSIGNED NOT NULL UNIQUE,
      token_hash CHAR(64) NOT NULL UNIQUE,
      expires_at DATETIME NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_password_reset_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `)
    return { status: 'ready' }
  }

  const localPostgres = runtimeConfig.localPostgres ? createLocalPostgres(runtimeConfig.localPostgres) : null
  const localMysql = runtimeConfig.localMysql ? createLocalMysql(runtimeConfig.localMysql) : null
  return { pool: runtimePool, initializeDatabase, localPostgres, localMysql }
}

const resources = createDatabaseResources()
export const pool = resources.pool
export const initializeDatabase = resources.initializeDatabase
export const localPostgres = resources.localPostgres
export const localMysql = resources.localMysql
