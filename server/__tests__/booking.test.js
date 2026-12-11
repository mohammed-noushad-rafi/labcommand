jest.mock('../db/connection', () => ({ query: jest.fn() }));

const request = require('supertest');
const pool = require('../db/connection');
const { auth } = require('./helpers');
const { app } = require('../app');

beforeEach(() => pool.query.mockReset());

describe('PUT /api/booking/:id/cancel', () => {
  test('student cannot cancel someone else\'s booking', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ id: 5, user_id: 99, assigned_to: null }] });
    const res = await request(app).put('/api/booking/5/cancel').set(auth('student', 1));
    expect(res.status).toBe(403);
    expect(pool.query).toHaveBeenCalledTimes(1); // no UPDATE issued
  });

  test('student can cancel their own booking', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ id: 5, user_id: 1, assigned_to: null }] })
      .mockResolvedValue({ rows: [] });
    const res = await request(app).put('/api/booking/5/cancel').set(auth('student', 1));
    expect(res.status).toBe(200);
    expect(pool.query.mock.calls[1][0]).toMatch(/UPDATE slots SET status='cancelled'/);
  });

  test('staff can cancel any booking', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ id: 5, user_id: 99, assigned_to: null }] })
      .mockResolvedValue({ rows: [] });
    const res = await request(app).put('/api/booking/5/cancel').set(auth('staff', 2));
    expect(res.status).toBe(200);
  });

  test('404 for unknown booking', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).put('/api/booking/404/checkin').set(auth('student', 1));
    expect(res.status).toBe(404);
  });
});

describe('POST /api/booking', () => {
  const body = { lab_id: 1, date: '2026-12-14', start_time: '10:00', end_time: '11:00', purpose: 'Lab' };

  test('rejects an overlap found by the pre-check', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ id: 3 }] });
    const res = await request(app).post('/api/booking').set(auth('staff')).send(body);
    expect(res.status).toBe(400);
  });

  test('maps the DB exclusion-constraint race (23P01) to 409', async () => {
    const raceErr = Object.assign(new Error('conflicting key value violates exclusion constraint'), { code: '23P01' });
    pool.query
      .mockResolvedValueOnce({ rows: [] })                 // pre-check passes
      .mockResolvedValueOnce({ rows: [{ name: 'Lab 1' }] }) // lab name
      .mockRejectedValueOnce(raceErr);                      // insert loses the race
    const res = await request(app).post('/api/booking').set(auth('staff')).send(body);
    expect(res.status).toBe(409);
  });
});
