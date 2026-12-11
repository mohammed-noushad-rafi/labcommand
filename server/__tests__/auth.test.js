process.env.LOGIN_RATE_LIMIT = '3';
jest.mock('../db/connection', () => ({ query: jest.fn() }));

const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db/connection');
require('./helpers');
const { app } = require('../app');

describe('POST /api/auth/login', () => {
  let hash;
  beforeAll(async () => { hash = await bcrypt.hash('correct-horse', 4); });
  beforeEach(() => pool.query.mockReset());

  const userRow = () => ({ id: 7, name: 'Asha', email: 'asha@x.com', role: 'staff', department: 'CS', password: hash });

  test('returns a signed JWT carrying the role', async () => {
    pool.query.mockResolvedValueOnce({ rows: [userRow()] }).mockResolvedValue({ rows: [] });
    const res = await request(app).post('/api/auth/login')
      .set('X-Forwarded-For', '10.0.0.1')
      .send({ email: 'asha@x.com', password: 'correct-horse' });
    expect(res.status).toBe(200);
    const payload = jwt.verify(res.body.token, process.env.JWT_SECRET);
    expect(payload).toMatchObject({ id: 7, role: 'staff' });
    expect(res.body.user.password).toBeUndefined();
  });

  test('rejects a wrong password with 401', async () => {
    pool.query.mockResolvedValueOnce({ rows: [userRow()] });
    const res = await request(app).post('/api/auth/login').send({ email: 'asha@x.com', password: 'nope' });
    expect(res.status).toBe(401);
  });

  test('rejects missing fields with 400', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'asha@x.com' });
    expect(res.status).toBe(400);
  });

  test('rate-limits repeated attempts', async () => {
    pool.query.mockResolvedValue({ rows: [] });
    // The three tests above already used 3 attempts from this IP.
    const res = await request(app).post('/api/auth/login').send({ email: 'x@x.com', password: 'x' });
    expect(res.status).toBe(429);
  });
});

describe('verifyToken', () => {
  test('rejects requests without a token', async () => {
    const res = await request(app).get('/api/labs');
    expect(res.status).toBe(401);
  });

  test('rejects a token signed with a different secret', async () => {
    const forged = jwt.sign({ id: 1, role: 'admin' }, 'not-the-secret');
    const res = await request(app).get('/api/labs').set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });
});
