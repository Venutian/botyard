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


class PausedTimeIsNotTheRuns(unittest.TestCase):
    def test_a_turn_far_over_its_wait_was_a_pause(self):
        self.assertEqual(fr.held_gap(100, 105, 10), 0)
        self.assertEqual(fr.held_gap(100, 115, 10), 0)
        self.assertEqual(fr.held_gap(100, 100 + 10 + 3600, 10), 3600)

    def test_a_command_is_not_killed_for_time_it_was_paused(self):
        now = 10_000
        pauses = [(now - 3660, now - 60)]  # held an hour, continued a minute ago
        # Ran two minutes before the pause and one after: three minutes of its own, not 63.
        self.assertEqual(fr.unpaused_age(120 + 3600 + 60, now, pauses), 180)
        # Started after the pause: untouched.
        self.assertEqual(fr.unpaused_age(30, now, pauses), 30)


if __name__ == '__main__':
    unittest.main()


class OpenCodeGate(unittest.TestCase):
    def setUp(self):
        self.state = os.path.join(tempfile.mkdtemp(), 'free-opencode.json')
        self.notes = []

    def gate(self, found, now):
        return fr.opencode_gate(find=lambda: found, now=now, state_file=self.state, notify=self.notes.append)

    def test_missing_pauses_after_two_and_tells_once(self):
        self.assertIsNone(self.gate(None, 0)[0])
        self.assertEqual(self.notes, [])
        self.assertIsNone(self.gate(None, 10)[0])
        self.assertEqual(len(self.notes), 1)
        for t in (20, 600, 1700):                       # inside the pause: no new notice
            self.assertIsNone(self.gate(None, t)[0])
        self.assertEqual(len(self.notes), 1)
        self.assertIsNone(self.gate(None, 10 + 1801)[0])   # pause over, still missing: paused again, no second notice
        self.assertEqual(len(self.notes), 1)
        self.assertIsNone(self.gate(None, 10 + 1801 + 60)[0])

    def test_dispatch_resumes_when_found_and_next_outage_is_told(self):
        self.gate(None, 0); self.gate(None, 1)
        self.assertEqual(self.gate('/bin/opencode', 5000), ('/bin/opencode', ''))
        self.assertFalse(os.path.exists(self.state))
        self.gate(None, 6000); self.gate(None, 6001)
        self.assertEqual(len(self.notes), 2)

    def test_present_costs_nothing(self):
        self.assertEqual(self.gate('/bin/opencode', 0), ('/bin/opencode', ''))
        self.assertFalse(os.path.exists(self.state))
