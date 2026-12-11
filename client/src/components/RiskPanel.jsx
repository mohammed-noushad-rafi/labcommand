import { useEffect, useState } from 'react';
import api from '../api/axios';

const LEVEL_COLOR = { critical: '#dc2626', high: '#ea580c', medium: '#ca8a04', low: '#16a34a' };

// Equipment ranked by the ML failure-risk model (ai-service via /api/predictions).
export default function RiskPanel() {
  const [state, setState] = useState({ loading: true });

  useEffect(() => {
    api.get('/predictions/equipment')
      .then(r => setState({ data: r.data.data || [], model: r.data.model, metrics: r.data.metrics || {} }))
      .catch(err => setState({ error: err.response?.data?.message || 'AI service unavailable' }));
  }, []);

  if (state.loading) return null;
  if (state.error) {
    return <div style={{ fontSize: 12, color: '#9494a3', marginBottom: 12 }}>Risk model: {state.error}</div>;
  }

  const { data, model, metrics } = state;
  const auc = metrics.cv_roc_auc_mean;

  return (
    <div style={{ background: '#fff', border: '1px solid #ebebf0', borderRadius: 12, padding: 14, marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: '#16161f' }}>Highest failure risk</div>
        <div style={{ fontSize: 11, color: '#9494a3' }}>
          {model === 'random_forest'
            ? `Random forest · ${metrics.rows} items · CV ROC-AUC ${auc}`
            : `Heuristic score (not enough labelled data to train yet)`}
        </div>
      </div>
      <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ color: '#9494a3', textAlign: 'left' }}>
            <th style={{ padding: '4px 0' }}>Equipment</th><th>Lab</th><th>Risk</th><th>Service due</th><th></th>
          </tr>
        </thead>
        <tbody>
          {data.slice(0, 8).map(e => (
            <tr key={e.id} style={{ borderTop: '1px solid #f3f3f6' }}>
              <td style={{ padding: '6px 0', fontWeight: 600 }}>{e.name}</td>
              <td>{e.lab_name}</td>
              <td style={{ color: LEVEL_COLOR[e.risk_level], fontWeight: 700 }}>
                {Math.round(e.failure_risk * 100)}% · {e.risk_level}
              </td>
              <td>{e.days_until_service === 0 ? 'overdue' : `in ${e.days_until_service} d`}</td>
              <td>{e.is_anomaly ? '⚠ unusual profile' : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
