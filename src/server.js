'use strict';

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const { router: api } = require('./web');
const path = require('path');

const app = express();

// Open CORS for judging
app.use(cors());
app.use(express.json());
app.use(morgan('dev'));

// Rate limit: 60 req/min per IP (fallback for unauthenticated)
const limiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res, _next, _options) => {
        return res.status(429).json({ error: { code: 'RATE_LIMIT' } });
    },
});
app.use(limiter);

// API routes
app.use('/api', api);

// Health
app.get('/health', (_req, res) => res.json({ ok: true }));

// Serve frontend build if present
const clientDist = path.join(process.cwd(), 'client', 'dist');
app.use(express.static(clientDist));
app.get(/^(?!\/api).*/, (req, res, next) => {
    return res.sendFile(path.join(clientDist, 'index.html'));
});

// 404 handler
app.use((req, res) => {
	return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
});

// Centralized error handler (uniform format)
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
	const status = err.status || 500;
	const error = err.error || { code: 'INTERNAL', message: err.message || 'Internal Server Error' };
	return res.status(status).json({ error });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
	// eslint-disable-next-line no-console
	console.log(`Server running on http://localhost:${PORT}`);
});


