"""usage.py reads the newest run logs; a file that goes away between the folder read and its time (a timer's .pid file)
is left out, not a crash that stopped fallback.py and the token guard."""
import importlib.util
import os
import tempfile
import unittest
from unittest import mock

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))


class Newest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        with mock.patch.dict(os.environ, {'BOTYARD_HOME': os.path.join(self.dir, 'home')}):
            spec = importlib.util.spec_from_file_location('usage_mod', os.path.join(CREW, 'usage.py'))
            self.usage = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(self.usage)
        self.logs = os.path.join(self.dir, 'logs')
        os.makedirs(os.path.join(self.logs, 'timetable'))
        for i, name in enumerate(('old.log', 'timetable/new.log')):
            path = os.path.join(self.logs, name)
            open(path, 'w').close()
            os.utime(path, (1000 + i, 1000 + i))

    def test_newest_first(self):
        got = self.usage.newest([self.logs], '*')
        self.assertEqual([os.path.basename(f) for f in got], ['new.log', 'old.log'])

    def test_a_file_gone_before_its_time_is_read_is_left_out(self):
        ghost = os.path.join(self.logs, 'timetable', 'fetch.pid')
        real_isfile = os.path.isfile
        # The folder listed the .pid file and it still existed when checked; it is gone when its time is asked.
        with mock.patch.object(self.usage.glob, 'glob', side_effect=lambda pat, recursive=False: [
                os.path.join(self.logs, 'old.log'), os.path.join(self.logs, 'timetable', 'new.log'), ghost]), \
             mock.patch.object(self.usage.os.path, 'isfile', side_effect=lambda f: f == ghost or real_isfile(f)):
            got = self.usage.newest([self.logs], '*')
        self.assertEqual([os.path.basename(f) for f in got], ['new.log', 'old.log'])


if __name__ == '__main__':
    unittest.main()
