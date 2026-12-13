"""Regression tests for the drawing gallery cloud-sync section."""
import hashlib
import json
import unittest

import app


class DrawingSyncPartTests(unittest.TestCase):
    def test_drawings_are_an_allowed_sync_section(self):
        self.assertEqual(
            app._normalize_sync_part_names("drawings,sessions,drawings,unknown"),
            ["drawings", "sessions"],
        )

    def test_drawing_gallery_is_included_in_the_sync_manifest(self):
        gallery = {
            "version": 2,
            "activeId": "page-1",
            "pages": [{"id": "page-1", "name": "A", "document": {"graphs": []}}],
            "deletedPageIds": {},
        }
        manifest = app._sync_manifest_from_data({"drawings": gallery})
        payload = json.dumps(
            gallery, ensure_ascii=False, separators=(",", ":"), sort_keys=True
        ).encode("utf-8")
        self.assertEqual(manifest["drawings"]["hash"], hashlib.sha256(payload).hexdigest())
        self.assertEqual(manifest["drawings"]["bytes"], len(payload))

    def test_legacy_accounts_receive_a_stable_empty_drawing_manifest(self):
        manifest = app._sync_manifest_from_data({"sessions": {}, "learning": {}})
        self.assertIn("drawings", manifest)
        self.assertEqual(manifest["drawings"]["bytes"], 4)
        self.assertEqual(
            manifest["drawings"]["hash"],
            hashlib.sha256(b"null").hexdigest(),
        )


if __name__ == "__main__":
    unittest.main()
