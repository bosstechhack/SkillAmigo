<div align="center">
  <h1>🚀 SkillAmigo</h1>
  <p><strong>An AI-assisted marketplace for booking local and freelance services</strong></p>

  [![Next.js](https://img.shields.io/badge/Next.js-000000?style=for-the-badge&logo=nextdotjs&logoColor=white)](https://nextjs.org/)
  [![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
  [![FastAPI](https://img.shields.io/badge/FastAPI-005571?style=for-the-badge&logo=fastapi)](https://fastapi.tiangolo.com/)
  [![LangChain](https://img.shields.io/badge/LangChain-1C3C3C?style=for-the-badge&logo=langchain&logoColor=white)](https://langchain.com/)
  [![Pinecone](https://img.shields.io/badge/Pinecone-000000?style=for-the-badge&logo=pinecone&logoColor=white)](https://pinecone.io/)
</div>

<br/>

**SkillAmigo** is a marketplace where users post gigs (services), book each other with an internal coin balance, review completed work and raise disputes. On top of the marketplace sit three AI agents built with LangChain and Gemini 2.5 Flash:

- **Skill Matcher** finds gigs or people by meaning (Pinecone semantic search) and can book a gig from the results ("book the second one").
- **AI ChatBot** answers questions about platform rules using retrieval-augmented generation over the policy documents.
- **Collaboration Assistant** breaks a bigger request ("organise a wedding") into service categories and suggests a gig for each, or books several at once.

---

## 🏗️ System Architecture

SkillAmigo is two services that share data through HTTP:

- **NextApp** (Next.js 15 App Router) serves the UI **and** the marketplace backend: about 40 API route handlers that read and write PostgreSQL with raw SQL through `pg`, Google sign-in through NextAuth, and image uploads to Cloudinary.
- **AI-backend** (FastAPI + LangChain + Gemini 2.5 Flash) runs three chat agents and keeps three Pinecone indexes in sync with the database. When an agent needs to act (book a gig), it calls the NextApp API over HTTP. It never writes SQL.

```mermaid
flowchart LR
    Browser["Browser (Next.js pages)"]

    subgraph NextApp["NextApp: Next.js API routes"]
        Auth["NextAuth (Google OAuth, JWT)"]
        Routes["~40 route handlers, raw SQL via pg"]
    end

    PG[("PostgreSQL (Neon)")]
    Cloud[("Cloudinary")]

    subgraph AIB["AI-backend: FastAPI"]
        Sup["/supervisor : Skill Matcher"]
        Chat["/chat-worker : AI ChatBot (RAG)"]
        Org["/organizer : Collaboration Assistant"]
        Sync["/upload-gig, /upload-user, /delete-gig-pincone, /update-policy"]
    end

    Gem["Gemini 2.5 Flash"]
    PC[("Pinecone: gigs, users, policies")]

    Browser --> Auth
    Browser --> Routes
    Browser -->|"agent chosen in the UI"| Sup
    Browser --> Chat
    Browser --> Org
    Routes --> PG
    Routes --> Cloud
    Routes -->|"gig created or deleted, profile updated"| Sync
    Sync --> PC
    Sup --> Gem
    Chat --> Gem
    Org --> Gem
    Sup --> PC
    Chat --> PC
    Org --> PC
    Sup -->|"POST /api/ai-booking"| Routes
    Org -->|"GET /api/get-cat-list, POST /api/ai-booking"| Routes
```

The browser calls the AI-backend directly (`NEXT_PUBLIC_BACKEND_URL`), and the user picks one of the three agents in the sidebar of `/ai-agent` (`NextApp/app/ai-agent/page.tsx`). There is no single gateway that routes between all three.

---

## 🗄️ Backend (`NextApp/app/api`)

### Data model

The schema is in `NextApp/migrations/1755539406310_init-schema.js` (node-pg-migrate). A second migration, `1798646400000_platform-account.js`, adds the account that receives the 2% platform fee. All primary keys are UUIDs from `gen_random_uuid()`.

| Table | Purpose |
|---|---|
| `users` | Profile, `role` (`user`, `seller`, `admin`), `merit_credits`, coin `balance` (`CHECK balance >= 0`) |
| `gigs` | Listings owned by a seller: title, category, `min_price`, `avg_price`, location, `rating`, picture |
| `bookings` | Buyer, seller, gig, `status` (`pending`, `confirmed`, `completed`, `cancelled`, `disputed`), `coins_paid` |
| `completion_details` | Seller's proof of work for a booking (one per booking) |
| `reviews` | 1 to 5 star reviews of a gig |
| `transactions` | Ledger rows: `purchase`, `earning`, `commission`, `refund`, `withdrawal` |
| `disputes` | Disputes raised on a booking |
| `coin_requests` | Requests to top up coins (`pending`, `approved`, `cancelled`), approved by an admin |
| `collaborations`, `merit_history` | Read by the dashboards; no route writes to them yet |
| `chat` | Defined in the schema; not used yet |

Database logic:

- **Rating and merit trigger.** `AFTER INSERT ON reviews`, the function `update_gig_rating_and_merit()` recomputes the gig's average rating and changes the seller's `merit_credits` by `(rating − 3) × √(gig price)`.
- **Timestamp triggers** keep `updated_at` current on `users`, `gigs`, `bookings`, `reviews`, `collaborations` and `coin_requests`.

### Coin economy and booking lifecycle

Payments use an internal coin balance. Coins enter through admin-approved top-up requests and leave through redemption.

```mermaid
stateDiagram-v2
    [*] --> pending: POST /api/booking (session) or POST /api/ai-booking (AI agent)
    pending --> confirmed: seller PATCH /confirm, buyer balance minus coins_paid
    confirmed --> completed: seller PATCH /complete, seller +98%, platform +2%
    pending --> cancelled: PATCH /cancel, no coins move
    confirmed --> cancelled: buyer cancels, buyer refund 90%, seller 8%, platform 2%
    confirmed --> cancelled: seller cancels, buyer refund 100%
    confirmed --> disputed: POST /api/disputes
    disputed --> cancelled: admin PATCH /api/disputes, refund_buyer
    disputed --> completed: admin PATCH /api/disputes, pay_seller 98% / 2%
    completed --> [*]
    cancelled --> [*]
```

- **Create** (`api/booking/route.js`, `api/ai-booking/route.js`): reads the price and seller from the gig (never from the request), rejects booking your own gig, checks the buyer's balance and blocks a second active booking on the same gig. The booking starts as `pending`; no coins move yet. `ai-booking` books for the signed-in user, or, when called by the AI backend without a session, only with a matching `X-Internal-Key` header.
- **Confirm** (`api/booking/[id]/confirm/route.js`): only the gig's seller. Deducts `coins_paid` from the buyer with `UPDATE … WHERE balance >= $1` and logs a `purchase` transaction.
- **Complete** (`api/booking/[id]/complete/route.js`): only the seller. Pays the seller 98% and the platform admin account 2%, and logs `earning` and `commission` rows.
- **Cancel** (`api/booking/[id]/cancel/route.js`): only the booking's buyer or seller, and only while `pending` or `confirmed`. If the buyer cancels a confirmed booking, 8% goes to the seller, 2% to the platform and 90% is refunded. If the seller cancels a confirmed booking, the buyer gets 100% back.
- **Dispute** (`api/disputes/route.js`): the buyer or seller can dispute a `confirmed` booking only, once. The held coins stay frozen until an admin calls `PATCH /api/disputes` with `refund_buyer` (full refund, booking `cancelled`) or `pay_seller` (98% / 2%, booking `completed`).
- **Review** (`api/reviews/route.js`): only the buyer of a `completed` booking for that gig, and at most one review per completed booking.
- **Atomic money moves**: confirm, complete, cancel and dispute resolution each run in one `BEGIN … COMMIT` transaction and lock the booking with `SELECT … FOR UPDATE` before checking its status, so a double click or two parallel requests move coins only once, and an error midway rolls everything back.
- **Coins**: `POST /api/add-coin` creates a top-up request; an admin approves it in `POST /api/update-coin-status`, which credits the balance inside a transaction and only if the request is still `pending`. `POST /api/redeem-coins` withdraws inside a transaction with `SELECT … FOR UPDATE`.

### Auth

`api/auth/[...nextauth]/route.js` uses the Google provider with JWT sessions. On sign-in the `jwt` callback creates the user row if needed and copies `user_id`, `role`, `balance` and the profile into the token. Routes call `getServerSession(authOptions)` and check `session.user.id` for ownership and `session.user.role === "admin"` for admin routes.

### Keeping search in sync

The API keeps Pinecone in step with Postgres by calling the AI-backend:

- `POST /api/gigs` uploads the image to Cloudinary, inserts the gig, then calls `POST /upload-gig`.
- `DELETE /api/gigs/[id]` calls `POST /delete-gig-pincone` and then deletes the row.
- `PUT /api/users/profile` updates the row, then calls `POST /upload-user`.
- The admin dashboard posts policy text to `POST /update-policy`.

### API endpoints (NextApp)

Auth column: **none** = no session check, **session** = any signed-in user, **owner** = the gig's or booking's seller/buyer, **admin** = `role = 'admin'`.

| Method | Path | Auth | What it does |
|---|---|---|---|
| GET, POST | `/api/auth/[...nextauth]` | n/a | Google OAuth and session (NextAuth) |
| GET | `/api/users` | admin | All user rows |
| POST | `/api/users` | admin | Insert a user |
| PUT | `/api/users/profile` | session | Update own profile, upload picture, sync to Pinecone |
| GET | `/api/profile/[id]` | session | Profile with gigs, reviews and bookings |
| GET | `/api/fetchuser` | admin | User list for the admin table |
| DELETE | `/api/deleteuser?id=` | admin | Delete a user |
| GET | `/api/gigs` | none (session optional) | All gigs, flags the ones the caller has an active booking on |
| POST | `/api/gigs` | session | Create a gig (Cloudinary, then Pinecone) |
| GET | `/api/gigs/[id]` | none | One gig with its reviews |
| DELETE | `/api/gigs/[id]` | owner | Delete a gig with no active bookings (Pinecone, then Postgres) |
| GET | `/api/gigs/[id]/applicants` | owner | Buyers who booked the gig |
| GET | `/api/users/gigs` | session | The caller's own gigs |
| DELETE | `/api/users/gigs/[id]` | owner | Delete own gig (Postgres only) |
| GET | `/api/getgig` | none | Gig list for the admin table |
| DELETE | `/api/deletegig?id=` | admin | Delete any gig (Postgres only) |
| GET | `/api/get-cat-list` | none | Distinct gig categories (used by the Collaboration Assistant) |
| POST | `/api/booking` | session | Create a pending booking at the gig's price |
| POST | `/api/ai-booking` | session, or `X-Internal-Key` from the AI backend | Create a pending booking at the gig's price |
| PATCH | `/api/booking/[id]/confirm` | owner (seller) | Confirm and take the buyer's coins |
| PATCH | `/api/booking/[id]/complete` | owner (seller) | Complete and pay out 98% / 2% |
| PATCH | `/api/booking/[id]/cancel` | owner (buyer or seller) | Cancel; penalty split if the buyer cancels a confirmed booking, full refund if the seller does |
| GET | `/api/my-gig-bookings` | session | Bookings received as a seller |
| GET | `/api/user-booked-gigs` | session | Bookings made as a buyer |
| POST | `/api/completion-details` | owner (seller) | Submit or update proof of work on a confirmed booking |
| GET | `/api/completion-details/[bookingId]` | owner (buyer or seller) | Read proof of work |
| GET | `/api/disputes` | admin | List all disputes with buyer, seller, gig and coins |
| POST | `/api/disputes` | owner (buyer or seller) | Dispute a confirmed booking, sets it to `disputed` |
| PATCH | `/api/disputes` | admin | Resolve a dispute: refund the buyer or pay the seller |
| POST | `/api/reviews` | owner (buyer of a completed booking) | Add a review (fires the rating and merit trigger) |
| POST | `/api/add-coin` | session | Request a coin top-up |
| GET | `/api/get-coin-status` | session | The caller's top-up requests |
| GET | `/api/get-coin-update-admin` | admin | All top-up requests |
| POST | `/api/update-coin-status` | admin | Approve or reject a top-up (transactional) |
| POST | `/api/redeem-coins` | session | Withdraw coins (transactional, row lock) |
| GET | `/api/dashboard` | session | User dashboard stats and charts |
| GET | `/api/user_overview` | session | User overview stats |
| GET | `/api/transactions` | admin | All transactions |
| GET | `/api/transactions/overview` | none | Transaction totals |
| GET | `/api/overview_das` | admin | Admin dashboard stats |
| GET | `/api/overview_res` | admin | Admin user stats |
| GET | `/api/session-secret-pass` | JWT | Returns the session token, encrypted |

---

## 🧠 AI Backend (`AI-backend`)

FastAPI app in `main.py`. Every agent uses **Gemini 2.5 Flash** at temperature 0 through `langchain_google_genai` (`model.py`). Search uses three **Pinecone** indexes with Pinecone's hosted `llama-text-embed-v2` embedding (`pine.py` creates them on startup if missing):

| Index (env var, default) | Contents | Written by |
|---|---|---|
| `INDEX_NAME` (`skillamigo-index`) | Gigs with seller and contact fields | `/upload-gig`, `/delete-gig-pincone`, `/upload-data` (12 sample gigs) |
| `USER_INDEX` (`USER_INDEX`) | User profiles | `/upload-user` |
| `RETREVAL_NAME` (`retreval-index`) | Platform policy chunks | `/rag-upload123098` (15 built-in policies), `/update-policy` |

The UI offers three agents. Each is a separate endpoint.

### 1. Skill Matcher: `POST /supervisor`

`main.py` flattens the chat history into text and collects every gig list the agent returned earlier. A supervisor prompt (`supervisor.py`) then picks one of **two** workers:

```mermaid
flowchart TD
    U["User message + chat history"] --> M["main.py /supervisor: flatten history, collect earlier gig results, read logged_user_id"]
    M --> S{"Supervisor LLM (supervisor.py)"}
    S -->|"query"| Q["searching() in search_work.py"]
    Q --> X["get_data() in agent.py: LLM returns query, valid, needs_search, msg"]
    X -->|"needs_search = false"| R0["Reply with msg only"]
    X -->|"valid = true"| GI[("Pinecone gigs index, top 5")]
    X -->|"valid = false"| UI[("Pinecone users index, top 5")]
    S -->|"api"| W["process_worker_v2() in worker.py: LLM picks an API and builds the JSON body from the earlier gig list"]
    W --> H["hit_chosen_api() in hit_wroker.py"]
    H -->|"POST BACKEND_URL/ai-booking"| B[("bookings row, status pending")]
```

- **Query worker**: an LLM call rewrites the request into a search query and decides whether it is about gigs or users. The search is semantic only; prices and locations in the request are not applied as filters.
- **API worker**: the prompt lists the available APIs and the gigs shown earlier, and resolves references like "the second one" to `history[1]`. It returns `{api_url, body}`, which is posted to the NextApp. Booking is the only action that maps to a real route (`/api/ai-booking`); the result is a **pending** booking that the seller still has to confirm.

```mermaid
sequenceDiagram
    participant User
    participant UI as Next.js /ai-agent
    participant API as FastAPI /supervisor
    participant LLM as Gemini 2.5 Flash
    participant Next as Next.js /api/ai-booking
    participant DB as PostgreSQL

    User->>UI: "book the second one"
    UI->>API: POST {msg, history with earlier gig results}
    API->>LLM: supervisor prompt
    LLM-->>API: {"chosen_worker": "api"}
    API->>LLM: worker prompt with gig list and logged_user_id
    LLM-->>API: {api_url, body: {gigId, user_id}}
    API->>Next: POST /api/ai-booking with X-Internal-Key
    Next->>DB: read gig price, check balance and duplicates, INSERT booking (pending)
    Next-->>API: {success: true, message: "Booking created"}
    API-->>UI: result shown in chat
    Note over Next,DB: The seller later confirms (coins taken) and completes (98% / 2% payout)
```

### 2. AI ChatBot (RAG): `POST /chat-worker`

`chat_worker.py` answers questions about platform rules.

```mermaid
flowchart LR
    P["15 built-in policies (rag_upload.py) or admin text (/update-policy)"] --> C["Split into 500-character chunks, 50 overlap (upload.py)"]
    C --> I[("Pinecone retreval-index, embedded by llama-text-embed-v2")]
    Q["User question"] --> S["Search top 3 chunks"]
    I --> S
    S --> A["Prompt = system rules + conversation + retrieved policy text"]
    A --> G["Gemini 2.5 Flash"]
    G --> R["{response, policy_seen: [doc_id, doc_type, source]}"]
```

The built-in policies cover conduct, content, fraud, IP, privacy, pricing, payments, refunds, verification, reviews, promotion, prohibited content, disputes, account suspension and system exploitation. Each answer comes back with the list of policy chunks it used (`policy_seen`).

### 3. Collaboration Assistant: `POST /organizer`

`organizer.py` plans a multi-service request, such as "organise a wedding".

```mermaid
flowchart TD
    U["User message + history"] --> D{"Decision LLM: book or collaborate"}
    D -->|"collaborate"| C["GET /api/get-cat-list from NextApp"]
    C --> E["Expander LLM picks up to 5 relevant categories and writes a reply"]
    E --> S[("Pinecone gigs index, best gig per category")]
    S --> R["Reply + one gig per category"]
    D -->|"book"| W["process_worker_collab(): one API call per referenced gig ('book 2 and 3', 'book all')"]
    W --> B["POST /api/ai-booking for each"]
```

### API endpoints (AI-backend)

| Method | Path | Used by | What it does |
|---|---|---|---|
| GET | `/` | none | Health check |
| POST | `/supervisor` | Skill Matcher agent | Routes to the query or API worker |
| POST | `/chat-worker` | AI ChatBot agent | RAG answer with `policy_seen` |
| POST | `/organizer` | Collaboration Assistant | Category planning or multi-booking |
| POST | `/upload-gig` | `POST /api/gigs` | Upsert one gig into the gigs index |
| POST | `/upload-user` | `PUT /api/users/profile` | Upsert one user into the users index |
| POST | `/delete-gig-pincone` | `DELETE /api/gigs/[id]` | Delete a gig from the gigs index |
| POST | `/update-policy` | Admin dashboard | Chunk and upsert policy text |
| GET | `/rag-upload123098` | manual | Seed the 15 built-in policies |
| POST | `/upload-data` | manual | Seed 12 sample gigs if the index is empty |
| GET | `/pinecone-status` | manual | Gigs index stats |
| POST | `/process`, `/search_worker`, `/book_worker` | not called by the UI | Earlier single-worker endpoints |

---

## 🛠️ Tech Stack

**Frontend and marketplace backend (`NextApp`)**
- Next.js 15.4 (App Router, Turbopack), React 19, Tailwind CSS v4, Radix UI, Motion, GSAP, Recharts
- PostgreSQL (Neon) through `pg` connection pool with raw parameterised SQL; schema and triggers through `node-pg-migrate`
- NextAuth v4 with Google OAuth and JWT sessions
- Cloudinary for gig and profile images

**AI backend (`AI-backend`)**
- Python, FastAPI, Uvicorn
- LangChain 0.3 with `langchain-google-genai` (Gemini 2.5 Flash)
- Pinecone serverless indexes with integrated `llama-text-embed-v2` embeddings (dense vectors)

---

## ⚙️ Environment variables

**AI-backend/.env**
```
GOOGLE_API_KEY=...
PINECONE_API_KEY=...
INDEX_NAME=skillamigo-index
USER_INDEX=skillamigo-users      # set this: the default "USER_INDEX" is not a valid Pinecone index name (lowercase letters, digits, hyphens only)
RETREVAL_NAME=retreval-index
BACKEND_URL=http://localhost:3000/api   # NextApp API base, used to call /ai-booking and /get-cat-list
INTERNAL_API_KEY=...                    # shared secret sent as X-Internal-Key to /api/ai-booking; must match NextApp
HUGGIN_FACE_API_KEY=...                 # read by model.py; the Hugging Face models are not used by any agent
```

**NextApp/.env.local**
```
DATABASE_URL=postgres://...
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
AUTH_SECRET_KEY=...            # NextAuth secret
NEXTAUTH_SECRET=...            # read by /api/session-secret-pass
SESSION_SECRET=...
CLOUDINARY_CLOUD_NAME=...
CLOUDINARY_API_KEY=...
CLOUDINARY_API_SECRET=...
FASTAPI_URL=http://localhost:8000
NEXT_PUBLIC_BACKEND_URL=http://localhost:8000
INTERNAL_API_KEY=...           # same value as in AI-backend/.env; /api/ai-booking rejects AI calls without it
```

`requirements.txt` does not list the Pinecone packages. Install them too:
```bash
pip install -r requirements.txt pinecone langchain-pinecone
```

---

## 🚀 Installation & Running Locally

### 1. Clone
```bash
git clone https://github.com/sachingiri01/SkillAmigo
cd SkillAmigo
```

### 2. AI backend
```bash
cd AI-backend
python -m venv venv
source venv/bin/activate          # Windows: venv\Scripts\activate
pip install -r requirements.txt pinecone langchain-pinecone
# create AI-backend/.env (see Environment variables above)
uvicorn main:app --reload --port 8000
```
Seed Pinecone once (optional): `GET http://localhost:8000/rag-upload123098` for the policies and `POST http://localhost:8000/upload-data` for sample gigs.

### 3. Next.js app
```bash
cd NextApp
npm install
# create NextApp/.env.local (see Environment variables above)
npm run migrate:up                # creates all tables, types, triggers, indexes and the platform account
npm run dev
```
Open `http://localhost:3000`. The AI agents are at `/ai-agent`.

`migration.config.js` connects with SSL, as Neon requires. A local PostgreSQL without SSL refuses that connection, so for a local database either enable SSL or run node-pg-migrate directly: `npx node-pg-migrate up -m migrations` with `DATABASE_URL` set.

---

## 🧪 Status

Working prototype.

<br/>

## ⭐ If you like this project, consider giving it a star!
