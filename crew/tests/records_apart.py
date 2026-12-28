"""For a test module that asks a model: `from records_apart import setUpModule, tearDownModule` keeps what the
asks record in a temporary file, never in the free-checks.json of the computer the test runs on."""
import os
import tempfile
from unittest import mock

import free_checks

_kept = []


def setUpModule():
    folder = tempfile.TemporaryDirectory()
    patch = mock.patch.object(free_checks, 'FILE', os.path.join(folder.name, 'free-checks.json'))
    patch.start()
    _kept.append((patch, folder))


def tearDownModule():
    patch, folder = _kept.pop()
    patch.stop()
    folder.cleanup()
