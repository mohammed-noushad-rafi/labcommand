jest.mock('../db/connection', () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) }));

const request = require('supertest');
const { auth } = require('./helpers');
const { app } = require('../app');

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; delete process.env.AI_SERVICE_URL; });

test('proxies predictions from the AI service with the API key', async () => {
  process.env.AI_SERVICE_URL = 'http://ai:8000/';
  process.env.AI_SERVICE_KEY = 'secret';
  global.fetch = jest.fn().mockResolvedValue({
    ok: true, json: async () => ({ model: 'random_forest', metrics: { cv_roc_auc_mean: 0.8 }, data: [{ id: 1 }] }),
  });
  const res = await request(app).get('/api/predictions/equipment').set(auth('staff'));
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ model: 'random_forest', data: [{ id: 1 }] });
  expect(global.fetch.mock.calls[0][0]).toBe('http://ai:8000/predict/all');
  expect(global.fetch.mock.calls[0][1].headers['X-API-Key']).toBe('secret');
});

test('returns 503 when the AI service is not configured', async () => {
  const res = await request(app).get('/api/predictions/equipment').set(auth('admin'));
  expect(res.status).toBe(503);
});

test('returns 502 when the AI service errors', async () => {
  process.env.AI_SERVICE_URL = 'http://ai:8000';
  global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500 });
  const res = await request(app).get('/api/predictions/machines').set(auth('admin'));
  expect(res.status).toBe(502);
});

test('students cannot see predictions; only admins can retrain', async () => {
  expect((await request(app).get('/api/predictions/equipment').set(auth('student'))).status).toBe(403);
  expect((await request(app).post('/api/predictions/train').set(auth('staff'))).status).toBe(403);
});
