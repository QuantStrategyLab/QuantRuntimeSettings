"""The Azure source package must include every module the digest entrypoint imports."""
import ast
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "python" / "scripts"
WORKFLOW = ROOT / ".github" / "workflows" / "release-digest-package.yml"


def _prepare_block():
    text = WORKFLOW.read_text(encoding="utf-8")
    start = text.index("Prepare the reviewed digest scripts")
    stop = text.index("- uses:", start)
    return text[start:stop]


def _included_modules(block):
    names = set(re.findall(r"python/scripts/([A-Za-z0-9_]+)", block))
    if "azure_timer_digest.py" in block:
        names.add("azure_timer_digest")
    return names


def _startup_modules():
    modules = {path.stem for path in SCRIPTS.glob("*.py")}
    packages = {path.name for path in SCRIPTS.iterdir() if path.is_dir() and (path / "__init__.py").exists()}
    pending = ["azure_timer_digest", "cloud_run_daily_digest"]
    seen = set()
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        seen.add(name)
        path = SCRIPTS / f"{name}.py"
        if not path.exists():
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in tree.body:
            imports = []
            if isinstance(node, ast.Import):
                imports = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                imports = [node.module]
            for module in imports:
                base = module.split(".", 1)[0]
                if base in modules or base in packages:
                    pending.append(base)
    return seen


class DigestReleaseManifestTests(unittest.TestCase):
    def test_manifest_covers_every_module_imported_at_startup(self):
        block = _prepare_block()
        included = _included_modules(block)
        missing = sorted(_startup_modules() - included)
        self.assertEqual(missing, [], f"release manifest omits startup modules: {missing}")

    def test_manifest_ships_the_lifecycle_validator_used_before_configuration(self):
        included = _included_modules(_prepare_block())
        self.assertIn("digest_target_lifecycle", included)
        self.assertIn("notification_candidate_adapter", included)
        self.assertIn("daily_digest_aggregator", included)


if __name__ == "__main__":
    unittest.main()
