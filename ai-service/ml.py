"""
Equipment risk model for LabCommand.

What changed and why
--------------------
The original model trained a RandomForestRegressor with ``y = days_since_service``
while also feeding ``days_since_service`` in as a feature, then presented the
output as "days until service". The model was copying an input column back out
(target leakage), so the "prediction" carried no information.

The service now answers two separate questions:

1. **Failure risk (ML).** A RandomForestClassifier estimates the probability
   that a piece of equipment *needs attention* — it is currently faulty / under
   maintenance or has had a complaint in the last 90 days. The label columns
   (status, fault_count, complaint counts) are deliberately *not* features.
   Quality is reported with stratified cross-validated ROC-AUC. If there is not
   enough labelled data (too few rows or only one class) the service falls back
   to a transparent heuristic and says so in the response.

2. **Next service date (rule).** A per-category service interval, shortened for
   high-risk items. This is a documented rule, not an ML prediction.

An IsolationForest additionally flags unusual equipment profiles.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest, RandomForestClassifier
from sklearn.model_selection import StratifiedKFold, cross_val_score

CATEGORIES = ['Computer', 'Printer', 'Network', 'AV', 'Power', 'Instrument', 'Other']
FEATURES = ['usage_hours', 'days_since_service', 'maintenance_count', 'age_days'] + [
    f'cat_{c}' for c in CATEGORIES
]

# Recommended service interval in days, per category.
SERVICE_INTERVAL_DAYS = {
    'Computer': 180, 'Printer': 90, 'Network': 180, 'AV': 120,
    'Power': 90, 'Instrument': 120, 'Other': 180,
}

MIN_TRAINING_ROWS = 20
MIN_PER_CLASS = 3


def prepare(items: list[dict]) -> pd.DataFrame:
    """Raw DB rows -> clean frame with numeric features, one-hot category and label."""
    df = pd.DataFrame(items).copy()
    for col, default in [('usage_hours', 0), ('days_since_service', 365), ('maintenance_count', 0),
                         ('age_days', 365), ('recent_complaints', 0), ('fault_count', 0)]:
        if col not in df:
            df[col] = default
        df[col] = pd.to_numeric(df[col], errors='coerce').fillna(default).clip(lower=0)
    df['category'] = df.get('category', pd.Series(['Other'] * len(df))).fillna('Other')
    df.loc[~df['category'].isin(CATEGORIES), 'category'] = 'Other'
    for c in CATEGORIES:
        df[f'cat_{c}'] = (df['category'] == c).astype(int)
    status = df.get('status', pd.Series(['working'] * len(df))).fillna('working')
    df['needs_attention'] = (status.isin(['faulty', 'maintenance']) | (df['recent_complaints'] > 0)).astype(int)
    return df


def heuristic_risk(df: pd.DataFrame) -> np.ndarray:
    """Transparent fallback score in [0, 1] when there is too little data to train."""
    interval = df['category'].map(SERVICE_INTERVAL_DAYS).fillna(180)
    overdue = (df['days_since_service'] / interval).clip(0, 2) / 2      # 0..1
    usage = (df['usage_hours'] / 5000).clip(0, 1)                      # 5000h ~ heavy use
    age = (df['age_days'] / (5 * 365)).clip(0, 1)                       # 5 years ~ old
    return (0.5 * overdue + 0.3 * usage + 0.2 * age).to_numpy()


def risk_level(p: float) -> str:
    if p >= 0.7:
        return 'critical'
    if p >= 0.5:
        return 'high'
    if p >= 0.3:
        return 'medium'
    return 'low'


def days_until_service(row: pd.Series, risk: float) -> int:
    """Rule: category interval, shortened by up to 50% for high-risk equipment."""
    interval = SERVICE_INTERVAL_DAYS.get(row['category'], 180) * (1 - 0.5 * risk)
    return int(max(0, round(interval - row['days_since_service'])))


@dataclass
class RiskModel:
    classifier: RandomForestClassifier | None = None
    anomaly: IsolationForest | None = None
    metrics: dict = field(default_factory=dict)

    @property
    def mode(self) -> str:
        return 'random_forest' if self.classifier is not None else 'heuristic'

    def fit(self, df: pd.DataFrame) -> 'RiskModel':
        self.classifier, self.anomaly = None, None
        y = df['needs_attention']
        counts = y.value_counts()
        self.metrics = {'rows': int(len(df)), 'positives': int(counts.get(1, 0)),
                        'negatives': int(counts.get(0, 0))}

        if len(df) >= 10:
            self.anomaly = IsolationForest(contamination=0.1, random_state=42).fit(df[FEATURES])

        if len(df) < MIN_TRAINING_ROWS or counts.min() < MIN_PER_CLASS or len(counts) < 2:
            self.metrics['reason'] = (f'need >= {MIN_TRAINING_ROWS} rows and >= {MIN_PER_CLASS} '
                                      'examples of each class; using heuristic')
            return self

        clf = RandomForestClassifier(n_estimators=200, max_depth=6, min_samples_leaf=2,
                                     class_weight='balanced', random_state=42)
        folds = int(min(5, counts.min()))
        cv = StratifiedKFold(n_splits=folds, shuffle=True, random_state=42)
        auc = cross_val_score(clf, df[FEATURES], y, cv=cv, scoring='roc_auc')
        self.metrics.update({'cv_folds': folds, 'cv_roc_auc_mean': round(float(auc.mean()), 3),
                             'cv_roc_auc_std': round(float(auc.std()), 3)})
        self.classifier = clf.fit(df[FEATURES], y)
        self.metrics['feature_importance'] = {
            f: round(float(v), 3) for f, v in zip(FEATURES, clf.feature_importances_) if not f.startswith('cat_')
        }
        return self

    def predict(self, df: pd.DataFrame) -> list[dict]:
        if self.classifier is not None:
            risk = self.classifier.predict_proba(df[FEATURES])[:, 1]
        else:
            risk = heuristic_risk(df)
        is_anomaly = (self.anomaly.predict(df[FEATURES]) == -1) if self.anomaly is not None else np.zeros(len(df), bool)

        out = []
        for i, (_, row) in enumerate(df.iterrows()):
            r = float(risk[i])
            out.append({
                'id': int(row['id']) if 'id' in row and pd.notna(row['id']) else None,
                'name': row.get('name'),
                'category': row['category'],
                'lab_name': row.get('lab_name') or '',
                'status': row.get('status'),
                'usage_hours': int(row['usage_hours']),
                'days_since_service': int(row['days_since_service']),
                'failure_risk': round(r, 3),
                'risk_level': risk_level(r),
                'days_until_service': days_until_service(row, r),
                'is_anomaly': bool(is_anomaly[i]),
            })
        out.sort(key=lambda x: (-x['failure_risk'], x['days_until_service']))
        return out
