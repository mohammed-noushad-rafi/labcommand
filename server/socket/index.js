/**
 * Socket.IO wiring.
 *
 * Every connection must authenticate in the handshake (see ./auth.js) and is
 * placed in rooms that decide what it can receive:
 *
 *   ROOMS.USERS            any signed-in user       booking / exam / classroom announcements
 *   ROOMS.MONITORS         admin, staff, invigilator  telemetry, processes, live screens, violations
 *   kiosk:<machineId>      exam screen on that PC  only that machine's lock / violation events
 *                          (needs a signed link from GET /api/exams/:id/kiosk-links)
 *
 * Agents can only report data for the machine their token was issued for —
 * the machineId in event payloads is ignored in favour of the authenticated one.
 */
const { MONITOR_ROLES, identify } = require('./auth');

const ROOMS = { USERS: 'users', MONITORS: 'monitors', kiosk: (id) => `kiosk:${id}` };

const MAX_PROCESSES = 50;

// Which violation types each kind of client is allowed to report. Anything
// else is dropped instead of silently costing the student 5 points.
const BROWSER_VIOLATIONS = new Set(['tab_switch', 'fullscreen_exit', 'clipboard_paste', 'devtools_open', 'right_click']);
const AGENT_VIOLATIONS = new Set(['usb_device', 'multi_monitor', 'new_process', 'concurrent_session', 'inactivity']);

// Ignore repeats of the same violation from one machine within this window
// (e.g. a held-down right click firing dozens of contextmenu events).
const VIOLATION_DEBOUNCE_MS = 3000;

function attachSocketServer(io, { pool, jwtSecret, agentSecret, agentRegistry = new Map() }) {
  io.use((socket, next) => {
    try {
      socket.data.identity = identify(socket.handshake.auth, { jwtSecret, agentSecret });
      next();
    } catch (err) {
      next(new Error('unauthorized'));
    }
  });

  const isMonitor = (socket) =>
    socket.data.identity.kind === 'user' && MONITOR_ROLES.has(socket.data.identity.user.role);

  io.on('connection', (socket) => {
    const identity = socket.data.identity;

    if (identity.kind === 'user') {
      socket.join(ROOMS.USERS);
      if (isMonitor(socket)) socket.join(ROOMS.MONITORS);
      registerViewerHandlers(socket);
    } else if (identity.kind === 'kiosk') {
      socket.join(ROOMS.kiosk(identity.machineId));
      registerKioskHandlers(socket, identity);
    } else if (identity.kind === 'agent') {
      registerAgentHandlers(socket, identity.machineId);
    }

    socket.on('disconnect', () => onDisconnect(socket));
  });

  function registerViewerHandlers(socket) {
    socket.data.watching = new Set();

    socket.on('client:watch', ({ machineId } = {}) => {
      if (!isMonitor(socket)) return;
      const id = Number(machineId);
      socket.data.watching.add(id);
      agentRegistry.get(id)?.emit('command', { type: 'stream_start' });
    });

    socket.on('client:unwatch', ({ machineId } = {}) => {
      const id = Number(machineId);
      socket.data.watching.delete(id);
      agentRegistry.get(id)?.emit('command', { type: 'stream_stop' });
    });
  }

  const lastViolation = new Map(); // `${machineId}:${type}` -> timestamp

  function isDuplicate(machineId, eventType) {
    const key = `${machineId}:${eventType}`;
    const now = Date.now();
    if (now - (lastViolation.get(key) || 0) < VIOLATION_DEBOUNCE_MS) return true;
    lastViolation.set(key, now);
    return false;
  }

  async function recordViolation(machineId, eventType, metadata, sessionId = null) {
    const { processViolation } = require('../utils/trustScore');
    const params = [machineId];
    let sessionFilter = '';
    if (sessionId) { params.push(sessionId); sessionFilter = 'AND ts.session_id = $2'; }
    const { rows } = await pool.query(
      `SELECT ts.session_id, m.hostname
       FROM exam_trust_scores ts
       JOIN exam_sessions es ON es.id = ts.session_id
       JOIN machines m ON m.id = ts.machine_id
       WHERE ts.machine_id = $1 AND es.status = 'active' ${sessionFilter}
       LIMIT 1`,
      params
    );
    if (!rows.length) return; // no active exam for this machine
    await processViolation(rows[0].session_id, machineId, rows[0].hostname, eventType, metadata || {});
  }

  function registerKioskHandlers(socket, { machineId, sessionId }) {
    // Browser-side checks on the student exam page (tab switch, fullscreen
    // exit, paste, devtools, right click).
    socket.on('exam:violation', async ({ eventType, metadata } = {}) => {
      if (!BROWSER_VIOLATIONS.has(eventType) || isDuplicate(machineId, eventType)) return;
      try {
        await recordViolation(machineId, eventType, metadata, sessionId);
      } catch (err) {
        console.error('[exam:violation]', err.message);
      }
    });
  }

  function registerAgentHandlers(socket, machineId) {
    // Wrap handlers so a failing DB query never becomes an unhandled rejection.
    const on = (event, fn) => socket.on(event, async (data = {}) => {
      try { await fn(data); } catch (err) { console.error(`[${event}] machine ${machineId}:`, err.message); }
    });

    on('agent:register', async ({ hostname, ip, os }) => {
      agentRegistry.set(machineId, socket);
      await pool.query(
        `UPDATE machines SET status='online', ip_address=$1, os_info=$2, last_seen=NOW() WHERE id=$3`,
        [ip, os, machineId]
      );
      io.to(ROOMS.MONITORS).emit('machine:status', { machineId, status: 'online', hostname, ip });
    });

    on('agent:telemetry', async ({ cpu, ram, disk, ramTotal, ramUsed, netSent, netRecv }) => {
      await pool.query(
        `INSERT INTO telemetry_snapshots
         (machine_id, cpu_percent, ram_percent, disk_percent, ram_total_gb, ram_used_gb, net_sent_mb, net_recv_mb)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [machineId, cpu, ram, disk, ramTotal, ramUsed, netSent, netRecv]
      );
      await pool.query('UPDATE machines SET last_seen=NOW() WHERE id=$1', [machineId]);
      io.to(ROOMS.MONITORS).emit('machine:telemetry', { machineId, cpu, ram, disk, ramTotal, ramUsed });
    });

    on('agent:processes', async ({ processes }) => {
      if (!Array.isArray(processes)) return;
      const list = processes.slice(0, MAX_PROCESSES);
      if (list.length) {
        // One multi-row INSERT instead of one round trip per process.
        const values = [];
        const params = [];
        list.forEach((p, i) => {
          const b = i * 5;
          values.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5})`);
          params.push(machineId, String(p.name ?? ''), p.pid, p.cpu, p.mem);
        });
        await pool.query(
          `INSERT INTO process_log (machine_id, process_name, pid, cpu_percent, mem_mb) VALUES ${values.join(',')}`,
          params
        );
      }
      io.to(ROOMS.MONITORS).emit('machine:processes', { machineId, processes: list });
    });

    on('agent:screenshot', async ({ image }) => {
      if (typeof image !== 'string') return;
      io.to(ROOMS.MONITORS).emit('exam:screenshot', { machineId, image });
    });

    on('agent:violation', async ({ eventType, metadata }) => {
      if (!AGENT_VIOLATIONS.has(eventType) || isDuplicate(machineId, eventType)) return;
      await recordViolation(machineId, eventType, metadata);
    });
  }

  async function onDisconnect(socket) {
    const identity = socket.data.identity;
    for (const id of socket.data.watching || []) {
      agentRegistry.get(id)?.emit('command', { type: 'stream_stop' });
    }
    if (identity?.kind === 'agent' && agentRegistry.get(identity.machineId) === socket) {
      agentRegistry.delete(identity.machineId);
      try {
        await pool.query("UPDATE machines SET status='offline' WHERE id=$1", [identity.machineId]);
      } catch (err) {
        console.error('[disconnect]', err.message);
      }
      io.to(ROOMS.MONITORS).emit('machine:status', { machineId: identity.machineId, status: 'offline' });
    }
  }

  return { agentRegistry };
}

module.exports = { attachSocketServer, ROOMS, BROWSER_VIOLATIONS, AGENT_VIOLATIONS };
