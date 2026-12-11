"""LabCommand AI service: equipment failure-risk model and machine telemetry anomalies."""
import os
from contextlib import asynccontextmanager

import pandas as pd
import psycopg2
import psycopg2.extras
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException
from sklearn.ensemble import IsolationForest

from ml import RiskModel, prepare

load_dotenv()

API_KEY = os.getenv('AI_SERVICE_KEY', '')

EQUIPMENT_SQL = """
    SELECT e.id, e.name, e.category, e.status, e.usage_hours, e.fault_count,
           COALESCE(CURRENT_DATE - e.last_service_date, 365)              AS days_since_service,
           COALESCE(CURRENT_DATE - e.purchase_date, 365)                  AS age_days,
           COUNT(DISTINCT m.id)                                           AS maintenance_count,
           COUNT(DISTINCT c.id) FILTER (WHERE c.created_at >= NOW() - INTERVAL '90 days') AS recent_complaints,
           l.name AS lab_name
    FROM equipment e
    LEFT JOIN maintenance m ON m.equipment_id = e.id AND m.status = 'completed'
    LEFT JOIN complaints c ON c.equipment_id = e.id
    LEFT JOIN labs l ON e.lab_id = l.id
    GROUP BY e.id, l.name
"""

TELEMETRY_SQL = """
    SELECT machine_id,
           ROUND(AVG(cpu_percent)::numeric, 1)  AS avg_cpu,
           ROUND(AVG(ram_percent)::numeric, 1)  AS avg_ram,
           ROUND(AVG(disk_percent)::numeric, 1) AS avg_disk,
           COUNT(*)::int AS readings
    FROM telemetry_snapshots
    WHERE recorded_at >= NOW() - INTERVAL '1 hour'
    GROUP BY machine_id
    HAVING COUNT(*) >= 2
"""


def get_db():
    if os.getenv('DATABASE_URL'):
        return psycopg2.connect(os.environ['DATABASE_URL'])
    return psycopg2.connect(
        host=os.getenv('DB_HOST', 'localhost'), port=os.getenv('DB_PORT', '5432'),
        dbname=os.getenv('DB_NAME', 'labcommand'), user=os.getenv('DB_USER', 'postgres'),
        password=os.getenv('DB_PASS', ''),
    )


def fetch(sql):
    conn = get_db()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql)
            return [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()


def load_equipment():
    return fetch(EQUIPMENT_SQL)


def load_telemetry():
    return fetch(TELEMETRY_SQL)


model = RiskModel()


def retrain():
    items = load_equipment()
    if items:
        model.fit(prepare(items))
    return model


@asynccontextmanager
async def lifespan(app):
    try:
        retrain()
    except Exception as e:  # DB may not be up yet; /train can be called later
        print(f'[ai-service] initial training skipped: {e}')
    yield


app = FastAPI(title='LabCommand AI Service', version='2.0.0', lifespan=lifespan)


def require_key(x_api_key: str = Header(default='')):
    # Called only by the Node API (server-to-server); no browser CORS needed.
    if API_KEY and x_api_key != API_KEY:
        raise HTTPException(status_code=401, detail='Invalid API key')


@app.get('/health')
def health():
    return {'status': 'ok', 'model': model.mode, 'metrics': model.metrics}


@app.get('/predict/all', dependencies=[Depends(require_key)])
def predict_all():
    items = load_equipment()
    if not items:
        return {'model': model.mode, 'data': []}
    return {'model': model.mode, 'metrics': model.metrics, 'data': model.predict(prepare(items))}


@app.post('/train', dependencies=[Depends(require_key)])
def train():
    retrain()
    return {'model': model.mode, 'metrics': model.metrics}


def machine_anomalies(rows):
    if len(rows) < 5:  # IsolationForest on a handful of points is noise
        return [{**r, 'is_anomaly': False} for r in rows]
    df = pd.DataFrame(rows)
    X = df[['avg_cpu', 'avg_ram', 'avg_disk']].astype(float).fillna(0)
    pred = IsolationForest(contamination=0.1, random_state=42).fit_predict(X)
    return [{**{k: (float(v) if k.startswith('avg_') else v) for k, v in r.items()}, 'is_anomaly': bool(p == -1)}
            for r, p in zip(rows, pred)]


@app.get('/anomaly/machines', dependencies=[Depends(require_key)])
def anomaly_machines():
    return {'data': machine_anomalies(load_telemetry())}
