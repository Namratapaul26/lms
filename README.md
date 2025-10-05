MicroCourses LMS (Hackathon)

Stack: React (Vite) + Express + SQLite

Quick Start

```bash
npm start
cd client && npm run dev
cd client && npm run build
```

Server: http://localhost:4000
Client: http://localhost:5173 (proxies /api)

Test Users
- Admin: admin@example.com / password123
- Creator: creator@example.com / password123
- Learner: learner@example.com / password123

API Summary
- Auth
  - POST /api/auth/register { email, password, role? } → 201
  - POST /api/auth/login { email, password } → { token, user }
- Creator
  - POST /api/creator/apply → 201
- Admin
  - GET /api/admin/review/courses → { items, next_offset }
  - POST /api/admin/creator-applications/:id/approve → { ok:true }
- Courses
  - GET /api/courses?limit=&offset= → { items, next_offset }
  - GET /api/courses/:id → course
  - POST /api/courses (creator) → { id }
  - PUT /api/courses/:id (creator owner)
  - POST /api/courses/:id/publish (admin)
- Lessons
  - GET /api/courses/:id/lessons → { items }
  - POST /api/courses/:id/lessons (unique order_index)
  - GET /api/learn/:lessonId
- Enrollment & Progress
  - POST /api/courses/:id/enroll → 201
  - POST /api/learn/:lessonId/complete
  - GET /api/progress → { items }
- Certificates
  - POST /api/courses/:id/certificate → { certificate }
  - GET /api/certificates → { items }

Pagination
- Use ?limit=&offset=; responses include { items, next_offset }.

Idempotency
- All POSTs accept Idempotency-Key header.

Rate Limits
- 60 req/min; 429 { "error": { "code":"RATE_LIMIT" } }.

Error Format

```json
{ "error": { "code": "FIELD_REQUIRED", "field": "email", "message": "Email is required" } }
```

Judge Flow
1) Creator applies → admin approves → course published.
2) Learner enrolls → completes lessons → certificate issued (UUID serial).

Deployment
- Start with SQLite (sqlite.db). For cloud, upgrade to Postgres (e.g., Supabase).
- Express serves built React from client/dist.


