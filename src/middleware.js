'use strict';

const jwt = require('jsonwebtoken');
const { db, get, run } = require('./db');

const JWT_SECRET = process.env.JWT_SECRET || 'devsecret';

function authOptional(req, _res, next) {
	const authHeader = req.headers.authorization || '';
	const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
	if (!token) return next();
	try {
		const payload = jwt.verify(token, JWT_SECRET);
		req.user = payload;
		return next();
	} catch (_e) {
		return next();
	}
}

function authRequired(req, res, next) {
	if (!req.user) {
		return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Login required' } });
	}
	return next();
}

function requireRole(role) {
	return function roleCheck(req, res, next) {
		if (!req.user || req.user.role !== role) {
			return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Insufficient role' } });
		}
		return next();
	};
}

async function idempotency(req, res, next) {
	if (req.method !== 'POST') return next();
	const key = req.headers['idempotency-key'];
	if (!key) return next();
	try {
		const hit = await get(db, `SELECT status, response_json FROM idempotency_keys WHERE key = ?`, [key]);
		if (hit) {
			res.set('Idempotent-Replay', 'true');
			return res.status(hit.status).json(JSON.parse(hit.response_json));
		}
		// Capture response
		const originalJson = res.json.bind(res);
		res.json = async (body) => {
			try {
				await run(db, `INSERT INTO idempotency_keys (key, method, path, status, response_json) VALUES (?,?,?,?,?)`, [
					key,
					req.method,
					req.path,
					res.statusCode || 200,
					JSON.stringify(body),
				]);
			} catch (_e) {}
			return originalJson(body);
		};
		return next();
	} catch (e) {
		return next(e);
	}
}

function paginate(req) {
	const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 10));
	const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
	return { limit, offset };
}

module.exports = { authOptional, authRequired, requireRole, idempotency, paginate };


