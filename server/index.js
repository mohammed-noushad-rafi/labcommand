const http = require('http');
const dns = require('dns');
const { Server } = require('socket.io');
require('dotenv').config();

const { app, corsOriginCheck } = require('./app');
const { attachSocketServer } = require('./socket');
const pool = require('./db/connection');

// Railway's network has broken outbound IPv6 routing to some external hosts
// (observed with Gmail's SMTP servers, ENETUNREACH). Prefer IPv4 app-wide.
dns.setDefaultResultOrder('ipv4first');

// Safety net: log unhandled rejections instead of crashing every connected
// agent and browser because of one bad query.
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err);
});

for (const key of ['JWT_SECRET', 'AGENT_SECRET']) {
  if (!process.env[key]) {
    console.error(`${key} is not set — refusing to start. See server/.env.example.`);
    process.exit(1);
  }
}

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: corsOriginCheck, methods: ['GET', 'POST'] },
  maxHttpBufferSize: 2e6, // screenshots are ~30-60 KB; reject anything absurd
});

const agentRegistry = new Map();
attachSocketServer(io, {
  pool,
  jwtSecret: process.env.JWT_SECRET,
  agentSecret: process.env.AGENT_SECRET,
  agentRegistry,
});

// Route handlers and utils emit through these (see socket/index.js for rooms).
global.io = io;
global.agentRegistry = agentRegistry;

const { startBookingScheduler } = require('./utils/bookingScheduler');
startBookingScheduler();

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => console.log(`LabCommand server running on http://localhost:${PORT}`));
