#!/usr/bin/python3
"""Copia fija en sincronizacion/publicar.py, fuera de nodejs y public_html."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone

BASE = Path(__file__).resolve().parent
SITE = BASE.parent / 'nodejs'
DB = SITE / 'data/gestoria-sonia.db'
RESTART = SITE / 'tmp/restart.txt'
NODE = '/opt/alt/alt-nodejs22/root/bin/node'
REMOTE = 'https://github.com/FrancoMakoski/Gestoria-sonia-.git'
BRANCH = 'refs/heads/main'
GIT = ['git', '--git-dir=' + str(BASE / 'repo.git')]
EXCLUDED = {'data', 'uploads', 'tmp', 'logs', 'node_modules', 'resguardos', 'sincronizacion'}
CURRENT = BASE / 'actual'
PENDING = BASE / 'en-curso.json'
FAILED = BASE / 'rechazada'
PAUSE = BASE / 'pausa'


def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def atomic(path, text):
    tmp = path.with_suffix('.nuevo')
    tmp.write_text(text + '\n', encoding='utf-8')
    tmp.replace(path)


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(*args, cwd=BASE, timeout=45, **extra):
    env = {key: os.environ[key] for key in ('PATH', 'HOME', 'LC_ALL', 'GIT_TERMINAL_PROMPT')}
    result = subprocess.run(args, cwd=cwd, timeout=timeout, env={**env, **extra},
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL)
    if result.returncode:
        (BASE / 'diagnostico.log').write_bytes((result.stdout + result.stderr)[-32768:])
        raise RuntimeError(f'Falló {Path(args[0]).name} ({result.returncode}), ver diagnostico.log')
    return result.stdout


def commit(value):
    check(re.fullmatch('[a-f0-9]{40}', value), 'Referencia inválida')
    return value


def head():
    out = run('git', 'ls-remote', '--exit-code', REMOTE, BRANCH, timeout=25)
    return commit(out.decode().split()[0])


def manifest(sha):
    files = {}
    for row in run(*GIT, 'ls-tree', '-rz', commit(sha)).split(b'\0')[:-1]:
        info, path = row.decode().split('\t', 1)
        mode, kind, oid = info.split()
        check(kind == 'blob' and mode in ('100644', '100755'), 'Enlace o submódulo en ' + path)
        parts = path.split('/')
        check(all(part not in ('', '.', '..') for part in parts), 'Ruta inválida')
        if any(part.startswith('.') or part.lower() in EXCLUDED for part in parts):
            continue
        if path.lower().endswith(('.db', '.sqlite', '.sqlite3', '.log', '.pem', '.key')):
            continue
        files[path] = commit(oid)
    check({'server.js', 'index.html', 'package.json', 'tests/servidor.test.js',
           'scripts/verificar-prerender.js'} <= files.keys(), 'Faltan archivos indispensables')
    return files


def blob(content):
    return hashlib.sha1(f'blob {len(content)}\0'.encode() + content).hexdigest()


def checkout(files, dest):
    # Extraer únicamente blobs permitidos, sin usar el índice ni el .git del sitio.
    dest.mkdir()
    with subprocess.Popen([*GIT, 'cat-file', '--batch'], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE) as git:
        for path, oid in files.items():
            git.stdin.write((oid + '\n').encode())
            git.stdin.flush()
            name, kind, size = git.stdout.readline().decode().split()
            check(name == oid and kind == 'blob', 'Objeto inesperado')
            content = git.stdout.read(int(size))
            check(git.stdout.read(1) == b'\n' and blob(content) == oid, 'Objeto corrupto')
            target = dest / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        git.stdin.close()
        check(git.wait(timeout=10) == 0, 'No se pudo extraer la revisión')


def preflight(work):
    package = json.loads((work / 'package.json').read_text())
    check(not any(package.get(k) for k in ('dependencies', 'optionalDependencies')),
          'Las nuevas dependencias requieren instalación manual')
    run(NODE, '--check', 'server.js', cwd=work)
    run(NODE, 'scripts/verificar-prerender.js', cwd=work)
    tests = sorted(str(p.relative_to(work)) for p in (work / 'tests').glob('*.test.js'))
    report = run(NODE, '--test', *tests, cwd=work, GS_SOCKET_TEST='1', timeout=100)
    (BASE / 'pruebas.log').write_bytes(report)


def live(path):
    target = SITE / path
    check(target.resolve() == target and not target.is_symlink(), 'Ruta enlazada en ' + path)
    return blob(target.read_bytes()) if target.exists() else None


def backup(sha):
    folder = BASE / 'copias'
    folder.mkdir(exist_ok=True)
    path = folder / (time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '-' + sha[:12] + '.db')
    run(NODE, '-e', """
        const { DatabaseSync, backup } = require('node:sqlite');
        const db = new DatabaseSync(process.argv[1], {readOnly: true});
        backup(db, process.argv[2]).then(() => {
          db.close();
          // La copia debe poder restaurarse como un único archivo, sin WAL ni SHM.
          const copy = new DatabaseSync(process.argv[2]);
          const mode = copy.prepare('PRAGMA journal_mode=DELETE').get();
          const result = copy.prepare('PRAGMA integrity_check').all();
          copy.close();
          if (mode.journal_mode !== 'delete' || result.length !== 1 ||
              result[0].integrity_check !== 'ok') process.exit(1);
        }).catch(() => process.exit(1));
    """, DB, path.with_suffix('.tmp'))
    path.with_suffix('.tmp').replace(path)
    copies = sorted(f for f in folder.iterdir()
                    if re.fullmatch(r'\d{8}T\d{6}Z-[a-f0-9]{12}\.db', f.name))
    for prior in copies[:-3]:
        prior.unlink()


def verify_public(expected):
    def request(path):
        return run('curl', '-fsS', '--max-time', '8',
                   'https://gestoriasonia.ar/' + path + '?revision=' + str(time.time_ns()))
    for attempt in range(5):
        try:
            check(json.loads(request('api/health')).get('ok') is True, 'API sin respuesta')
            check(blob(request('')) == expected, 'La portada no coincide con GitHub')
            return
        except (RuntimeError, ValueError):
            if attempt == 4:
                raise
            time.sleep(3)


def install(source, dest, work):
    changed = [p for p in source.keys() | dest.keys() if source.get(p) != dest.get(p)]
    for path in sorted(changed, key=lambda p: (p not in dest, p.endswith('.html'), p)):
        oid = live(path)
        if oid == dest.get(path):
            continue
        check(oid == source.get(path), 'Cambio externo en ' + path)
        target = SITE / path
        if path in dest:
            staged = work / path
            check(staged.resolve() == staged and blob(staged.read_bytes()) == dest[path],
                  'Archivo de ensayo alterado en ' + path)
            target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
            staged.chmod(0o644)
            staged.replace(target)
        else:
            target.unlink()
    if changed:
        RESTART.touch()
        time.sleep(2)
    verify_public(dest['index.html'])


def recover():
    old, new = json.loads(PENDING.read_text())
    if CURRENT.read_text().strip() != new:
        check(CURRENT.read_text().strip() == old, 'Revisar el despliegue interrumpido')
        atomic(FAILED, new)
        before = manifest(old)
        with tempfile.TemporaryDirectory(dir=BASE) as tmp:
            work = Path(tmp) / 'web'
            checkout(before, work)
            install(manifest(new), before, work)
    PENDING.unlink()


def publish(dry):
    check(BASE.name == 'sincronizacion' and SITE.is_dir() and DB.is_file()
          and (SITE / 'uploads').is_dir() and RESTART.parent.is_dir()
          and RESTART.resolve() == RESTART and not (BASE.parent / 'hbuilds/current').exists(),
          'Revisar la estructura del alojamiento')
    if PENDING.exists():
        check(not dry, 'Hay una publicación interrumpida')
        recover()
    if PAUSE.exists():
        return 'pausa'
    old = commit(CURRENT.read_text().strip())
    new = head()
    if not dry and new == old:
        return 'al día'
    if not dry and FAILED.exists() and FAILED.read_text().strip() == new:
        return 'revisión rechazada, ver error.log'
    run(*GIT, 'fetch', '-q', '--no-tags', REMOTE, BRANCH + ':' + BRANCH, timeout=90)
    check(run(*GIT, 'rev-parse', BRANCH).decode().strip() == new, 'Cambió main, reintentar')
    run(*GIT, 'merge-base', '--is-ancestor', old, new)
    before, after = manifest(old), manifest(new)
    with tempfile.TemporaryDirectory(dir=BASE) as tmp:
        work = Path(tmp) / 'web'
        checkout(after, work)
        try:
            preflight(work)
        except RuntimeError:
            if not dry:
                atomic(FAILED, new)
            raise
        for path in before.keys() | after.keys():
            check(live(path) == before.get(path), 'Cambio externo en ' + path)
        verify_public(before['index.html'])
        if dry:
            return 'pruebas correctas para ' + new
        if PAUSE.exists() or head() != new:
            return 'aplazada'
        backup(old)
        atomic(PENDING, json.dumps([old, new]))
        try:
            install(before, after, work)
            atomic(CURRENT, new)
        except Exception:
            recover()
            raise
        PENDING.unlink()
        FAILED.unlink(missing_ok=True)
        with (BASE / 'publicaciones.log').open('a') as log:
            print(now(), old, new, file=log)
    return 'publicada'


if __name__ == '__main__':
    os.umask(0o077)
    os.environ.update(PATH='/usr/bin:/bin', GIT_TERMINAL_PROMPT='0', LC_ALL='C.UTF-8')
    check(sys.argv[1:] in ([], ['--comprobar']), 'Opción desconocida')
    dry = len(sys.argv) > 1
    with (BASE / 'bloqueo').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit(0)
        try:
            status = publish(dry)
        except Exception as exc:
            status = 'error'
            atomic(BASE / 'error.log', f'{now()} {type(exc).__name__} {exc}')
            raise
        finally:
            if not dry:
                atomic(BASE / 'estado.json', json.dumps(dict(
                    utc=now(), estado=status, revision=CURRENT.read_text().strip() if CURRENT.exists() else None
                ), ensure_ascii=False))
        if dry:
            print(status)
