#!/usr/bin/env node
// Prints the AGENT_TOKEN for a lab machine. Put it in that machine's agent/.env.
//   AGENT_SECRET=... node scripts/agentToken.js 12
require('dotenv').config();
const { agentTokenFor } = require('../socket/auth');

const id = Number(process.argv[2]);
if (!Number.isInteger(id) || id <= 0) {
  console.error('Usage: node scripts/agentToken.js <machineId>');
  process.exit(1);
}
if (!process.env.AGENT_SECRET) {
  console.error('AGENT_SECRET is not set');
  process.exit(1);
}
console.log(`MACHINE_ID=${id}\nAGENT_TOKEN=${agentTokenFor(id, process.env.AGENT_SECRET)}`);
