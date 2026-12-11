const express = require('express');
const cors    = require('cors');
require('dotenv').config();

// CLIENT_URL supports one or more comma-separated origins, e.g.
// "http://localhost:5173,http://10.71.41.157:5173" — add every address the
// web app is actually served from (dev machine, LAN IP, eventual production
// domain). A "*" wildcard is deliberately not supported here: it would
// accept requests from any website, not just this app, and is invalid
// alongside credentials:true anyway (browsers reject that combination).
const allowedOrigins = (process.env.CLIENT_URL || '')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

const corsOriginCheck = (origin, callback) => {
  // requests with no Origin header (server-to-server, curl, the Python agent)
  // aren't subject to browser CORS at all — always allow those through.
  if (!origin) return callback(null, true);
  if (allowedOrigins.includes(origin)) return callback(null, true);
  callback(new Error(`Origin ${origin} not allowed by CORS`));
};

const app = express();
app.disable('x-powered-by');

app.use(cors({ origin: corsOriginCheck, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

app.use('/api/auth',      require('./routes/auth'));
app.use('/api/labs',      require('./routes/labs'));
app.use('/api/machines',  require('./routes/machines'));
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/alerts',    require('./routes/alerts'));
app.use('/api/commands', require('./routes/commands'));
app.use('/api/equipment',   require('./routes/equipment'));
app.use('/api/maintenance', require('./routes/maintenance'));
app.use('/api/complaints',  require('./routes/complaints'));
app.use('/api/inventory',   require('./routes/inventory'));
app.use('/api/exams', require('./routes/exams'));
app.use('/api/booking',  require('./routes/booking'));
app.use('/api/users',    require('./routes/users'));
app.use('/api/emaillog', require('./routes/emaillog'));
app.use('/api/auditlog', require('./routes/auditlog'));
app.use('/api/analytics', require('./routes/analytics'));
app.use('/api/classroom', require('./routes/classroom'));
app.use('/api/assistant', require('./routes/assistant'));
app.use('/api/predictions', require('./routes/predictions'));
app.get('/', (req, res) => res.json({ success: true, message: 'LabCommand API running' }));

app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ success: false, message: 'Server error' });
});

module.exports = { app, corsOriginCheck };
