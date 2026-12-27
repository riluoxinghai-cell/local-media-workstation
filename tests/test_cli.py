import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from test_backend import synth


class Integration(unittest.TestCase):
    def test_cli_panel(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp)/"合成"
            output = Path(tmp)/"结果"
            source.mkdir()
            synth(source)

            def cli(command, *args, expected=0):
                p = subprocess.run([sys.executable, "-m", "backend", command, "--output",
                                    output, *args], capture_output=True, encoding="utf8", timeout=45)
                self.assertEqual(p.returncode, expected, p.stdout + p.stderr)
                return json.loads(p.stdout)

            def run():
                return cli("once", "--input", source)

            self.assertEqual(cli("once", "--input", source, "--output", source,
                                 expected=1)["error"]["error_code"], "invalid_roots")
            with subprocess.Popen([sys.executable, "-m", "backend", "watch", "--output", output,
                                   "--input", source], stdout=subprocess.PIPE, encoding="utf8") as proc:
                try:
                    first = json.loads(proc.stdout.readline())
                    self.assertEqual(len(first["jobs"]), 4)
                    self.assertEqual(cli("once", "--input", source, expected=1)["error"]["error_code"],
                                     "worker_busy")
                    self.assertEqual(len(cli("status")["jobs"]), 4)
                    queued = json.loads(proc.stdout.readline())
                    self.assertTrue(all(j["status"]=="queued" for j in queued["jobs"]))
                    for _ in range(5):
                        done = json.loads(proc.stdout.readline())
                    self.assertFalse(any(j["status"] in ("running", "queued") for j in done["jobs"]))
                finally:
                    proc.terminate()
                    proc.wait(timeout=10)
            self.assertEqual(run(), done)
            self.assertEqual(run(), done)
            job = next(j for j in done["jobs"] if j["media_type"]=="image")
            resolved = cli("resolve", "--job", job["job_id"], "--kind", "source")
            self.assertTrue(Path(resolved["path"]).is_file())
            self.assertEqual(cli("resolve", "--job", job["job_id"], "--kind", "../unknown",
                                 expected=1)["error"]["error_code"], "unavailable")
            js = """
                import {createWorkstationServer} from './frontend/server.mjs';
                const server = createWorkstationServer({snapshotPath:process.argv[1]});
                server.listen(0,'127.0.0.1', async () => {
                    try {
                        const r = await fetch('http://127.0.0.1:'+server.address().port+'/api/snapshot');
                        console.log(await r.text());
                    } finally {server.close()}
                });
            """
            panel = subprocess.check_output(["node", "--input-type=module", "-e", js,
                                             output/".workstation/jobs.json"], timeout=15, encoding="utf8")
            self.assertEqual(json.loads(panel), done)
            self.assertEqual(len(cli("once", "--input", source, "--version", "2")["jobs"]), 8)
