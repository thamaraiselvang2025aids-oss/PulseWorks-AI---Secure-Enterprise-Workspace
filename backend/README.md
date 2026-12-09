# PulseWorks backend

Express and Socket.io API for the PulseWorks workspace. Requires Node.js 20+ and MongoDB.

## Run locally

1. Copy this directory's `.env.example` to `.env` and set `MONGODB_URI`, `PORT`, a cryptographically random `JWT_SECRET` of at least 32 characters, the frontend origin(s) in `CORS_ORIGINS` (comma-separated), and the three Cloudinary credentials for task image uploads.
2. From this directory, run `npm install` once.
3. In separate terminals at the repository root, run `npm run dev:api` and `npm run dev`.
4. The dashboard uses `VITE_API_BASE_URL` from `frontend/.env` (defaults to `http://localhost:3000/api`); `GET /api/health` returns a liveness response. Analytics are calculated from workspace tasks returned by the API.

Run the automated authentication and CRUD route tests from this directory with `npm test`. They use mocked models and do not require a MongoDB instance.

Helmet sets security response headers. CORS accepts only configured origins and supports credentialed requests (requests without an `Origin` header are allowed for non-browser clients). JSON request bodies are limited to 10 KB. Routes accept only documented fields, and Mongoose schemas enforce validation and strict field handling. Authentication uses a 24-hour HttpOnly JWT cookie; production cookies use the Secure flag. Passwords are stored as bcrypt hashes and never returned by the API.

Socket.io shares the API HTTP server and authenticates each connection using the same HttpOnly JWT cookie as the REST API. It only accepts configured CORS origins, puts authenticated users in the shared workspace room, and validates/rate-limits chat messages. Activity and chat history are persisted in MongoDB; the API exposes the 50 most recent entries for authenticated users. Chat messages are limited to 1,000 characters and 20 per connection per minute. `COOKIE_SAME_SITE` accepts `strict`, `lax`, or `none`; it defaults to `lax` locally and `none` in production. `none` always sets `Secure` and is needed when the frontend and API are on different sites.

## Deploy with Render and Vercel

Deploy the backend as a Render Web Service using `backend` as its root directory, `npm ci` as the build command, and `npm start` as the start command. Set `MONGODB_URI`, a random `JWT_SECRET` (at least 32 characters), `CORS_ORIGINS` to the exact deployed Vercel origin(s), and `NODE_ENV=production`. Set `COOKIE_SAME_SITE=none` when using the default `*.vercel.app` and `*.onrender.com` domains. Render supplies `PORT`; configure `/api/health` as the health check. Set all three Cloudinary variables to enable image uploads.

Deploy the frontend on Vercel with `frontend` as its root directory, `npm run build` as the build command, and `dist` as the output directory. Set `VITE_API_BASE_URL` to `https://<your-render-service>.onrender.com/api` before building. Redeploy the frontend after changing this variable.

For browsers that block third-party cookies, use custom domains under the same registrable domain (for example, `app.example.com` and `api.example.com`) and set `COOKIE_SAME_SITE=lax`. Add any Vercel preview origins that need API access to `CORS_ORIGINS`; do not use a wildcard for credentialed access.

Public registration always creates a `Member`; the submitted role is ignored. To provision the first administrator, register that account and promote it through a trusted MongoDB shell:

```javascript
db.users.updateOne({ email: "admin@example.com" }, { $set: { role: "Admin" } })
```

Admins can also assign roles through the team directory. Members can use the task workspace but cannot access or manage the user directory.

## Routes

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/register` | Register a Member (`name`, `email`, `password`; minimum 10 characters) |
| POST | `/api/auth/login` | Sign in and issue an HttpOnly JWT cookie |
| GET | `/api/auth/me` | Return the current authenticated account |
| POST | `/api/auth/logout` | Clear the auth cookie |
| GET | `/api/workspace/activity` | (Authenticated) Read the 50 most recent workspace activity items |
| GET | `/api/workspace/chat/messages` | (Authenticated) Read the 50 most recent workspace chat messages |
| GET, POST | `/api/tasks` | List tasks / create a task |
| GET, PATCH, DELETE | `/api/tasks/:id` | Read / update / remove a task |
| POST | `/api/tasks/:id/attachments` | Upload one image attachment (`attachment` multipart field; max 5 MB) |
| GET, POST | `/api/users` | (Admin) List users / create an account (`name`, `email`, `password`, optional `role`) |
| GET, PATCH, DELETE | `/api/users/:id` | (Admin) Read / update role or profile / remove a user |

Task fields: `title`, `description`, `priority` (`Low`, `Medium`, `High`), `dueDate` (valid `YYYY-MM-DD` or `null`), `status` (`To do`, `In progress`, `Done`), and optional `assignedTo` (User ID or `null`). User profile fields are `name`, unique `email`, and `role` (`Admin` or `Member`). The dashboard supports authenticated task create/read/update/delete and Admin-only user directory create/read/update/delete, including role assignment and task assignment. Unknown input fields are discarded; IDs and field values are validated before persistence. Deleting a user clears their task assignments.

Task attachments are validated as images, limited to 5 MB each, uploaded to Cloudinary over HTTPS, and saved on the task as secure Cloudinary URLs with their metadata. Uploads require `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`.

Errors use `{ "error": { "message": "..." } }` with appropriate 4xx or 5xx status codes.

Socket.io events: authenticated clients send `chat:send` with `{ "text": "..." }` and receive an acknowledgement; all workspace clients receive `chat:message` and `activity:new` updates.
