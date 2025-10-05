"use strict";

const sqlite3 = require("sqlite3").verbose();
const path = require("path");
const { ensureSeed } = require("./seed");

const DB_FILE = path.join(process.cwd(), "sqlite.db");

const db = new sqlite3.Database(DB_FILE);

function run(dbConn, sql, params = []) {
  return new Promise((resolve, reject) => {
    dbConn.run(sql, params, function onRun(err) {
      if (err) return reject(err);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function all(dbConn, sql, params = []) {
  return new Promise((resolve, reject) => {
    dbConn.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

function get(dbConn, sql, params = []) {
  return new Promise((resolve, reject) => {
    dbConn.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row);
    });
  });
}

async function init() {
  await run(db, `PRAGMA foreign_keys = ON;`);

  await run(
    db,
    `
		CREATE TABLE IF NOT EXISTS users (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			email TEXT UNIQUE NOT NULL,
			password_hash TEXT NOT NULL,
			role TEXT NOT NULL CHECK (role IN ('learner','creator','admin')),
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
	`
  );

  await run(
    db,
    `
		CREATE TABLE IF NOT EXISTS creator_applications (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL,
			bio TEXT,
			status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
		);
	`
  );

  await run(
    db,
    `
		CREATE TABLE IF NOT EXISTS courses (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			title TEXT NOT NULL,
			description TEXT,
			creator_id INTEGER NOT NULL,
			asset_path TEXT,
			published INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE CASCADE
		);
	`
  );

  // Unique title per creator
  // Unique title per creator: try to create index; if duplicates exist, dedupe and retry
  try {
    await run(
      db,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_courses_creator_title ON courses(creator_id, title);`
    );
  } catch (e) {
    // If index creation fails (likely due to existing duplicate rows), attempt to dedupe
    console.warn(
      "Creating unique index failed, attempting to dedupe courses by (creator_id,title):",
      e && e.message ? e.message : e
    );
    try {
      // Keep the earliest (MIN id) row for each (creator_id, title) and delete others
      await run(
        db,
        `DELETE FROM courses WHERE id NOT IN (SELECT MIN(id) FROM courses GROUP BY creator_id, title);`
      );
      // Retry creating the unique index
      await run(
        db,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_courses_creator_title ON courses(creator_id, title);`
      );
    } catch (e2) {
      console.warn(
        "Dedupe or index creation retry failed:",
        e2 && e2.message ? e2.message : e2
      );
      // swallow to allow init to continue; the app will continue but index may be missing
    }
  }

  await run(
    db,
    `
		CREATE TABLE IF NOT EXISTS lessons (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			course_id INTEGER NOT NULL,
			title TEXT NOT NULL,
			content TEXT,
			order_index INTEGER NOT NULL,
			transcript TEXT,
			asset_path TEXT,
			UNIQUE(course_id, order_index),
			FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
		);
	`
  );

  // Best-effort add column if existing DB lacks it
  try {
    await run(db, `ALTER TABLE lessons ADD COLUMN asset_path TEXT;`);
  } catch (_e) {}

  await run(
    db,
    `
		CREATE TABLE IF NOT EXISTS enrollments (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL,
			course_id INTEGER NOT NULL,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			UNIQUE(user_id, course_id),
			FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
			FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
		);
	`
  );

  await run(
    db,
    `
		CREATE TABLE IF NOT EXISTS lesson_completions (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL,
			lesson_id INTEGER NOT NULL,
			completed_at TEXT NOT NULL DEFAULT (datetime('now')),
			UNIQUE(user_id, lesson_id),
			FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
			FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE
		);
	`
  );

  await run(
    db,
    `
		CREATE TABLE IF NOT EXISTS certificates (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL,
			course_id INTEGER NOT NULL,
			serial_hash TEXT NOT NULL UNIQUE,
			issued_at TEXT NOT NULL DEFAULT (datetime('now')),
			FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
			FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
		);
	`
  );

  await run(
    db,
    `
		CREATE TABLE IF NOT EXISTS idempotency_keys (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			key TEXT NOT NULL UNIQUE,
			method TEXT NOT NULL,
			path TEXT NOT NULL,
			status INTEGER NOT NULL,
			response_json TEXT NOT NULL,
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
	`
  );

  await ensureSeed({ db, run, get, all });
}

module.exports = { db, run, get, all, init };
