jest.mock('../utils/trustScore', () => ({ processViolation: jest.fn().mockResolvedValue(null) }));

const http = require('http');
const { Server } = require('socket.io');
const Client = require('socket.io-client');
const { tokenFor } = require('./helpers');
const { attachSocketServer } = require('../socket');
const { agentTokenFor, kioskTokenFor } = require('../socket/auth');
const { processViolation } = require('../utils/trustScore');

const AGENT_SECRET = process.env.AGENT_SECRET;
let httpServer, io, url, pool, agentRegistry;
const clients = [];

beforeAll((done) => {
  httpServer = http.createServer();
  io = new Server(httpServer);
  global.io = io;
  pool = { query: jest.fn() };
  agentRegistry = new Map();
  attachSocketServer(io, { pool, jwtSecret: process.env.JWT_SECRET, agentSecret: AGENT_SECRET, agentRegistry });
  httpServer.listen(0, () => {
    url = `http://localhost:${httpServer.address().port}`;
    done();
  });
});

afterEach(() => {
  while (clients.length) clients.pop().close();
  pool.query.mockReset();
  pool.query.mockResolvedValue({ rows: [] });
  processViolation.mockClear();
});

afterAll((done) => { io.close(); httpServer.close(done); });

function connect(auth) {
  const c = Client(url, { auth, transports: ['websocket'], reconnection: false, forceNew: true });
  clients.push(c);
  return new Promise((resolve, reject) => {
    c.on('connect', () => resolve(c));
    c.on('connect_error', reject);
  });
}

const user = (role, id = 1) => connect({ token: tokenFor(role, id) });
const agent = (machineId, token = agentTokenFor(machineId, AGENT_SECRET)) => connect({ machineId, agentToken: token });
const nextEvent = (c, ev, ms = 500) => new Promise((resolve) => {
  const t = setTimeout(() => resolve(undefined), ms);
  c.once(ev, (d) => { clearTimeout(t); resolve(d); });
});
const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

describe('handshake authentication', () => {
  test('rejects anonymous connections', async () => {
    await expect(connect({})).rejects.toThrow('unauthorized');
  });

  test('rejects an invalid JWT', async () => {
    await expect(connect({ token: 'garbage' })).rejects.toThrow('unauthorized');
  });

  test('rejects an agent token issued for a different machine', async () => {
    await expect(agent(5, agentTokenFor(6, AGENT_SECRET))).rejects.toThrow('unauthorized');
  });

  test('rejects a kiosk link with a forged token', async () => {
    await expect(connect({ kioskMachineId: 5, sessionId: 1, kioskToken: 'deadbeef' })).rejects.toThrow('unauthorized');
  });

  test('accepts valid users, agents and kiosks', async () => {
    await expect(user('student')).resolves.toBeTruthy();
    await expect(agent(5)).resolves.toBeTruthy();
    await expect(connect({ kioskMachineId: 5, sessionId: 1, kioskToken: kioskTokenFor(1, 5, AGENT_SECRET) }))
      .resolves.toBeTruthy();
  });
});

describe('who receives live machine data', () => {
  test('screenshots reach staff but never students', async () => {
    const staff = await user('staff');
    const student = await user('student', 2);
    const pc = await agent(5);

    const staffGot = nextEvent(staff, 'exam:screenshot');
    const studentGot = nextEvent(student, 'exam:screenshot');
    pc.emit('agent:screenshot', { machineId: 5, image: 'aGVsbG8=' });

    expect(await staffGot).toEqual({ machineId: 5, image: 'aGVsbG8=' });
    expect(await studentGot).toBeUndefined();
  });

  test('an agent cannot report data for another machine', async () => {
    const staff = await user('admin');
    const pc = await agent(5);
    const got = nextEvent(staff, 'machine:telemetry');
    pc.emit('agent:telemetry', { machineId: 99, cpu: 10, ram: 20, disk: 30 });
    expect((await got).machineId).toBe(5);
    expect(pool.query.mock.calls[0][1][0]).toBe(5); // telemetry stored against machine 5
  });

  test('processes are written in one batched INSERT', async () => {
    const pc = await agent(5);
    pc.emit('agent:processes', { processes: [{ name: 'a', pid: 1, cpu: 1, mem: 1 }, { name: 'b', pid: 2, cpu: 2, mem: 2 }] });
    await tick();
    const inserts = pool.query.mock.calls.filter(([sql]) => sql.includes('process_log'));
    expect(inserts).toHaveLength(1);
    expect(inserts[0][1]).toHaveLength(10);
  });

  test('students cannot start a live screen stream', async () => {
    const pc = await agent(5);
    await (pc.emit('agent:register', { hostname: 'pc5' }), tick());
    const cmd = nextEvent(pc, 'command');
    (await user('student')).emit('client:watch', { machineId: 5 });
    expect(await cmd).toBeUndefined();

    const cmd2 = nextEvent(pc, 'command');
    (await user('invigilator', 3)).emit('client:watch', { machineId: 5 });
    expect(await cmd2).toEqual({ type: 'stream_start' });
  });
});

describe('exam violations', () => {
  const activeSession = { rows: [{ session_id: 1, hostname: 'pc5' }] };

  test('browser violations from the kiosk are recorded for its own machine and session', async () => {
    pool.query.mockResolvedValue(activeSession);
    const kiosk = await connect({ kioskMachineId: 5, sessionId: 1, kioskToken: kioskTokenFor(1, 5, AGENT_SECRET) });
    kiosk.emit('exam:violation', { machineId: 77, eventType: 'tab_switch' });
    await tick();
    expect(processViolation).toHaveBeenCalledWith(1, 5, 'pc5', 'tab_switch', {});
  });

  test('unknown violation types are ignored', async () => {
    pool.query.mockResolvedValue(activeSession);
    const kiosk = await connect({ kioskMachineId: 6, sessionId: 1, kioskToken: kioskTokenFor(1, 6, AGENT_SECRET) });
    kiosk.emit('exam:violation', { eventType: 'usb_device' }); // agent-only type
    kiosk.emit('exam:violation', { eventType: 'made_up' });
    await tick();
    expect(processViolation).not.toHaveBeenCalled();
  });

  test('rapid duplicates are debounced', async () => {
    pool.query.mockResolvedValue(activeSession);
    const kiosk = await connect({ kioskMachineId: 7, sessionId: 1, kioskToken: kioskTokenFor(1, 7, AGENT_SECRET) });
    for (let i = 0; i < 5; i++) kiosk.emit('exam:violation', { eventType: 'right_click' });
    await tick(100);
    expect(processViolation).toHaveBeenCalledTimes(1);
  });

  test('agent hardware violations are recorded', async () => {
    pool.query.mockResolvedValue(activeSession);
    const pc = await agent(8);
    pc.emit('agent:violation', { eventType: 'usb_device', metadata: { mountpoint: '/Volumes/X' } });
    await tick();
    expect(processViolation).toHaveBeenCalledWith(1, 8, 'pc5', 'usb_device', { mountpoint: '/Volumes/X' });
  });
});

test('agent disconnect marks the machine offline for monitors', async () => {
  const staff = await user('staff');
  const pc = await agent(9);
  pc.emit('agent:register', { hostname: 'pc9' });
  await tick();
  const status = nextEvent(staff, 'machine:status');
  pc.close();
  expect(await status).toEqual({ machineId: 9, status: 'offline' });
  expect(agentRegistry.has(9)).toBe(false);
});
