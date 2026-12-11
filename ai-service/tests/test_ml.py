import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

import main
from ml import FEATURES, RiskModel, days_until_service, heuristic_risk, prepare, risk_level


def synthetic(n=120, seed=0):
    """Equipment where heavy use + overdue service genuinely drives faults."""
    rng = np.random.default_rng(seed)
    rows = []
    for i in range(n):
        usage = rng.integers(0, 6000)
        since = rng.integers(0, 400)
        p = 1 / (1 + np.exp(-(usage / 1500 + since / 120 - 4)))
        faulty = rng.random() < p
        rows.append({'id': i, 'name': f'eq{i}', 'category': rng.choice(['Computer', 'Printer', 'AV']),
                     'status': 'faulty' if faulty else 'working', 'usage_hours': usage,
                     'days_since_service': since, 'age_days': rng.integers(30, 2000),
                     'maintenance_count': rng.integers(0, 5), 'recent_complaints': 0,
                     'fault_count': rng.integers(1, 5) if faulty else 0, 'lab_name': 'L1'})
    return rows


def test_label_columns_are_not_features():
    # Regression for target leakage: nothing that defines the label may be an input.
    for leaky in ['status', 'fault_count', 'recent_complaints', 'needs_attention']:
        assert leaky not in FEATURES


def test_prepare_builds_label_and_one_hot():
    df = prepare([{'category': 'Printer', 'status': 'working', 'recent_complaints': 2},
                  {'category': 'Toaster', 'status': 'faulty'},
                  {'category': None, 'status': 'working'}])
    assert df['needs_attention'].tolist() == [1, 1, 0]
    assert df['category'].tolist() == ['Printer', 'Other', 'Other']
    assert df[[f'cat_{c}' for c in ['Printer', 'Other']]].sum().tolist() == [1, 2]


def test_model_learns_signal_better_than_chance():
    model = RiskModel().fit(prepare(synthetic()))
    assert model.mode == 'random_forest'
    assert model.metrics['cv_roc_auc_mean'] > 0.75
    imp = model.metrics['feature_importance']
    assert imp['usage_hours'] + imp['days_since_service'] > imp['age_days'] + imp['maintenance_count']


def test_falls_back_to_heuristic_with_too_little_data():
    model = RiskModel().fit(prepare(synthetic(n=8)))
    assert model.mode == 'heuristic'
    assert 'reason' in model.metrics
    preds = model.predict(prepare(synthetic(n=8)))
    assert all(0 <= p['failure_risk'] <= 1 for p in preds)


def test_falls_back_with_single_class():
    rows = [{**r, 'status': 'working'} for r in synthetic(n=40)]
    assert RiskModel().fit(prepare(rows)).mode == 'heuristic'


def test_predictions_sorted_by_risk():
    model = RiskModel().fit(prepare(synthetic()))
    preds = model.predict(prepare(synthetic(n=30, seed=1)))
    risks = [p['failure_risk'] for p in preds]
    assert risks == sorted(risks, reverse=True)
    assert {'risk_level', 'days_until_service', 'is_anomaly'} <= set(preds[0])


def test_heuristic_increases_with_overdue_service():
    df = prepare([{'category': 'Printer', 'days_since_service': 10},
                  {'category': 'Printer', 'days_since_service': 170}])
    low, high = heuristic_risk(df)
    assert high > low


@pytest.mark.parametrize('p,level', [(0.9, 'critical'), (0.55, 'high'), (0.35, 'medium'), (0.1, 'low')])
def test_risk_level(p, level):
    assert risk_level(p) == level


def test_service_due_shrinks_for_high_risk():
    row = pd.Series({'category': 'Computer', 'days_since_service': 30})
    assert days_until_service(row, 0.0) == 150
    assert days_until_service(row, 1.0) == 60
    assert days_until_service(pd.Series({'category': 'Printer', 'days_since_service': 500}), 0) == 0


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(main, 'API_KEY', 'k')
    monkeypatch.setattr(main, 'load_equipment', lambda: synthetic())
    monkeypatch.setattr(main, 'load_telemetry', lambda: [
        {'machine_id': i, 'avg_cpu': 20 + i, 'avg_ram': 40, 'avg_disk': 50, 'readings': 10} for i in range(8)
    ] + [{'machine_id': 99, 'avg_cpu': 99, 'avg_ram': 98, 'avg_disk': 97, 'readings': 10}])
    with TestClient(main.app) as c:
        yield c


def test_api_requires_key(client):
    assert client.get('/predict/all').status_code == 401
    assert client.get('/health').status_code == 200


def test_api_predict_and_train(client):
    h = {'X-API-Key': 'k'}
    r = client.post('/train', headers=h).json()
    assert r['model'] == 'random_forest'
    data = client.get('/predict/all', headers=h).json()
    assert len(data['data']) == 120 and data['model'] == 'random_forest'


def test_api_machine_anomalies_flags_outlier(client):
    data = client.get('/anomaly/machines', headers={'X-API-Key': 'k'}).json()['data']
    flagged = [d['machine_id'] for d in data if d['is_anomaly']]
    assert 99 in flagged
