from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from repositories import platform_repositories  # noqa: E402


class PlatformRepositoriesTest(unittest.TestCase):
    def test_defaults_give_each_platform_its_own_repository(self):
        repositories = platform_repositories({})
        self.assertEqual(len({r.casefold() for r in repositories.values()}), len(repositories))

    def test_override_that_shares_a_repository_is_rejected(self):
        shared = platform_repositories({})["ibkr"]
        env = {"RUNTIME_SETTINGS_PLATFORM_REPOSITORIES_JSON": json.dumps({"schwab": shared})}
        with self.assertRaisesRegex(ValueError, "must not share repository"):
            platform_repositories(env)

    def test_case_variants_still_count_as_the_same_repository(self):
        shared = platform_repositories({})["ibkr"].upper()
        env = {"RUNTIME_SETTINGS_PLATFORM_REPOSITORIES_JSON": json.dumps({"firstrade": shared})}
        with self.assertRaises(ValueError):
            platform_repositories(env)


if __name__ == "__main__":
    unittest.main()
