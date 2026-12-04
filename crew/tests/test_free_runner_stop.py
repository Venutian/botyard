import os, sys, tempfile, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import importlib.util
spec = importlib.util.spec_from_file_location('free_runner', os.path.join(os.path.dirname(__file__), '..', 'free-runner.py'))
fr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fr)


class HeldAtStop(unittest.TestCase):
    def test_waits_while_the_marker_exists_then_goes(self):
        marker = tempfile.NamedTemporaryFile(delete=False).name
        naps = []

        def nap(s):
            naps.append(s)
            if len(naps) == 2:
                os.remove(marker)
        self.assertTrue(fr.held_at_stop({'BOTYARD_PACE_STOPPED_FILE': marker}, sleep=nap))
        self.assertEqual(len(naps), 2)

    def test_no_marker_or_no_name_goes_at_once(self):
        self.assertFalse(fr.held_at_stop({}))
        self.assertFalse(fr.held_at_stop({'BOTYARD_PACE_STOPPED_FILE': '/nonexistent/x'}))


if __name__ == '__main__':
    unittest.main()
