"""For tests that run git in folders they make: a home with no yard in it, so the yard on this computer (which would say
that those folders are in no project of its own) is not asked. In a test file:

    from no_yard import setUpModule, tearDownModule  # noqa: F401
"""
import os
import shutil
import tempfile

_kept = {}


def setUpModule():
    _kept['was'] = os.environ.get('BOTYARD_HOME')
    _kept['dir'] = os.environ['BOTYARD_HOME'] = tempfile.mkdtemp(prefix='botyard-no-yard-')


def tearDownModule():
    shutil.rmtree(_kept['dir'], ignore_errors=True)
    if _kept['was'] is None:
        os.environ.pop('BOTYARD_HOME', None)
    else:
        os.environ['BOTYARD_HOME'] = _kept['was']
