# PulseWorks backend

Express API for the PulseWorks task dashboard. Requires Node.js 20+ and MongoDB.

## Run locally

1. Copy this directory's `.env.example` to `.env` and set `MONGODB_URI`, `PORT`, the frontend origin(s) in `CORS_ORIGINS` (comma-separated), and the three Cloudinary credentials for task image uploads.
2. From this directory, run `npm install` once.
3. In separate terminals at the repository root, run `npm run dev:api` and `npm run dev`.
4. The dashboard uses `VITE_API_BASE_URL` from the root `.env` (defaults to `http://localhost:3000/api`); `GET /api/health` returns a liveness response.

Helmet sets the security response headers. CORS accepts only configured origins (requests without an `Origin` header are allowed for non-browser clients). JSON request bodies are limited to 10 KB. Routes accept only documented fields, and Mongoose schemas enforce validation and strict field handling.

## Routes

| Method | Path | Purpose |
| --- | --- | --- |
| GET, POST | `/api/tasks` | List tasks / create a task |
| GET, PATCH, DELETE | `/api/tasks/:id` | Read / update / remove a task |
| POST | `/api/tasks/:id/attachments` | Upload one image attachment (`attachment` multipart field; max 5 MB) |
| GET, POST | `/api/users` | List users / create a user |
| GET, PATCH, DELETE | `/api/users/:id` | Read / update / remove a user |

Task fields: `title`, `description`, `priority` (`Low`, `Medium`, `High`), `dueDate` (valid `YYYY-MM-DD` or `null`), `status` (`To do`, `In progress`, `Done`), and optional `assignedTo` (User ID or `null`). User fields: `name` and unique `email`. The dashboard supports task create/read/update/delete and user directory create/read/update/delete, including task assignment. Unknown input fields are discarded; IDs and field values are validated before persistence. Deleting a user clears their task assignments.

Task attachments are validated as images, limited to 5 MB each, uploaded to Cloudinary over HTTPS, and saved on the task as secure Cloudinary URLs with their metadata. Uploads require `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`.

Errors use `{ "error": { "message": "..." } }` with appropriate 4xx or 5xx status codes.
