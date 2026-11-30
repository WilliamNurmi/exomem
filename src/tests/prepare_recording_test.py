import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path


@unittest.skipUnless(
    shutil.which("ffprobe"), "optional recording adapter needs ffprobe"
)
class LooseRecordingTest(unittest.TestCase):
    def test_original_identity_replay_and_revised_transcript(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            inputs = [root / provider / "memo.wav" for provider in ("desktop", "phone")]
            transcript = root / "transcript.json"
            transcript.write_text(
                json.dumps(
                    {"segments": [{"start": 0, "end": 1, "text": "Meet at noon."}]}
                )
            )
            archive = root / "archive"

            def prepare(source):
                subprocess.run(
                    [
                        sys.executable,
                        "src/scripts/prepare-recording.py",
                        str(source),
                        str(transcript),
                        "test-engine",
                        "test-model",
                    ],
                    check=True,
                    capture_output=True,
                    env={
                        **os.environ,
                        "DATA_DIR": str(archive),
                        "RECORDINGS_HANDOFF_DIR": "",
                    },
                )

            for index, source in enumerate(inputs):
                source.parent.mkdir()
                with wave.open(str(source), "wb") as wav:
                    wav.setparams((1, 1, 8000, 8000, "NONE", ""))
                    wav.writeframes(bytes([128 + index]) * 8000)
                prepare(source)

            artifacts = sorted(
                (archive / "recordings/transcripts/loose").glob("*.transcript.json")
            )
            self.assertEqual(len(artifacts), 2)
            originals = [path.read_bytes() for path in artifacts]
            renamed = root / "renamed.wav"
            shutil.copyfile(inputs[0], renamed)
            prepare(renamed)
            self.assertEqual([path.read_bytes() for path in artifacts], originals)
            for path in artifacts:
                record = json.loads(path.read_text())
                self.assertEqual(record["recording"]["basename"], "memo.wav")
                self.assertEqual(
                    record["recording"]["recordedAt"]["source"], "file_mtime"
                )
                self.assertTrue(Path(record["recording"]["sourcePath"]).is_file())
                self.assertEqual(record["utterances"][0]["endMs"], 1000)
            transcript.write_text(
                json.dumps(
                    {"segments": [{"start": 0, "end": 1, "text": "Meet at two."}]}
                )
            )
            prepare(renamed)
            self.assertEqual(
                sum(
                    path.read_bytes() != original
                    for path, original in zip(artifacts, originals)
                ),
                1,
            )
            self.assertEqual(
                len(list(artifacts[0].parent.glob("*.transcript.json"))), 2
            )
