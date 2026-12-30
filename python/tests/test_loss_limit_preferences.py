"""The account contract knows the six loss limits and the three earlier names, nothing else."""
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'python' / 'scripts'))

from target_validators import validate_account_domain  # noqa: E402

PREFERENCES = ['CAPITAL_PRESERVATION', 'BALANCED_COMPOUNDING', 'GROWTH_COMPOUNDING', 'LOSS_LIMIT_15',
               'LOSS_LIMIT_20', 'LOSS_LIMIT_25', 'LOSS_LIMIT_30', 'LOSS_LIMIT_35', 'LOSS_LIMIT_40']


def errors_for(preference):
    errors = []
    validate_account_domain({
        'identity': {'environment': 'DEMO', 'platform_id': 'mt5', 'server': 'synthetic',
                     'account_id_fingerprint': 'sha256:' + '1' * 64, 'lifecycle_id': 'synthetic-1'},
        'policy': {'capital_kind': 'FTMO_SIMULATED', 'product': 'FTMO_CFD_2_STEP', 'phase': 'FREE_TRIAL',
                   'account_type': 'STANDARD', 'style': 'INTRADAY', 'preference': preference,
                   'currency': 'USD', 'source': 'synthetic', 'effective_at': '2026-10-29T00:00:00Z',
                   'valid_until': '2026-11-12T00:00:00Z', 'version': 'v1'}}, errors)
    return errors


def test_published_preferences():
    schema = json.loads((ROOT / 'schemas/runtime-target.schema.json').read_text())['properties']['runtime_target']
    policy = schema['properties']['account_domain']['properties']['policy']
    assert policy['properties']['preference']['enum'] == PREFERENCES


@pytest.mark.parametrize('preference', PREFERENCES)
def test_known_preference(preference):
    assert errors_for(preference) == []


@pytest.mark.parametrize('preference', ['LOSS_LIMIT_50', 'LOSS_LIMIT_5', 'LOSS_LIMIT_', 'LOSS_LIMIT_250', 'COMPOUNDING'])
def test_unknown_preference(preference):
    assert errors_for(preference) == ['runtime_target.account_domain preference is invalid']
