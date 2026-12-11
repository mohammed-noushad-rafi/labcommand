const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
process.env.AGENT_SECRET = process.env.AGENT_SECRET || 'test-agent-secret';

function tokenFor(role, id = 1, extra = {}) {
  return jwt.sign({ id, name: `${role}${id}`, email: `${role}${id}@x.com`, role, ...extra }, process.env.JWT_SECRET);
}

const auth = (role, id) => ({ Authorization: `Bearer ${tokenFor(role, id)}` });

module.exports = { tokenFor, auth };
