# SkillAmigo: fixes to do later

First written against upstream commit `687a96e`. Items marked ✅ were fixed on branch `fix/backend-security-and-migration`; line numbers in open items may have shifted slightly. Ordered by priority. Each item has the file and line numbers, what's wrong, and how to fix it.

---

## 🔴 Priority 1: security and money (fix first)

### 1. Any user can make themselves admin
- **Where:** `NextApp/app/api/users/profile/route.js:97, 126, 132`
- **Problem:** `role` is read from the form and saved. The JWT callback re-reads the role from the DB, so the user is admin right away and can approve their own coin top-ups.
- **Fix:** Remove `role` from the `UPDATE`. If users may switch between `user` and `seller`, allow only those two values and never `admin`.
- [x] ✅ Done. `role` is no longer read or written. This also stops every profile save from setting `role` to NULL, since the dashboard form never sends it.

### 2. AI booking trusts a user id sent by the client
- **Where:** `NextApp/app/api/ai-booking/route.js:11, 15`; `AI-backend/main.py:140, 185`; `AI-backend/worker.py:30-36`
- **Problem:** `/api/ai-booking` has no login check and takes `user_id` and `coin` from the body. FastAPI reads `logged_user_id` from the chat history the browser sends. Anyone can book for another user, at any price.
- **Fix:**
  - Add a shared secret header (for example `X-Internal-Key`) between FastAPI and Next.js and reject calls to `/api/ai-booking` without it.
  - Have the browser send the encrypted session from `/api/session-secret-pass`, or a short-lived signed token, and have FastAPI verify it instead of trusting `logged_user_id`.
  - Read the price from `gigs.avg_price` in SQL instead of trusting `coin`. Do the same in `api/booking/route.js:119`.
- [x] ✅ `/api/ai-booking` now books for the signed-in user, or, with no session, requires `X-Internal-Key` to match `INTERNAL_API_KEY` (the AI backend sends it from `hit_wroker.py`). The price comes from `gigs.avg_price`, falling back to `min_price`, and a seller can't book their own gig.
- [ ] Still open:
  - FastAPI still takes `logged_user_id` from the chat history the browser sends, so a caller who can reach FastAPI can still book for another user. Verify a signed token from the browser in FastAPI.
  - `api/booking/route.js:119` still takes `coin` from the body. Read it from the gig there too.

### 3. Cancel has no ownership check and loses coins
- **Where:** `NextApp/app/api/booking/[id]/cancel/route.js:20-24, 42, 45-83, 81`
- **Problem:**
  - Any signed-in user can cancel any booking, because anyone who isn't the seller is treated as the buyer.
  - When the seller cancels a confirmed booking, the buyer gets no refund.
  - The refund ledger row has `user_id` and `seller_id` swapped.
- **Fix:**
  - Return 403 unless `userId` is the booking's `buyer_id` or `seller_id`.
  - Refund 100% when the seller cancels a confirmed booking.
  - Swap the two values in the refund `INSERT`.
  - Block cancelling a `disputed` booking.
- [x] ✅ All four done. Only `pending` and `confirmed` bookings can be cancelled.

### 4. Money changes aren't atomic
- **Where:**
  - `NextApp/app/api/booking/[id]/confirm/route.js:44-71`
  - `.../complete/route.js:48-78`
  - `.../cancel/route.js:53-90`
  - `NextApp/app/api/update-coin-status/route.js:98-104`
- **Problem:**
  - The balance updates, ledger inserts and status change run as separate queries.
  - A double click or two parallel requests can pay out twice, and a crash in the middle leaves balances wrong.
  - A coin request can be approved twice.
- **Fix:**
  - Use `const client = await pool.connect()` with `BEGIN` / `COMMIT` / `ROLLBACK`, the same way `redeem-coins` already does.
  - Lock the booking with `SELECT … FOR UPDATE`.
  - Guard each status change, for example `UPDATE bookings SET status='completed' WHERE booking_id=$1 AND status='confirmed'`, and stop if `rowCount = 0`.
  - Add `AND status='pending'` to the coin-request `UPDATE`.
- [x] ✅ Confirm, complete and cancel each run in one transaction on a single client, lock the booking with `SELECT … FOR UPDATE`, re-check the status after the lock and roll back on error. The coin-request `UPDATE` only matches `pending` requests.

### 5. Private data exposed without login
- **Where:**
  - `NextApp/app/api/users/route.js:5-29`
  - `NextApp/app/api/fetchuser/route.js:4-24`
  - `NextApp/app/api/getgig/route.js`
  - `NextApp/app/api/transactions/overview/route.js:6`
- **Problem:** These routes return every user's email, phone and balance, and `POST /api/users` creates users, all without a login check.
- **Fix:**
  - Require an admin session on `fetchuser`, `getgig` and `transactions/overview`.
  - Delete `api/users/route.js`, because NextAuth already creates users.
- [ ] Done

### 6. FastAPI has no auth
- **Where:** `AI-backend/main.py` (all routes)
- **Problem:** Anyone who can reach port 8000 can do the following:
  - write or delete Pinecone data (`/upload-gig`, `/upload-user`, `/delete-gig-pincone`, `/update-policy`)
  - reseed the index with a plain GET (`/rag-upload123098`)
- **Fix:**
  - Add a FastAPI dependency that checks the shared secret header on the sync and seed routes.
  - Change the seed route to POST.
- [ ] Done

---

## 🟠 Priority 2: things that break setup or features

### 7. Migration fails, and a table is missing ✅
- **Where:** `NextApp/migrations/1755539406310_init-schema.js`
- **Problems and fixes:**
  - [x] Line 17: quote the values: `'earning', 'commission'`.
  - [x] Lines 103-106: the `reviews` trigger uses `update_timestamp()` before it is defined on line 207. Move the function to the top.
  - [x] Line 234: `transactions(wallet_id)` doesn't exist. Change it to `transactions(user_id)`.
  - [x] Add a `coin_requests` table, because four routes use it: `request_id UUID PK, user_id UUID FK, amount NUMERIC, status TEXT DEFAULT 'pending', created_at, updated_at`.
  - [x] `down()` drops a `wallets` table that doesn't exist and misses `coin_requests`. It now also drops both functions.
  - [ ] `migration.config.js` forces SSL (for Neon), so `npm run migrate:up` can't reach a local PostgreSQL without SSL. Make `ssl` depend on an env var.

### 8. Hardcoded values
- **Problems and fixes:**
  - [ ] Admin user id `42f1519e-…` in `booking/[id]/complete/route.js:52` and `booking/[id]/cancel/route.js:57`. Read it from env (`PLATFORM_ADMIN_ID`) or look up the admin by role.
  - [ ] `http://127.0.0.1:8000` in `api/gigs/route.js:323, 395`, `api/gigs/[id]/route.js:51` and `dashboard/admin/page.tsx:2064`. Use `process.env.FASTAPI_URL`, as `users/profile` already does.
  - [ ] `AI-backend/worker.py:13` falls back to the FastAPI port. Make `BACKEND_URL` required.
  - [ ] `AI-backend/pine.py`: the default `USER_INDEX` name is not a valid Pinecone name. Change it to `skillamigo-users`.
  - [ ] `AI-backend/main.py:25-28`: CORS allows only localhost. Read the allowed origins from env.

### 9. AI-backend bugs
- **Problems and fixes:**
  - [ ] `/process` and `/book_worker` always fail. `worker.py:225-229` doesn't pass `logged_user_id`, and line 252 reads a missing `request.user_id`. Fix both or delete these old endpoints.
  - [ ] The chatbot ignores history. In `chat_worker.py:112`, `agent_key in history` is always False. Change it to `if history:`.
  - [ ] When the LLM returns its "not related" JSON, `hit_wroker.py:8` raises a KeyError on `api_url`. Check `success` / `api_url` before posting.
  - [ ] `worker.py:15-69` lists four APIs that don't exist (`/users/search`, `/users/profile` POST, `/gigs/list`, `/booking/gigid`). Remove them, or build real routes, so the LLM can't pick a dead URL.
  - [ ] `requirements.txt` is UTF-16 and misses `pinecone` and `langchain-pinecone`. Save it as UTF-8 and add both.
  - [ ] `model.py` builds two Hugging Face clients that are never used. Remove them.

### 10. Postgres and Pinecone get out of sync
- **Problems and fixes:**
  - [ ] `api/gigs/route.js:279-336`: if `/upload-gig` fails, the gig stays in Postgres but the API returns 500. Either delete the row on failure or return 201 with a warning and retry later.
  - [ ] `api/deletegig/route.js:26` and `api/users/gigs/[id]/route.js:39` delete from Postgres but not from Pinecone. Call `/delete-gig-pincone` there too.
  - [ ] `api/gigs/route.js:353-416`: the `DELETE` handler reads `params.id` on a non-dynamic route and can't work. Delete it.
  - [ ] Deleting a gig that has past bookings fails, because `bookings.gig_id` has no `ON DELETE`. Soft-delete gigs (`is_active = false`) instead.

---

## 🟡 Priority 3: correctness and quality

- [ ] **Reviews** (`api/reviews/route.js:28-35`): allow a review only from the buyer of a `completed` booking, one per booking, and not on the user's own gig. Add `UNIQUE (user_id, gig_id)` or a `booking_id` column.
- [ ] **`merit_history` is never written:** insert a row in the review trigger so the dashboard merit charts show data.
- [ ] **Completion with no buyer check:** the seller can mark a booking complete and get paid on their own. Consider a buyer "accept" step, or auto-accept after N days.
- [ ] **Disputes:** add an admin endpoint to resolve a dispute (refund or release), and block new disputes on `completed` or `cancelled` bookings.
- [ ] **Redeem coins** (`api/redeem-coins/route.js`): insert a `withdrawal` row in `transactions`.
- [ ] **`/api/session-secret-pass`:** `crypto.createCipher` was removed in recent Node versions. Use `createCipheriv` with a random IV. It also reads `NEXTAUTH_SECRET` while auth uses `AUTH_SECRET_KEY`, so use one name.
- [ ] **AI search filters:** price and location in a query aren't applied. Have the extract step output `max_price` and `location`, and pass a Pinecone metadata `filter`.
- [ ] **Show RAG sources:** `policy_seen` comes back but the UI code is commented out (`ai-agent/page.tsx:547-560`), and line 1312 drops it. Keep it on the message and render it.
- [ ] **Clean-up:**
  - Remove the unused `@neondatabase/serverless` dependency.
  - Remove the big commented-out blocks.
  - Remove `console.log` lines that print sessions and tokens (`session-secret-pass/route.js:16`, `db.js:1` prints the DB URL).
- [ ] **Input validation:** validate request bodies (zod in Next.js, Pydantic models in FastAPI instead of `await request.json()`).

---

## 🧪 Priority 4: tests and tooling

- [ ] Add API tests for the booking lifecycle (create, confirm, complete, cancel by buyer and by seller, double complete) against a test Postgres. Vitest or Jest + `pg`, or Playwright API tests. (The fixes above were checked with a throwaway Node test harness against PostgreSQL 16; it isn't committed yet.)
- [ ] Add pytest tests for FastAPI with the LLM and Pinecone mocked: supervisor routing, worker JSON parsing, the `hit_chosen_api` error path.
- [ ] Add a `.env.example` for both services.
- [ ] Add a GitHub Actions workflow that runs lint and both test suites.
- [ ] Optional: a `docker-compose.yml` with Postgres, the Next.js app and FastAPI.
