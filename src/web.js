'use strict';

const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { db, run, get, all, init } = require('./db');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { authOptional, authRequired, requireRole, idempotency, paginate } = require('./middleware');
const { randomUUID } = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'devsecret';

const router = express.Router();

// Initialize DB on first import
init().catch((e) => {
	// eslint-disable-next-line no-console
	console.error('DB init failed', e);
});

router.use(authOptional);
router.use(idempotency);

// Uploads setup
const uploadsDir = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir);
const upload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, uploadsDir),
        filename: (_req, file, cb) => {
            const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
            const ext = path.extname(file.originalname) || '.pdf';
            cb(null, `${unique}${ext}`);
        },
    }),
    fileFilter: (_req, file, cb) => {
        const ok = file.mimetype === 'application/pdf';
        cb(ok ? null : new Error('ONLY_PDF'), ok);
    },
});

// Auth

router.post('/auth/register', async (req, res) => {
	const { email, password } = req.body || {};
	if (!email) return res.status(400).json({ error: { code: 'FIELD_REQUIRED', field: 'email', message: 'Email is required' } });
	if (!password) return res.status(400).json({ error: { code: 'FIELD_REQUIRED', field: 'password', message: 'Password is required' } });
	// Enforce learner-only registration; admin and creator are assigned by seed/review flow
	const roleSafe = 'learner';
	const hash = await bcrypt.hash(password, 10);
	try {
		await run(db, `INSERT INTO users (email, password_hash, role) VALUES (?,?,?)`, [email.toLowerCase(), hash, roleSafe]);
		return res.status(201).json({ ok: true });
	} catch (e) {
		if (e && e.message && e.message.includes('UNIQUE')) {
			return res.status(409).json({ error: { code: 'ALREADY_EXISTS', field: 'email', message: 'Email already registered' } });
		}
		throw e;
	}
});

router.post('/auth/login', async (req, res) => {
	const { email, password } = req.body || {};
	if (!email) return res.status(400).json({ error: { code: 'FIELD_REQUIRED', field: 'email', message: 'Email is required' } });
	if (!password) return res.status(400).json({ error: { code: 'FIELD_REQUIRED', field: 'password', message: 'Password is required' } });
	const user = await get(db, `SELECT id, email, password_hash, role FROM users WHERE email = ?`, [email.toLowerCase()]);
	if (!user) return res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } });
	const ok = await bcrypt.compare(password, user.password_hash);
	if (!ok) return res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } });
	const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
	return res.json({ token, user: { id: user.id, email: user.email, role: user.role } });
});

// Creator apply
router.post('/creator/apply', authRequired, async (req, res) => {
	const { bio } = req.body || {};
	await run(db, `INSERT INTO creator_applications (user_id, bio, status) VALUES (?,?, 'pending')`, [req.user.id, bio || null]);
	return res.status(201).json({ ok: true });
});

// Admin review
router.get('/admin/review/courses', authRequired, requireRole('admin'), async (req, res) => {
	const { limit, offset } = paginate(req);
	const items = await all(db, `SELECT c.*, u.email as creator_email FROM courses c JOIN users u ON u.id = c.creator_id ORDER BY c.id DESC LIMIT ? OFFSET ?`, [limit, offset]);
	const nextOffset = items.length === limit ? offset + limit : null;
	return res.json({ items, next_offset: nextOffset });
});

router.post('/admin/creator-applications/:id/approve', authRequired, requireRole('admin'), async (req, res) => {
	const id = parseInt(req.params.id, 10);
	const appRow = await get(db, `SELECT * FROM creator_applications WHERE id = ?`, [id]);
	if (!appRow) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Application not found' } });
	await run(db, `UPDATE creator_applications SET status = 'approved' WHERE id = ?`, [id]);
	await run(db, `UPDATE users SET role = 'creator' WHERE id = ?`, [appRow.user_id]);
	return res.json({ ok: true });
});

// Admin: list creator applications
router.get('/admin/creator-applications', authRequired, requireRole('admin'), async (req, res) => {
	const status = (req.query.status || 'pending').toString();
	const items = await all(db, `
		SELECT ca.*, u.email FROM creator_applications ca
		JOIN users u ON u.id = ca.user_id
		WHERE ca.status = ?
		ORDER BY ca.id DESC
	`, [status]);
	return res.json({ items, next_offset: null });
});

// Courses CRUD (creator only for create/update, admin can publish)
router.get('/courses', async (req, res) => {
	const { limit, offset } = paginate(req);
	const base = req.user && req.user.role !== 'learner' ? `SELECT * FROM courses` : `SELECT * FROM courses WHERE published = 1`;
	const items = await all(db, `${base} ORDER BY id DESC LIMIT ? OFFSET ?`, [limit, offset]);
	const nextOffset = items.length === limit ? offset + limit : null;
	return res.json({ items, next_offset: nextOffset });
});

router.get('/courses/:id', async (req, res) => {
	const id = parseInt(req.params.id, 10);
	const course = await get(db, `SELECT * FROM courses WHERE id = ?`, [id]);
	if (!course) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Course not found' } });
	if (!course.published && (!req.user || req.user.role === 'learner')) {
		return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Course not published' } });
	}
	const lessons = await all(db, `SELECT id, title, order_index FROM lessons WHERE course_id = ? ORDER BY order_index ASC`, [course.id]);
	return res.json({ ...course, lessons });
});

router.post('/courses', authRequired, requireRole('creator'), async (req, res) => {
	const { title, description } = req.body || {};
	if (!title) return res.status(400).json({ error: { code: 'FIELD_REQUIRED', field: 'title', message: 'Title is required' } });
	try {
		const result = await run(db, `INSERT INTO courses (title, description, creator_id, published) VALUES (?,?,?,0)`, [title, description || null, req.user.id]);
		return res.status(201).json({ id: result.lastID });
	} catch (e) {
		if (e && e.message && e.message.includes('UNIQUE')) {
			return res.status(409).json({ error: { code: 'UNIQUE_CONSTRAINT', field: 'title', message: 'You already have a course with this title' } });
		}
		throw e;
	}
});

router.put('/courses/:id', authRequired, requireRole('creator'), async (req, res) => {
	const id = parseInt(req.params.id, 10);
	const course = await get(db, `SELECT * FROM courses WHERE id = ?`, [id]);
	if (!course) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Course not found' } });
	if (course.creator_id !== req.user.id) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Not your course' } });
	const { title, description } = req.body || {};
	await run(db, `UPDATE courses SET title = COALESCE(?, title), description = COALESCE(?, description) WHERE id = ?`, [title || null, description || null, id]);
	return res.json({ ok: true });
});

router.delete('/courses/:id', authRequired, requireRole('creator'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const course = await get(db, `SELECT * FROM courses WHERE id = ?`, [id]);
    if (!course) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Course not found' } });
    if (course.creator_id !== req.user.id) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Not your course' } });
    await run(db, `DELETE FROM courses WHERE id = ?`, [id]);
    return res.json({ ok: true });
});

// Upload course PDF asset (creator only)
router.post('/courses/:id/asset', authRequired, requireRole('creator'), upload.single('file'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const course = await get(db, `SELECT * FROM courses WHERE id = ?`, [id]);
    if (!course) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Course not found' } });
    if (course.creator_id !== req.user.id) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Not your course' } });
    const relPath = path.join('uploads', path.basename(req.file.path));
    await run(db, `UPDATE courses SET asset_path = ? WHERE id = ?`, [relPath, id]);
    return res.status(201).json({ ok: true, asset_path: relPath });
});

// Serve course PDF asset for enrolled users or creator/admin
router.get('/courses/:id/asset', authRequired, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const course = await get(db, `SELECT * FROM courses WHERE id = ?`, [id]);
    if (!course || !course.asset_path) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Asset not found' } });
    if (req.user.role === 'admin' || req.user.id === course.creator_id) {
        return res.sendFile(path.join(process.cwd(), course.asset_path));
    }
    const enrolled = await get(db, `SELECT 1 FROM enrollments WHERE user_id = ? AND course_id = ?`, [req.user.id, id]);
    if (!enrolled) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Enroll to view' } });
    return res.sendFile(path.join(process.cwd(), course.asset_path));
});

router.post('/courses/:id/publish', authRequired, requireRole('admin'), async (req, res) => {
	const id = parseInt(req.params.id, 10);
	await run(db, `UPDATE courses SET published = 1 WHERE id = ?`, [id]);
	return res.json({ ok: true });
});

// Lessons with auto-transcripts
router.get('/courses/:id/lessons', async (req, res) => {
	const id = parseInt(req.params.id, 10);
	let course = await get(db, `SELECT * FROM courses WHERE id = ?`, [id]);
	if (!course) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Course not found' } });
	if (!course.published && (!req.user || req.user.role === 'learner')) {
		return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Course not published' } });
	}
	let lessons;
	if (req.user) {
		lessons = await all(db, `
			SELECT l.*, CASE WHEN lc.id IS NULL THEN 0 ELSE 1 END as completed
			FROM lessons l
			LEFT JOIN lesson_completions lc ON lc.lesson_id = l.id AND lc.user_id = ?
			WHERE l.course_id = ?
			ORDER BY l.order_index ASC
		`, [req.user.id, id]);
	} else {
		lessons = await all(db, `SELECT * FROM lessons WHERE course_id = ? ORDER BY order_index ASC`, [id]);
	}
	return res.json({ items: lessons, next_offset: null });
});

router.post('/courses/:id/lessons', authRequired, requireRole('creator'), async (req, res) => {
	const courseId = parseInt(req.params.id, 10);
	const course = await get(db, `SELECT * FROM courses WHERE id = ?`, [courseId]);
	if (!course) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Course not found' } });
	if (course.creator_id !== req.user.id) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Not your course' } });
	const { title, content, order_index } = req.body || {};
	if (!title) return res.status(400).json({ error: { code: 'FIELD_REQUIRED', field: 'title', message: 'Title is required' } });
	if (typeof order_index !== 'number') return res.status(400).json({ error: { code: 'FIELD_REQUIRED', field: 'order_index', message: 'Order index is required' } });
	const transcript = autoTranscript(content || '');
	try {
		const result = await run(db, `INSERT INTO lessons (course_id, title, content, order_index, transcript) VALUES (?,?,?,?,?)`, [
			courseId,
			title,
			content || null,
			order_index,
			transcript,
		]);
		return res.status(201).json({ id: result.lastID });
	} catch (e) {
		if (e && e.message && e.message.includes('UNIQUE')) {
			return res.status(409).json({ error: { code: 'UNIQUE_CONSTRAINT', field: 'order_index', message: 'Lesson order must be unique' } });
		}
		throw e;
	}
});

router.get('/learn/:lessonId', authRequired, async (req, res) => {
	const lessonId = parseInt(req.params.lessonId, 10);
	const lesson = await get(db, `SELECT l.*, c.published FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id = ?`, [lessonId]);
	if (!lesson) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Lesson not found' } });
	if (!lesson.published && req.user.role === 'learner') return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Course not published' } });
	// learners must be enrolled to access lessons
	if (req.user.role === 'learner') {
		const enrolled = await get(db, `SELECT 1 FROM enrollments WHERE user_id = ? AND course_id = ?`, [req.user.id, lesson.course_id]);
		if (!enrolled) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Enroll to access lessons' } });
	}
	return res.json({ id: lesson.id, title: lesson.title, content: lesson.content, transcript: lesson.transcript, asset_path: lesson.asset_path });
});

// Lesson update/delete
router.put('/lessons/:lessonId', authRequired, requireRole('creator'), async (req, res) => {
	const lessonId = parseInt(req.params.lessonId, 10);
	const lesson = await get(db, `SELECT l.*, c.creator_id FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id = ?`, [lessonId]);
	if (!lesson) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Lesson not found' } });
	if (lesson.creator_id !== req.user.id) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Not your course' } });
	const { title, content } = req.body || {};
	await run(db, `UPDATE lessons SET title = COALESCE(?, title), content = COALESCE(?, content) WHERE id = ?`, [title || null, content || null, lessonId]);
	return res.json({ ok: true });
});

router.delete('/lessons/:lessonId', authRequired, requireRole('creator'), async (req, res) => {
	const lessonId = parseInt(req.params.lessonId, 10);
	const lesson = await get(db, `SELECT l.*, c.creator_id FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id = ?`, [lessonId]);
	if (!lesson) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Lesson not found' } });
	if (lesson.creator_id !== req.user.id) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Not your course' } });
	await run(db, `DELETE FROM lessons WHERE id = ?`, [lessonId]);
	return res.json({ ok: true });
});

// Upload lesson PDF asset
router.post('/lessons/:lessonId/asset', authRequired, requireRole('creator'), upload.single('file'), async (req, res) => {
	const lessonId = parseInt(req.params.lessonId, 10);
	const lesson = await get(db, `SELECT l.*, c.creator_id FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id = ?`, [lessonId]);
	if (!lesson) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Lesson not found' } });
	if (lesson.creator_id !== req.user.id) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Not your course' } });
	const relPath = path.join('uploads', path.basename(req.file.path));
	await run(db, `UPDATE lessons SET asset_path = ? WHERE id = ?`, [relPath, lessonId]);
	return res.status(201).json({ ok: true, asset_path: relPath });
});

router.delete('/lessons/:lessonId/asset', authRequired, requireRole('creator'), async (req, res) => {
    const lessonId = parseInt(req.params.lessonId, 10);
    const lesson = await get(db, `SELECT l.*, c.creator_id FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id = ?`, [lessonId]);
    if (!lesson) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Lesson not found' } });
    if (lesson.creator_id !== req.user.id) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Not your course' } });
    await run(db, `UPDATE lessons SET asset_path = NULL WHERE id = ?`, [lessonId]);
    return res.json({ ok: true });
});

// Enrollment and progress
router.post('/courses/:id/enroll', authRequired, async (req, res) => {
	const id = parseInt(req.params.id, 10);
	await run(db, `INSERT OR IGNORE INTO enrollments (user_id, course_id) VALUES (?,?)`, [req.user.id, id]);
	return res.status(201).json({ ok: true });
});

router.post('/learn/:lessonId/complete', authRequired, async (req, res) => {
	const lessonId = parseInt(req.params.lessonId, 10);
	await run(db, `INSERT OR IGNORE INTO lesson_completions (user_id, lesson_id) VALUES (?,?)`, [req.user.id, lessonId]);
	return res.json({ ok: true });
});

router.get('/progress', authRequired, async (req, res) => {
	const items = await all(db, `
		SELECT c.id as course_id, c.title as course_title,
			COUNT(l.id) as total_lessons,
			SUM(CASE WHEN lc.id IS NOT NULL THEN 1 ELSE 0 END) as completed_lessons
		FROM courses c
		LEFT JOIN lessons l ON l.course_id = c.id
		LEFT JOIN lesson_completions lc ON lc.lesson_id = l.id AND lc.user_id = ?
		JOIN enrollments e ON e.course_id = c.id AND e.user_id = ?
		GROUP BY c.id
		ORDER BY c.id DESC
	`, [req.user.id, req.user.id]);
	return res.json({ items, next_offset: null });
});

// Certificates
router.post('/courses/:id/certificate', authRequired, async (req, res) => {
	const id = parseInt(req.params.id, 10);
	const stats = await get(db, `
		SELECT COUNT(l.id) as total, SUM(CASE WHEN lc.id IS NOT NULL THEN 1 ELSE 0 END) as completed
		FROM lessons l LEFT JOIN lesson_completions lc ON lc.lesson_id = l.id AND lc.user_id = ?
		WHERE l.course_id = ?
	`, [req.user.id, id]);
	if (!stats || stats.total === 0) return res.status(400).json({ error: { code: 'NO_LESSONS', message: 'Course has no lessons' } });
	if (stats.completed < stats.total) return res.status(400).json({ error: { code: 'INCOMPLETE', message: 'Complete all lessons to get certificate' } });
	const serial = randomUUID();
	await run(db, `INSERT OR IGNORE INTO certificates (user_id, course_id, serial_hash) VALUES (?,?,?)`, [req.user.id, id, serial]);
	const cert = await get(db, `SELECT * FROM certificates WHERE user_id = ? AND course_id = ?`, [req.user.id, id]);
	return res.json({ certificate: cert });
});

router.get('/certificates', authRequired, async (req, res) => {
	const items = await all(db, `SELECT * FROM certificates WHERE user_id = ? ORDER BY id DESC`, [req.user.id]);
	return res.json({ items, next_offset: null });
});

function autoTranscript(content) {
	const text = (content || '').toString().replace(/[#*_`>/\\-]+/g, ' ').replace(/\s+/g, ' ').trim();
	return text.slice(0, 500) || 'Transcript unavailable.';
}

module.exports = { router };


