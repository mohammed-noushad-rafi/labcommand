jest.mock('../db/connection', () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) }));

const request = require('supertest');
const { auth } = require('./helpers');
const { app } = require('../app');

const agent = { emit: jest.fn() };
beforeEach(() => {
  agent.emit.mockReset();
  global.agentRegistry = new Map([[3, agent]]);
});

test('rejects unknown command types', async () => {
  const res = await request(app).post('/api/commands/3').set(auth('admin')).send({ type: 'rm -rf' });
  expect(res.status).toBe(400);
  expect(agent.emit).not.toHaveBeenCalled();
});

test('requires text for message commands and truncates it', async () => {
  expect((await request(app).post('/api/commands/3').set(auth('admin')).send({ type: 'message' })).status).toBe(400);
  const res = await request(app).post('/api/commands/3').set(auth('admin')).send({ type: 'message', content: 'x'.repeat(1000) });
  expect(res.status).toBe(200);
  expect(agent.emit.mock.calls[0][1].content).toHaveLength(300);
});

test('404 when the machine is offline', async () => {
  const res = await request(app).post('/api/commands/8').set(auth('staff')).send({ type: 'lock' });
  expect(res.status).toBe(404);
});

test('forwards allowed commands to the agent', async () => {
  const res = await request(app).post('/api/commands/3').set(auth('staff')).send({ type: 'lock' });
  expect(res.status).toBe(200);
  expect(agent.emit).toHaveBeenCalledWith('command', { type: 'lock', content: undefined });
});

test('students cannot send commands', async () => {
  const res = await request(app).post('/api/commands/3').set(auth('student')).send({ type: 'shutdown' });
  expect(res.status).toBe(403);
});
