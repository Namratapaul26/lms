"use strict";

const bcrypt = require("bcrypt");

async function ensureSeed(ctx) {
  const { db, run, get } = ctx;

  const adminEmail = (
    process.env.ADMIN_EMAIL || "admin@example.com"
  ).toLowerCase();
  const adminPass = process.env.ADMIN_PASSWORD || "password123";
  const hash = await bcrypt.hash(adminPass, 10);

  // Insert users idempotently
  await run(
    db,
    `INSERT OR IGNORE INTO users (email, password_hash, role) VALUES (?,?,?)`,
    [adminEmail, hash, "admin"]
  );
  await run(
    db,
    `INSERT OR IGNORE INTO users (email, password_hash, role) VALUES (?,?,?)`,
    ["creator@example.com", hash, "creator"]
  );
  await run(
    db,
    `INSERT OR IGNORE INTO users (email, password_hash, role) VALUES (?,?,?)`,
    ["learner@example.com", hash, "learner"]
  );

  // find creator id
  const creator = await get(db, `SELECT id FROM users WHERE email = ?`, [
    "creator@example.com",
  ]);
  const creatorId = creator ? creator.id : 2;

  // Sample course and lessons (unpublished initially) - idempotent
  const courseTitle = "Intro to MicroCourses";
  try {
    // try insert; if another process added it simultaneously this may still raise UNIQUE - ignore
    await run(
      db,
      `INSERT OR IGNORE INTO courses (title, description, creator_id, published) VALUES (?,?,?,?)`,
      [
        courseTitle,
        "A bite-sized course with auto-generated transcripts.",
        creatorId,
        0,
      ]
    );
  } catch (err) {
    console.warn(
      "seed: courses insert warning",
      err && err.message ? err.message : err
    );
  }

  const course = await get(
    db,
    `SELECT id FROM courses WHERE title = ? AND creator_id = ?`,
    [courseTitle, creatorId]
  );
  if (course && course.id) {
    const existing1 = await get(
      db,
      `SELECT id FROM lessons WHERE course_id = ? AND order_index = ?`,
      [course.id, 1]
    );
    if (!existing1) {
      await run(
        db,
        `INSERT INTO lessons (course_id, title, content, order_index, transcript) VALUES (?,?,?,?,?)`,
        [
          course.id,
          "Getting Started",
          "# Welcome to MicroCourses\nThis is an intro lesson.",
          1,
          "Welcome to MicroCourses. This is an intro lesson.",
        ]
      );
    }
    const existing2 = await get(
      db,
      `SELECT id FROM lessons WHERE course_id = ? AND order_index = ?`,
      [course.id, 2]
    );
    if (!existing2) {
      await run(
        db,
        `INSERT INTO lessons (course_id, title, content, order_index, transcript) VALUES (?,?,?,?,?)`,
        [
          course.id,
          "Your First Steps",
          "Let's take the first steps.",
          2,
          "Let's take the first steps.",
        ]
      );
    }
  }
}

module.exports = { ensureSeed };
