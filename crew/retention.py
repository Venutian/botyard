#!/usr/bin/env python3
"""What Botyard keeps, how old it is, and the daily pass that keeps it from filling the disk. No AI.

    python3 retention.py            the report: what is kept, and what a pass would do. Changes nothing.
    python3 retention.py --json     the same as JSON
    python3 retention.py --apply    the pass itself (the timetable runs this once a day)

The pass, by the rules in retention-rules.json (yours: ~/.botyard/config/retention.json):

    run logs      older than `compressAfterDays` are gzipped in place (<run>.ndjson.gz: the run's page still opens it);
                  older than `removeAfterDays` are removed
    run folders   (runs/<run>: the prompt and result of one run) older than `removeAfterDays` are removed
    kept work     (crew/prune-kept: patches of worktrees that were cleared) older than `removeAfterDays`; off (0) unless you set it
    the store     a copy made with VACUUM INTO, checked, gzipped into backups/store/, the newest `keep` kept

Never touched: the log or folder of a run still going or of a job still open; anything when the store cannot be read (then
nobody knows which jobs are open); the timetable's own logs; any copy of the store this script did not make.
"""
import gzip
import json
import os
import re
import shutil
import sqlite3
import sys
import time

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)
import botyard_home  # noqa: E402

DAY = 86400
CLOSED_JOB = ('done', 'cancelled')
LIVE_RUN = ('running', 'queued')
RUN_LOG = re.compile(r'^([0-9a-f-]{36})\.ndjson(\.gz)?$')
BACKUP = re.compile(r'^studio-\d{8}-\d{6}\.db\.gz$')
AGES = (('under 14 days', 0, 14), ('14 to 30 days', 14, 30), ('30 to 90 days', 30, 90), ('over 90 days', 90, 10 ** 6))


def size(n):
    for unit, by in (('GB', 1024 ** 3), ('MB', 1024 ** 2), ('kB', 1024)):
        if n >= by:
            return f'{n / by:.1f} {unit}'
    return f'{n} B'


def rules(home=None):
    """The shipped rules with the owner's own values over them."""
    with open(os.path.join(HERE, 'retention-rules.json'), encoding='utf8') as f:
        out = json.load(f)
    out.pop('about', None)
    try:
        with open(os.path.join(home or botyard_home.places()['home'], 'config', 'retention.json'), encoding='utf8') as f:
            mine = json.load(f)
    except (OSError, ValueError):
        mine = {}
    for part, values in (mine.items() if isinstance(mine, dict) else ()):
        if isinstance(values, dict) and isinstance(out.get(part), dict):
            out[part].update({k: v for k, v in values.items() if k in out[part] and isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0})
    return out


def read_only(file):
    return sqlite3.connect(f'file:{file}?mode=ro', uri=True, timeout=10, isolation_level=None)


def store_facts(home):
    """Which runs are still going, which jobs are open and what each bot is called; None when the store cannot say."""
    file = os.path.join(home, 'studio.db')
    if not os.path.isfile(file):
        return None
    try:
        db = read_only(file)
        try:
            jobs = dict(db.execute('SELECT id, status FROM jobs'))
            runs = {run: (status, jobs.get(job) if job else None) for run, status, job in db.execute('SELECT id, status, job_id FROM runs')}
            bots = dict(db.execute('SELECT id, name FROM agents'))
        finally:
            db.close()
    except sqlite3.Error:
        return None
    return {'runs': runs, 'bots': bots}


def is_open(run, facts):
    """A run still going, or one whose job is not finished: its log and folder stay."""
    known = facts['runs'].get(run)
    if not known:
        return False
    status, job = known
    return status in LIVE_RUN or (job is not None and job not in CLOSED_JOB)


def tree_size(folder):
    total = 0
    for root, _dirs, files in os.walk(folder):
        for name in files:
            try:
                total += os.lstat(os.path.join(root, name)).st_size
            except OSError:
                pass
    return total


def scan_logs(home, now, facts):
    out = []
    logs = os.path.join(home, 'run-logs')
    for root, dirs, files in os.walk(logs):
        if root == logs and 'timetable' in dirs:
            dirs.remove('timetable')
        for name in files:
            m = RUN_LOG.match(name)
            if not m:
                continue
            path = os.path.join(root, name)
            try:
                st = os.stat(path)
            except OSError:
                continue
            out.append({'path': path, 'run': m.group(1), 'gz': bool(m.group(2)), 'bot': os.path.basename(root), 'size': st.st_size,
                        'days': (now - st.st_mtime) / DAY, 'open': bool(facts) and is_open(m.group(1), facts)})
    return out


def scan_run_folders(home, now, facts):
    out = []
    runs = os.path.join(home, 'runs')
    try:
        names = os.listdir(runs)
    except OSError:
        return out
    for name in names:
        path = os.path.join(runs, name)
        if not os.path.isdir(path) or os.path.islink(path):
            continue
        try:
            newest = max([os.stat(path).st_mtime] + [e.stat().st_mtime for e in os.scandir(path)])
        except OSError:
            continue
        out.append({'path': path, 'run': name, 'size': tree_size(path), 'days': (now - newest) / DAY, 'open': bool(facts) and is_open(name, facts)})
    return out


def scan_kept(home, now):
    """crew/prune-kept/<project>/<worktree>: what a cleared worktree left, kept in case it is wanted."""
    out = []
    kept = os.path.join(home, 'crew', 'prune-kept')
    try:
        projects = sorted(os.listdir(kept))
    except OSError:
        return out
    for project in projects:
        folder = os.path.join(kept, project)
        if not os.path.isdir(folder) or os.path.islink(folder):
            continue
        for name in sorted(os.listdir(folder)):
            path = os.path.join(folder, name)
            if os.path.islink(path):
                continue
            try:
                st = os.stat(path)
            except OSError:
                continue
            out.append({'path': path, 'project': project, 'size': tree_size(path) if os.path.isdir(path) else st.st_size, 'days': (now - st.st_mtime) / DAY})
    return out


def backup_dir(home):
    return os.path.join(home, 'backups', 'store')


def scan_store(home, now):
    file = os.path.join(home, 'studio.db')
    out = {'file': file, 'size': 0, 'wal': 0, 'free': 0, 'tables': [], 'backups': [], 'copies': [], 'readable': False}
    try:
        out['size'] = os.path.getsize(file)
    except OSError:
        return out
    try:
        out['wal'] = os.path.getsize(file + '-wal')
    except OSError:
        pass
    try:
        db = read_only(file)
        try:
            out['free'] = db.execute('PRAGMA freelist_count').fetchone()[0] * db.execute('PRAGMA page_size').fetchone()[0]
            out['readable'] = True
            try:
                out['tables'] = [{'name': n, 'size': s} for n, s in db.execute(
                    'SELECT COALESCE(m.tbl_name, d.name), SUM(d.pgsize) FROM dbstat d LEFT JOIN sqlite_master m ON m.name = d.name GROUP BY 1 ORDER BY 2 DESC')]
            except sqlite3.Error:
                pass   # this SQLite was built without dbstat: the sizes by table are left out
        finally:
            db.close()
    except sqlite3.Error:
        pass
    folder = backup_dir(home)
    if os.path.isdir(folder):
        for name in sorted(os.listdir(folder)):
            if BACKUP.match(name):
                st = os.stat(os.path.join(folder, name))
                out['backups'].append({'path': os.path.join(folder, name), 'size': st.st_size, 'days': (now - st.st_mtime) / DAY})
    for name in sorted(os.listdir(home)):
        if name.startswith('studio.db.') or (name.startswith('studio.db-') and not name.endswith(('-wal', '-shm'))):
            st = os.stat(os.path.join(home, name))
            out['copies'].append({'path': os.path.join(home, name), 'size': st.st_size, 'days': (now - st.st_mtime) / DAY})
    return out


def gzip_ratio(logs, most=30, piece=4 * 1024 * 1024):
    """How small these logs get when gzipped, from a sample of them: 0.2 means a fifth."""
    if not logs:
        return 1.0
    step = max(1, len(logs) // most)
    raw = packed = 0
    for log in logs[::step][:most]:
        try:
            with open(log['path'], 'rb') as f:
                data = f.read(piece)
        except OSError:
            continue
        raw += len(data)
        packed += len(gzip.compress(data, 6))
    return packed / raw if raw else 1.0


def plan(home, now=None, the_rules=None):
    """Everything kept, and what a pass would do with it. Reads only."""
    now = time.time() if now is None else now
    r = the_rules or rules(home)
    facts = store_facts(home)
    logs = scan_logs(home, now, facts)
    folders = scan_run_folders(home, now, facts)
    kept = scan_kept(home, now)
    store = scan_store(home, now)
    after = lambda days: days if days and days > 0 else float('inf')   # noqa: E731
    safe = facts is not None
    remove_logs = [x for x in logs if safe and not x['open'] and x['days'] >= after(r['runLogs']['removeAfterDays'])]
    gone = {x['path'] for x in remove_logs}
    compress = [x for x in logs if safe and not x['open'] and not x['gz'] and x['path'] not in gone and x['days'] >= after(r['runLogs']['compressAfterDays'])]
    remove_folders = [x for x in folders if safe and not x['open'] and x['days'] >= after(r['runFolders']['removeAfterDays'])]
    remove_kept = [x for x in kept if x['days'] >= after(r['keptWork']['removeAfterDays'])]
    keep = int(r['storeBackup']['keep'])
    newest = min((b['days'] for b in store['backups']), default=None)
    due = keep > 0 and store['size'] > 0 and (newest is None or newest * 24 >= r['storeBackup']['everyHours'])
    extra = store['backups'][:max(0, len(store['backups']) + (1 if due else 0) - keep)] if keep > 0 else []
    ratio = gzip_ratio(compress)
    frees = {'compress': int(sum(x['size'] for x in compress) * (1 - ratio)), 'logs': sum(x['size'] for x in remove_logs),
             'folders': sum(x['size'] for x in remove_folders), 'kept': sum(x['size'] for x in remove_kept), 'backups': sum(x['size'] for x in extra)}
    return {'home': home, 'now': now, 'rules': r, 'storeKnown': safe, 'bots': (facts or {}).get('bots', {}), 'logs': logs, 'runFolders': folders, 'kept': kept,
            'store': store, 'compress': compress, 'removeLogs': remove_logs, 'removeRunFolders': remove_folders, 'removeKept': remove_kept,
            'backupDue': due, 'removeBackups': extra, 'gzipRatio': ratio, 'frees': frees}


# ── the pass ────────────────────────────────────────────────────────────────────────

def compress_log(path):
    """Gzip one log beside itself, read it back, and only then drop the plain file. The bytes saved."""
    before = os.stat(path)
    part = path + '.gz.part'
    with open(path, 'rb') as src, gzip.open(part, 'wb', 6) as out:
        shutil.copyfileobj(src, out, 1024 * 1024)
    read = 0
    with gzip.open(part, 'rb') as back:
        while chunk := back.read(1024 * 1024):
            read += len(chunk)
    after = os.stat(path)
    if read != before.st_size or after.st_size != before.st_size or after.st_mtime != before.st_mtime:
        os.remove(part)   # it changed while it was read: something is still writing it
        return 0
    os.utime(part, (before.st_atime, before.st_mtime))
    os.replace(part, path + '.gz')
    os.remove(path)
    return before.st_size - os.path.getsize(path + '.gz')


def backup_store(home, now, say=print):
    """A whole copy of the store, taken while the service runs, checked before it is kept. The file, or None."""
    file = os.path.join(home, 'studio.db')
    folder = backup_dir(home)
    os.makedirs(folder, mode=0o700, exist_ok=True)
    need = os.path.getsize(file) * 2 + 1024 ** 3
    if shutil.disk_usage(folder).free < need:
        say(f'  store backup skipped: it needs {size(need)} free while it is made, and the disk has less')
        return None
    name = 'studio-' + time.strftime('%Y%m%d-%H%M%S', time.localtime(now))
    plain = os.path.join(folder, name + '.db.part')
    for stale in os.listdir(folder):
        if stale.endswith('.part'):
            os.remove(os.path.join(folder, stale))
    try:
        db = read_only(file)
        try:
            db.execute('VACUUM INTO ?', (plain,))
        finally:
            db.close()
        copy = read_only(plain)
        try:
            verdict = copy.execute('PRAGMA quick_check').fetchone()[0]
        finally:
            copy.close()
        if verdict != 'ok':
            raise sqlite3.Error(f'the copy did not pass its check: {verdict}')
        out = os.path.join(folder, name + '.db.gz')
        with open(plain, 'rb') as src, gzip.open(out + '.part', 'wb', 4) as dst:
            shutil.copyfileobj(src, dst, 1024 * 1024)
        os.chmod(out + '.part', 0o600)
        os.replace(out + '.part', out)
        return out
    except (sqlite3.Error, OSError) as e:
        say(f'  store backup failed: {e}')
        return None
    finally:
        for left in (plain, plain + '-journal'):
            if os.path.exists(left):
                os.remove(left)


def apply(p, say=print):
    """Do what the plan says. Returns the bytes freed."""
    freed = 0
    if not p['storeKnown']:
        say('  the store could not be read, so nobody knows which jobs are open: no log or run folder is touched')
    for x in p['removeLogs']:
        try:
            os.remove(x['path'])
            freed += x['size']
        except OSError as e:
            say(f"  could not remove {x['path']}: {e}")
    done = 0
    for x in p['compress']:
        try:
            saved = compress_log(x['path'])
            freed += saved
            done += 1 if saved else 0
        except OSError as e:
            say(f"  could not compress {x['path']}: {e}")
    for x in p['removeRunFolders'] + p['removeKept']:
        try:
            shutil.rmtree(x['path']) if os.path.isdir(x['path']) else os.remove(x['path'])
            freed += x['size']
        except OSError as e:
            say(f"  could not remove {x['path']}: {e}")
    made = None
    if p['backupDue']:
        made = backup_store(p['home'], p['now'], say)
        if made:
            freed -= os.path.getsize(made)
    # An old backup goes only when a newer one stands in its place.
    if made or not p['backupDue']:
        for x in p['removeBackups']:
            os.remove(x['path'])
            freed += x['size']
    say(f"retention: {done} logs compressed, {len(p['removeLogs'])} logs, {len(p['removeRunFolders'])} run folders and {len(p['removeKept'])} kept worktrees removed"
        f"{', the store backed up to ' + made if made else ''}; {size(max(0, freed))} freed")
    return freed


# ── the report ──────────────────────────────────────────────────────────────────────

def by_age(items):
    return [(label, [x for x in items if lo <= x['days'] < hi]) for label, lo, hi in AGES]


def lines(p):
    r = p['rules']
    total = lambda items: size(sum(x['size'] for x in items))   # noqa: E731
    out = [f"What Botyard keeps in {p['home']}", '']
    disk = shutil.disk_usage(p['home'])
    out.append(f"Disk: {size(disk.free)} free of {size(disk.total)} ({round(100 * (disk.total - disk.free) / disk.total)}% full; the Health row turns red at {r['limits']['diskFullPercent']}%)")
    if not p['storeKnown']:
        out.append('The store could not be read: nobody knows which jobs are open, so a pass would touch no log or run folder.')
    logs = p['logs']
    out += ['', f"Run logs: {len(logs)} files, {total(logs)} ({sum(1 for x in logs if x['gz'])} already compressed, {sum(1 for x in logs if x['open'])} of runs still going or jobs still open)"]
    for label, group in by_age(logs):
        out.append(f"  {label:<14} {len(group):>6} files   {total(group):>9}")
    out.append('  by bot:')
    bots = {}
    for x in logs:
        bots.setdefault(x['bot'], []).append(x)
    for bot, group in sorted(bots.items(), key=lambda kv: -sum(x['size'] for x in kv[1])):
        name = p['bots'].get(bot) or f'a bot no longer in the store ({bot[:8]})'
        out.append(f"    {name[:44]:<44} {len(group):>6} files   {total(group):>9}   older than 14 days: {total([x for x in group if x['days'] >= 14])}")
    folders = p['runFolders']
    out += ['', f"Run folders: {len(folders)}, {total(folders)}"]
    for label, group in by_age(folders):
        out.append(f"  {label:<14} {len(group):>6} folders {total(group):>9}")
    s = p['store']
    out += ['', f"The store: {size(s['size'])}, plus {size(s['wal'])} not yet written into it (the WAL); {size(s['free'])} of it is empty pages"]
    for t in s['tables'][:12]:
        out.append(f"  {t['name'][:30]:<30} {size(t['size']):>9}")
    if len(s['tables']) > 12:
        out.append(f"  {len(s['tables']) - 12} smaller tables in all: {total(s['tables'][12:])}")
    out.append(f"  backups: {len(s['backups'])}" + (f", the newest {s['backups'][-1]['days'] * 24:.0f} hours old, {total(s['backups'])} in all" if s['backups'] else ' (the store has never been backed up)'))
    for c in s['copies']:
        out.append(f"  another copy, not made by this script and never removed by it: {os.path.basename(c['path'])}  {size(c['size'])}, {c['days']:.0f} days old")
    kept = p['kept']
    out += ['', f"Kept work of cleared worktrees (crew/prune-kept): {len(kept)}, {total(kept)}"]
    for label, group in by_age(kept):
        if group:
            out.append(f"  {label:<14} {len(group):>6}          {total(group):>9}")
    projects = {}
    for x in kept:
        projects[x['project']] = projects.get(x['project'], 0) + x['size']
    for project, n in sorted(projects.items(), key=lambda kv: -kv[1])[:8]:
        out.append(f"    {project[:44]:<44} {size(n):>9}")
    f = p['frees']
    never = lambda days: f'older than {days} days' if days else '(off: 0 days)'   # noqa: E731
    out += ['', 'What a pass would do (python3 retention.py --apply):',
            f"  compress {len(p['compress'])} run logs {never(r['runLogs']['compressAfterDays'])}: {total(p['compress'])} becomes about {size(int(sum(x['size'] for x in p['compress']) * p['gzipRatio']))}, frees about {size(f['compress'])}. Nothing is lost.",
            f"  remove {len(p['removeLogs'])} run logs {never(r['runLogs']['removeAfterDays'])}: frees {size(f['logs'])}",
            f"  remove {len(p['removeRunFolders'])} run folders {never(r['runFolders']['removeAfterDays'])}: frees {size(f['folders'])}",
            f"  remove {len(p['removeKept'])} kept worktrees {never(r['keptWork']['removeAfterDays'])}: frees {size(f['kept'])}",
            f"  back up the store: {'yes, a checked copy into ' + backup_dir(p['home']) if p['backupDue'] else 'not due'}; keep the newest {r['storeBackup']['keep']}, remove {len(p['removeBackups'])} older ({size(f['backups'])})",
            f"  in all: about {size(sum(f.values()))} freed; removed for good: {size(f['logs'] + f['folders'] + f['kept'] + f['backups'])}"]
    return out


def main(argv=None):
    args = list(sys.argv[1:] if argv is None else argv)
    home = botyard_home.places()['home']
    p = plan(home)
    if '--apply' in args:
        apply(p)
        return 0
    if '--json' in args:
        short = {k: v for k, v in p.items() if k not in ('logs', 'runFolders', 'kept', 'bots')}
        short['counts'] = {'logs': len(p['logs']), 'runFolders': len(p['runFolders']), 'kept': len(p['kept'])}
        print(json.dumps(short, indent=1))
        return 0
    print('\n'.join(lines(p)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
