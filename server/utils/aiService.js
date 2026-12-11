// Client for the Python AI microservice (ai-service/main.py).
// Server-to-server only: the browser never talks to the AI service directly.
const DEFAULT_TIMEOUT_MS = 8000;

async function callAi(path, { method = 'GET', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const base = process.env.AI_SERVICE_URL;
  if (!base) {
    const err = new Error('AI service not configured');
    err.status = 503;
    throw err;
  }
  const res = await fetch(`${base.replace(/\/$/, '')}${path}`, {
    method,
    headers: { 'X-API-Key': process.env.AI_SERVICE_KEY || '' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const err = new Error(`AI service responded ${res.status}`);
    err.status = 502;
    throw err;
  }
  return res.json();
}

module.exports = { callAi };
