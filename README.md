# LabCommand

![CI](https://github.com/mohammed-noushad-rafi/labcommand/actions/workflows/ci.yml/badge.svg)

AI-assisted lab network management for colleges. It gives live monitoring and remote control of lab PCs, exam proctoring with trust scores, equipment and complaint tracking, lab booking, and an ML failure-risk model for equipment. MCA major project, 2026.

## Architecture

Four components, three of them backend services:

```
   React (Vite)                 Node.js / Express API                     PostgreSQL
 ┌──────────────┐  REST + JWT  ┌──────────────────────────────┐          ┌──────────────┐
 │ Dashboard    │─────────────▶│ 18 route modules, RBAC       │─────────▶│ 20+ tables   │
 │ Lab map      │◀─ Socket.IO ─│ Socket.IO hub (rooms)        │          │ EXCLUDE      │
 │ Exam room    │   (JWT)      │ node-cron booking scheduler  │          │ constraint   │
 │ Kiosk screen │              └──────┬─────────────▲─────────┘          └──────▲───────┘
 └──────────────┘                     │ HTTP        │ Socket.IO                  │
                                      │ + API key   │ (per-machine HMAC token)   │
                              ┌───────▼──────┐  ┌───┴────────────┐               │
                              │ Python       │  │ Python agent   │               │
                              │ FastAPI AI   │──│ on each lab PC │               │
                              │ service      │  │ psutil, mss    │               │
                              └──────────────┘  └────────────────┘               │
                                      └──────────────────────────────────────────┘
```

| Component | Stack | Role |
|---|---|---|
| `server/` | Node.js, Express 5, Socket.IO, PostgreSQL (`pg`), JWT, bcrypt, node-cron | REST API, real-time hub, auth and role-based access |
| `ai-service/` | Python, FastAPI, scikit-learn, pandas | Equipment failure-risk model, telemetry anomaly detection |
| `agent/` | Python, python-socketio, psutil, mss | Runs on every lab PC: telemetry, process list, screenshots, USB/monitor detection, remote commands |
| `client/` | React 19, Vite, Recharts | Admin/staff/invigilator/student web app |

## Engineering highlights

**Authenticated real-time layer.** Every Socket.IO connection authenticates in the handshake and is placed in rooms that decide what it can receive (`server/socket/`):
- Browsers present their JWT. Only admin, staff and invigilator join the `monitors` room, which receives telemetry, live screens and exam violations.
- Lab agents present a per-machine token, `HMAC-SHA256(AGENT_SECRET, machineId)`. A token copied off one PC can't impersonate another, and the server ignores any `machineId` in event payloads in favour of the authenticated one.
- Student exam screens open a signed per-machine, per-session link, so they can only report and receive events for their own machine.

**Role-based access control on every route.** Each route checks the role server-side, and a matrix test covers every role against every protected endpoint. Students can only cancel or check in to their own bookings.

**Race-free booking.** A check-then-insert can double-book a lab when two requests arrive together. A PostgreSQL `EXCLUDE USING gist` constraint on `(lab_id, tsrange(start, end))` makes overlapping bookings impossible at the database level. The API maps the `23P01` violation to HTTP 409.

**Exam proctoring.** The agent reports hardware events (USB drive inserted, extra monitor) and the kiosk page reports browser events (tab switch, fullscreen exit, paste, devtools). Each violation type is checked against an allowlist and debounced, then deducts from a per-student trust score with configurable weights. Crossing the threshold auto-locks the machine.

**ML failure-risk model.** A `RandomForestClassifier` estimates the probability that equipment needs attention. The label columns (status, fault and complaint counts) are deliberately kept out of the features. Quality is reported with stratified cross-validated ROC-AUC. With too little labelled data the service falls back to a transparent heuristic and says so. The next-service date is a documented rule, not an ML output. An `IsolationForest` flags unusual equipment and machine-telemetry profiles. The Node API calls the service server-to-server with an API key, shows the ranking on the AI Predictions page, and feeds it into the LLM assistant's context (Llama 3.3 via Groq).

**Safe remote commands.** Commands are checked against an allowlist on the server. The agent passes any message text to OS notification tools as an argv element, never interpolated into AppleScript or shell code.

## Running locally

```bash
# Postgres + API + AI service (schema, migrations and seed applied automatically)
docker compose up --build

# Web client
cd client && npm install && npm run dev        # http://localhost:5173

# Agent on a lab PC
cd server && AGENT_SECRET=local-dev-only-agent-secret npm run agent-token -- 1
cd agent && cp .env.example .env               # paste MACHINE_ID and AGENT_TOKEN
pip install -r requirements.txt && python agent.py
```

Demo accounts (seed data): `admin@`, `staff@`, `invigilator@`, `student@labcommand.com`, all with password `password123`.

Without Docker: copy `server/.env.example` to `server/.env`. Apply `server/db/schema.sql`, then `migration_00*.sql` in order, then `seed.sql`. Then run `npm start` in `server/` and `uvicorn main:app` in `ai-service/`.

## Tests

| Component | Command | Covers |
|---|---|---|
| server | `npm test` (99 tests) | JWT login and rate limiting; role × endpoint access matrix; booking ownership and 409 on race; command allowlist; Socket.IO handshake auth, room isolation, agent impersonation, kiosk tokens, violation allowlist and debounce (real Socket.IO server and clients); AI-service proxy |
| ai-service | `pytest` (15 tests) | No label leakage; model beats chance on synthetic data (CV ROC-AUC); heuristic fallback; service-date rule; API key; outlier detection |
| agent | `pytest tests` (6 tests) | AppleScript injection regression, message sanitising, command allowlist |
| database | CI job | Schema, all migrations and seed apply cleanly on PostgreSQL 16; the exclusion constraint rejects overlaps |

GitHub Actions runs all of the above plus a client lint and build on every push.

## Project structure

```
server/   app.js (Express app) · index.js (HTTP + Socket.IO bootstrap)
          routes/  middleware/  socket/  utils/  db/ (schema, migrations, seed)  __tests__/
ai-service/  ml.py (model) · main.py (FastAPI) · tests/
agent/       agent.py · tests/
client/      src/pages · src/components · src/context
```
