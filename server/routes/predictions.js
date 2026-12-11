const express     = require('express');
const router      = express.Router();
const verifyToken = require('../middleware/verifyToken');
const checkRole   = require('../middleware/checkRole');
const { MANAGERS, ADMIN_ONLY } = require('../middleware/roles');
const { callAi }  = require('../utils/aiService');

router.use(verifyToken);
router.use(checkRole(...MANAGERS));

const fail = (res, err) =>
  res.status(err.status || 502).json({ success: false, message: `AI service unavailable: ${err.message}` });

// Equipment ranked by predicted failure risk, with the model's validation metrics.
router.get('/equipment', async (req, res) => {
  try {
    const out = await callAi('/predict/all');
    res.json({ success: true, model: out.model, metrics: out.metrics, data: out.data });
  } catch (err) { fail(res, err); }
});

// Lab PCs whose last-hour CPU/RAM/disk profile is unusual.
router.get('/machines', async (req, res) => {
  try {
    const out = await callAi('/anomaly/machines');
    res.json({ success: true, data: out.data });
  } catch (err) { fail(res, err); }
});

router.post('/train', checkRole(...ADMIN_ONLY), async (req, res) => {
  try {
    const out = await callAi('/train', { method: 'POST', timeoutMs: 30000 });
    res.json({ success: true, model: out.model, metrics: out.metrics });
  } catch (err) { fail(res, err); }
});

module.exports = router;
