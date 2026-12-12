from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch


host = runpy.run_path(str(Path(__file__).resolve().parents[1] / "native" / "youtube-host.py"))
open_folder = host["open_folder"]


class OpenFolderTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.sub = self.root / "分P-周末"
        self.sub.mkdir()
        self.request = {"folderPath": str(self.root), "relativeName": "分P-周末/第一集 (2).mp4"}
        launcher = patch("os.startfile", create=True)
        self.launch = launcher.start()
        self.addCleanup(launcher.stop)

    def test_opens_containing_directory_only(self):
        self.assertTrue(open_folder(self.request)["opened"])
        self.launch.assert_called_once_with(str(self.sub), "explore")

    def test_first_use_and_cancel(self):
        request = dict(self.request, folderPath="", folderName=self.root.name)
        with patch.dict(open_folder.__globals__, choose_folder=lambda *_: None):
            self.assertTrue(open_folder(request)["canceled"])
        self.launch.assert_not_called()
        with patch.dict(open_folder.__globals__, choose_folder=lambda *_: self.root):
            self.assertEqual(open_folder(request)["folderPath"], str(self.root))
        self.launch.assert_called_once_with(str(self.sub), "explore")

    def test_rejects_invalid_destinations(self):
        for name in ("", "../file", "/file", "C:/file", r"..\file", "missing/file"):
            with self.subTest(name=name):
                self.assertIn("error", open_folder(dict(self.request, relativeName=name)))
        self.launch.assert_not_called()
