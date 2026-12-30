"""The account contract knows the six loss limits and the three earlier names, nothing else."""
import json
import sys
import unittest
from pathlib import Path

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


class LossLimitPreferences(unittest.TestCase):
    def test_published(self):
        schema = json.loads((ROOT / 'schemas/runtime-target.schema.json').read_text())['properties']['runtime_target']
        policy = schema['properties']['account_domain']['properties']['policy']
        self.assertEqual(policy['properties']['preference']['enum'], PREFERENCES)

    def test_known(self):
        for preference in PREFERENCES:
            self.assertEqual(errors_for(preference), [], preference)

    def test_unknown(self):
        for preference in ('LOSS_LIMIT_50', 'LOSS_LIMIT_5', 'LOSS_LIMIT_', 'LOSS_LIMIT_250', 'COMPOUNDING'):
            self.assertEqual(errors_for(preference), ['runtime_target.account_domain preference is invalid'], preference)


if __name__ == '__main__':
    unittest.main()
