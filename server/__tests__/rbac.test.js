jest.mock('../db/connection', () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) }));

const request = require('supertest');
const { auth } = require('./helpers');
const { app } = require('../app');

// [method, path, roles that must be allowed]
const MATRIX = [
  ['post', '/api/exams', ['admin', 'staff', 'invigilator']],
  ['post', '/api/exams/1/start', ['admin', 'staff', 'invigilator']],
  ['post', '/api/classroom/broadcast', ['admin', 'staff', 'invigilator']],
  ['get', '/api/machines', ['admin', 'staff', 'invigilator']],
  ['post', '/api/labs', ['admin']],
  ['delete', '/api/labs/1', ['admin']],
  ['post', '/api/equipment', ['admin', 'staff']],
  ['delete', '/api/equipment/1', ['admin', 'staff']],
  ['post', '/api/inventory', ['admin', 'staff']],
  ['get', '/api/maintenance', ['admin', 'staff']],
  ['put', '/api/complaints/1', ['admin', 'staff']],
  ['post', '/api/assistant/chat', ['admin', 'staff']],
  ['get', '/api/dashboard/summary', ['admin', 'staff']],
  ['get', '/api/users', ['admin']],
  ['get', '/api/auditlog', ['admin']],
];
const ROLES = ['admin', 'staff', 'invigilator', 'student'];

describe.each(MATRIX)('%s %s', (method, path, allowed) => {
  test.each(ROLES)('role %s', async (role) => {
    const res = await request(app)[method](path).set(auth(role)).send({});
    if (allowed.includes(role)) {
      expect(res.status).not.toBe(403);
    } else {
      expect(res.status).toBe(403);
    }
  });
});

describe('endpoints every signed-in user needs', () => {
  test.each([['get', '/api/labs'], ['get', '/api/equipment'], ['get', '/api/booking'], ['get', '/api/complaints']])(
    'student can %s %s', async (method, path) => {
      const res = await request(app)[method](path).set(auth('student'));
      expect(res.status).not.toBe(403);
    });
});
