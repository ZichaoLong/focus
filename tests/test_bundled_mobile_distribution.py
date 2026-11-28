"""Content-pinned local distribution must be usable with Git unavailable."""
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, mock

from bot.installation.mobile_distribution import AndroidRelease, mobile_cache, mobile_channels


class BundledDistributionTests(TestCase):
    def test_offline_check_download_and_tamper(self):
        data = b"apk"
        digest = hashlib.sha256(data).hexdigest()
        release = AndroidRelease("org.fixture.mobile", "1.0", 1, "a" * 40, digest, "b" * 64, len(data))
        with TemporaryDirectory() as tmp, mock.patch.dict("os.environ", {"FOCUS_ANDROID_BUNDLE_DIR": tmp}):
            base = Path(tmp)
            (base / "release.json").write_text(json.dumps(asdict(release)))
            apk = base / (digest + ".apk")
            apk.write_bytes(data)
            source = mobile_cache()
            self.assertEqual(mobile_channels(), ("bundled",))
            self.assertEqual(source.check("bundled")["release"], asdict(release))
            self.assertEqual(source.apk(digest), apk)
            with self.assertRaises(ValueError):
                source.check("stable")
            with self.assertRaises(FileNotFoundError):
                source.apk("../other")
            apk.write_bytes(b"bad")
            with self.assertRaisesRegex(ValueError, "checksum"):
                source.check("bundled")
