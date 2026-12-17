"""Tests for required_schema_example default contract.

The lab's `required_schema_example()` is the schema floor for normalized
creative payloads. Its `nextCreativeMoves` default used to be a single
{priority: medium, action: unknown, why: unknown} move which the renderer
turned into a lone "MED" pill with no copy. The default is now an empty
list so consumers can show no section at all when the model produced no
moves.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(ROOT))

from gemma_video_lab.cli import required_schema_example  # noqa: E402


class RequiredSchemaExampleTests(unittest.TestCase):
    def test_next_creative_moves_default_is_empty_list(self) -> None:
        schema = required_schema_example()
        self.assertIn("nextCreativeMoves", schema)
        self.assertEqual(schema["nextCreativeMoves"], [])

    def test_other_sections_remain_dict_shaped(self) -> None:
        schema = required_schema_example()
        # Sanity: we didn't accidentally clear out adjacent sections.
        self.assertIn("creativeVerdict", schema)
        self.assertIsInstance(schema["creativeVerdict"], dict)
        self.assertIn("audioIntelligence", schema)
        self.assertIsInstance(schema["audioIntelligence"], dict)
        self.assertIn("source", schema)
        self.assertIsInstance(schema["source"], dict)


if __name__ == "__main__":
    unittest.main()
