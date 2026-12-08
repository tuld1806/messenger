"""Portable, ownership-scoped native runtime bootstrap.

The bootstrap deliberately never uses a service, database, port, or temporary
path outside the explicitly supplied runtime root.  It is stdlib-only so it can
be used before the project dependencies have been installed.
"""
from __future__ import annotations
import hashlib, json, os, secrets, shutil, signal, socket, stat, subprocess, tarfile, time, urllib.request
from pathlib import Path

class BootstrapError(RuntimeError): pass

_IDENT = __import__('re').compile(r'^[A-Za-z_][A-Za-z0-9_]{0,62}$')
_DEFAULT_PORTS = {'postgresql': 55432, 'redis': 56379, 'minio': 59000}
_SERVICE_ENV = {'postgresql':'NATIVE_POSTGRES_BIN','redis':'NATIVE_REDIS_BIN','minio':'NATIVE_MINIO_BIN'}

class NativeEnvironment:
    def __init__(self, repo, root, mode='test', services=('postgresql','redis','minio'), port_overrides=None, versions_file=None, install=True):
        self.repo = Path(repo).resolve()
        self.root = Path(root).expanduser()
        if not self.root.is_absolute(): raise BootstrapError('runtime root must be an absolute path')
        self.root = self.root.resolve()
        if self.root == Path('/') or self.root == self.repo: raise BootstrapError('unsafe runtime root')
        if mode not in ('demo','test','load'): raise BootstrapError('mode must be demo, test, or load')
        unknown=set(services)-set(_DEFAULT_PORTS)
        if unknown: raise BootstrapError('unknown native services: '+','.join(sorted(unknown)))
        self.mode, self.services, self.ports = mode, tuple(dict.fromkeys(services)), dict(_DEFAULT_PORTS)
        self.ports.update(port_overrides or {})
        for svc,p in self.ports.items():
            if svc in self.services and (not isinstance(p,int) or not 1024 <= p <= 65535): raise BootstrapError('invalid port for '+svc)
        self.install = install
        self.versions_path = Path(versions_file) if versions_file else Path(__file__).with_name('versions.json')
        self.versions = json.loads(self.versions_path.read_text())
        self._prepared=False; self._started=[]; self._manifest={}

    @property
    def bin_dir(self): return self.root/'bin'
    @property
    def data_dir(self): return self.root/'data'
    @property
    def private_dir(self): return self.root/'private'
    @property
    def state_path(self): return self.root/'state.json'

    def _mkdirs(self):
        self.root.mkdir(parents=True, exist_ok=True)
        for p in (self.bin_dir,self.root/'downloads',self.data_dir,self.root/'logs',self.private_dir): p.mkdir(parents=True,exist_ok=True)
        os.chmod(self.private_dir,0o700)

    def _disk_guard(self, needed=256*1024*1024):
        usage=shutil.disk_usage(self.root)
        if usage.free < needed: raise BootstrapError(f'insufficient space at runtime root ({usage.free} bytes free, {needed} required)')

    def _download(self, name, spec):
        destination=self.root/'downloads'/Path(spec['url']).name
        if destination.exists() and self._sha256(destination)==spec['sha256']: return destination
        if destination.exists(): destination.unlink()
        self._disk_guard(max(128*1024*1024, int(spec.get('size',0))))
        try:
            with urllib.request.urlopen(spec['url'], timeout=90) as src, destination.open('wb') as dst:
                while True:
                    block=src.read(1024*1024)
                    if not block: break
                    dst.write(block)
        except Exception as exc:
            destination.unlink(missing_ok=True)
            raise BootstrapError(f'download failed for {name}: {exc}') from exc
        if self._sha256(destination) != spec['sha256']:
            destination.unlink(missing_ok=True); raise BootstrapError(f'checksum mismatch for {name}')
        return destination

    @staticmethod
    def _sha256(path):
        h=hashlib.sha256()
        with open(path,'rb') as f:
            for block in iter(lambda:f.read(1024*1024),b''): h.update(block)
        return h.hexdigest()

    def _extract_root(self, archive, destination):
        with tarfile.open(archive, 'r:*') as tf:
            members=tf.getmembers()
            destination_resolved=destination.resolve()
            for m in members:
                target=(destination/m.name).resolve()
                if not str(target).startswith(str(destination_resolved)+os.sep): raise BootstrapError('archive path escapes runtime root')
                if m.issym() or m.islnk():
                    if os.path.isabs(m.linkname) or not str((destination_resolved / Path(m.name).parent / m.linkname).resolve()).startswith(str(destination_resolved)+os.sep):
                        raise BootstrapError('archive link escapes runtime root')
            tf.extractall(destination)
        roots=[p for p in destination.iterdir() if p.is_dir()]
        if len(roots)!=1: raise BootstrapError('unexpected source archive layout')
        return roots[0]

    def _node(self):
        spec=self.versions['node']; version=spec['version']; install=self.root/'toolchain'/('node-'+version)
        node=install/'bin/node'
        marker=install/'.archive-sha256'
        if node.exists() and marker.exists() and marker.read_text().strip()==spec['sha256']:
            try:
                observed=subprocess.run([str(node),'--version'],check=True,capture_output=True,text=True,timeout=5).stdout.strip()
                if observed == 'v'+version: return node
            except (OSError,subprocess.SubprocessError): pass
        install.parent.mkdir(exist_ok=True)
        archive=self._download('node',spec)
        tmp=self.root/'toolchain'/'extract-node'
        shutil.rmtree(tmp,ignore_errors=True); tmp.mkdir(parents=True)
        source=self._extract_root(archive,tmp)
        if install.exists(): shutil.rmtree(install)
        source.rename(install); shutil.rmtree(tmp,ignore_errors=True)
        if not node.exists(): raise BootstrapError('Node archive did not contain bin/node')
        marker.write_text(spec['sha256']+'\n'); os.chmod(marker,0o600)
        return node


    def _external_or_built(self, service):
        override=os.environ.get(_SERVICE_ENV[service])
        if override:
            p=Path(override).expanduser().resolve()
            if not p.is_file() or not os.access(p,os.X_OK): raise BootstrapError(f'{service} override is not executable: {p}')
            return p, 'explicit-override'
        p=self.bin_dir/service
        if p.exists() and os.access(p,os.X_OK): return p, 'runtime-root'
        return None, None

    def _service_binary(self, service):
        found, source=self._external_or_built(service)
        if found: return found,source
        # Building is explicit and cached. Do not silently pick a PATH/system daemon.
        if service == 'redis':
            spec=self.versions['redis']; archive=self._download(service,spec); buildroot=self.root/'build'
            buildroot.mkdir(exist_ok=True); src=buildroot/'redis-src'
            if not src.exists(): self._extract_root(archive,buildroot).rename(src)
            subprocess.run(['make','-j2'],cwd=src,check=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
            binary=src/'src/redis-server'; shutil.copy2(binary,self.bin_dir/'redis'); os.chmod(self.bin_dir/'redis',0o755)
            return self.bin_dir/'redis','source-build'
        if service == 'minio':
            spec=self.versions['minio']; archive=self._download(service,spec); buildroot=self.root/'build'; buildroot.mkdir(exist_ok=True); src=buildroot/'minio-src'
            if not src.exists(): self._extract_root(archive,buildroot).rename(src)
            go=os.environ.get('NATIVE_GO_BIN')
            if not go: raise BootstrapError('MinIO source build requires explicit NATIVE_GO_BIN (Go 1.27.3)')
            try: go_version=subprocess.run([go,'version'],check=True,capture_output=True,text=True,timeout=5).stdout
            except (OSError,subprocess.SubprocessError) as exc: raise BootstrapError(f'cannot inspect Go toolchain: {exc}') from exc
            if 'go1.27.3' not in go_version: raise BootstrapError('MinIO source build requires Go 1.27.3')
            build_env={**os.environ,'GOMAXPROCS':'2'}
            subprocess.run([go,'build','-buildvcs=false','-p','2','-o',str(self.bin_dir/'minio'),'.'],cwd=src,env=build_env,check=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
            os.chmod(self.bin_dir/'minio',0o755); return self.bin_dir/'minio','source-build'
        if service == 'postgresql':
            raise BootstrapError('PostgreSQL 16 is not available in runtime root; install a pinned PostgreSQL 16 binary and set NATIVE_POSTGRES_BIN')
        raise BootstrapError(f'no binary for {service}')

    def _write_private(self, mapping):
        p=self.private_dir/'environment.json'; p.write_text(json.dumps(mapping,sort_keys=True,indent=2)+'\n'); os.chmod(p,0o600)
        if stat.S_IMODE(p.stat().st_mode) != 0o600: raise BootstrapError('private environment permissions are not 0600')

    def prepare(self):
        self._mkdirs(); self._disk_guard(); started=time.monotonic(); binaries={}
        # Node is always required by the app and is installed into this root.
        try: binaries['node']=str(self._node())
        except Exception:
            if self.install: raise
        for svc in self.services:
            p,source=self._service_binary(svc); binaries[svc]={'path':str(p),'source':source}
        token=secrets.token_urlsafe(32); dbname='messenger_'+self.mode
        private={'RUNTIME_ROOT':str(self.root),'MODE':self.mode,'DATABASE_NAME':dbname,'POSTGRES_USER':'messenger','POSTGRES_PASSWORD':secrets.token_urlsafe(24)}
        if 'redis' in self.services: private['REDIS_URL']=f'redis://127.0.0.1:{self.ports["redis"]}/0'
        if 'minio' in self.services: private.update({'S3_ACCESS_KEY_ID':'native-'+secrets.token_urlsafe(12),'S3_SECRET_ACCESS_KEY':secrets.token_urlsafe(32),'S3_BUCKET':'messenger-'+token[:16].lower(),'S3_ENDPOINT':f'http://127.0.0.1:{self.ports["minio"]}','CLOUD_SCOPE':token})
        private['DATABASE_URL']=f'postgresql://messenger:{private["POSTGRES_PASSWORD"]}@127.0.0.1:{self.ports.get("postgresql",55432)}/{dbname}'
        if 'node' in binaries: private['NODE_BINARY']=binaries['node']
        for svc in self.services: private[_SERVICE_ENV[svc]]=binaries[svc]['path']
        self._write_private(private)
        manifest={'schema':1,'repo':str(self.repo),'root':str(self.root),'mode':self.mode,'services':list(self.services),'ports':{s:self.ports[s] for s in self.services},'binaries':binaries,'versions':{s:self.versions[s].get('version') for s in ('node',*self.services) if s in self.versions},'privateEnv':'private/environment.json','preparedSeconds':round(time.monotonic()-started,3)}
        self._manifest=manifest; self.state_path.write_text(json.dumps(manifest,sort_keys=True,indent=2)+'\n'); os.chmod(self.state_path,0o600); self._prepared=True; return dict(manifest)

    def environment(self):
        if not self._prepared and self.state_path.exists():
            p=self.private_dir/'environment.json'
            if p.exists(): self._manifest=json.loads(self.state_path.read_text()); self._prepared=True
        if not self._prepared: raise BootstrapError('prepare() must be called before environment()')
        p=self.private_dir/'environment.json'
        if stat.S_IMODE(p.stat().st_mode) != 0o600: raise BootstrapError('private environment is not mode 0600')
        return json.loads(p.read_text())

    def _owned_command(self, svc):
        if svc=='redis': return [self._manifest['binaries'][svc]['path'], self._redis_conf()]
        if svc=='minio': return [self._manifest['binaries'][svc]['path'],'server',str(self.data_dir/'minio'), '--address',f'127.0.0.1:{self.ports[svc]}']
        if svc=='postgresql': return [self._manifest['binaries'][svc]['path'],'-D',str(self.data_dir/'postgresql'),'-p',str(self.ports[svc]),'-h','127.0.0.1']
        raise BootstrapError(svc)

    def _redis_conf(self):
        p=self.root/'private'/'redis.conf'; p.write_text(f'bind 127.0.0.1\nport {self.ports["redis"]}\ndir {self.data_dir / "redis"}\nprotected-mode yes\npidfile {self.root / "redis.pid"}\n'); os.chmod(p,0o600); (self.data_dir/'redis').mkdir(exist_ok=True); return str(p)

    def start(self):
        if not self._prepared: self.prepare()
        self._started=[]
        for svc in self.services:
            if svc=='postgresql':
                initdb=Path(self._manifest['binaries'][svc]['path']).with_name('initdb')
                if not (self.data_dir/'postgresql'/'PG_VERSION').exists():
                    if not initdb.exists(): raise BootstrapError('PostgreSQL initdb missing beside NATIVE_POSTGRES_BIN')
                    (self.data_dir/'postgresql').mkdir(parents=True,exist_ok=True); subprocess.run([str(initdb),'-D',str(self.data_dir/'postgresql'),'-A','trust'],check=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
            log=(self.root/'logs'/f'{svc}.log').open('ab'); proc=subprocess.Popen(self._owned_command(svc),stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
            self._started.append((svc,proc,log))
            (self.root/f'{svc}.pid').write_text(str(proc.pid)); self._wait_port(self.ports[svc],proc)
        state=json.loads(self.state_path.read_text()); state['pids']={s:p.pid for s,p,_ in self._started}; state['commands']={s:self._owned_command(s)[0] for s,_,_ in self._started}; self.state_path.write_text(json.dumps(state,sort_keys=True,indent=2)+'\n'); os.chmod(self.state_path,0o600); return state

    def _wait_port(self,port,proc,timeout=20):
        end=time.monotonic()+timeout
        while time.monotonic()<end:
            if proc.poll() is not None: raise BootstrapError(f'native service exited during startup (pid {proc.pid})')
            try:
                with socket.create_connection(('127.0.0.1',port),timeout=.2): return
            except OSError: time.sleep(.1)
        proc.terminate(); raise BootstrapError(f'timeout waiting for service port {port}')

    def stop(self):
        if not self.state_path.exists(): return
        state=json.loads(self.state_path.read_text()); pids=state.get('pids',{})
        for svc,pid in pids.items():
            pidfile=self.root/f'{svc}.pid'
            if not pidfile.exists() or pidfile.read_text().strip()!=str(pid): continue
            try: os.kill(pid,0)
            except ProcessLookupError: continue
            except PermissionError: continue
            expected=state.get('commands',{}).get(svc)
            cmdline=Path('/proc')/str(pid)/'cmdline'
            try:
                actual=cmdline.read_bytes().split(b'\0',1)[0].decode()
            except (OSError,UnicodeError):
                continue
            if expected and os.path.realpath(actual) != os.path.realpath(expected):
                continue
            try: os.killpg(pid,signal.SIGTERM)
            except ProcessLookupError: pass
            deadline=time.monotonic()+10
            while time.monotonic()<deadline:
                try: os.kill(pid,0)
                except ProcessLookupError: break
                time.sleep(.1)
            else:
                try: os.killpg(pid,signal.SIGKILL)
                except ProcessLookupError: pass
            pidfile.unlink(missing_ok=True)
        state.pop('pids',None); self.state_path.write_text(json.dumps(state,sort_keys=True,indent=2)+'\n'); os.chmod(self.state_path,0o600)

    def create_database(self,name=None):
        if name is None: name='messenger_'+self.mode
        if not _IDENT.fullmatch(name): raise BootstrapError('invalid database name')
        env=self.environment(); return env['DATABASE_URL'].rsplit('/',1)[0]+'/'+name

    def preflight(self):
        env=self.environment(); result={'root':str(self.root),'mode':self.mode,'services':{}}
        for svc in self.services:
            port=self.ports[svc]
            try:
                with socket.create_connection(('127.0.0.1',port),timeout=1): result['services'][svc]={'ready':True,'port':port}
            except OSError as exc: result['services'][svc]={'ready':False,'port':port,'error':str(exc)}
        result['ready']=all(x['ready'] for x in result['services'].values())
        return result

def load_environment(repo,root,mode='test',services=('postgresql','redis','minio'),**kwargs):
    return NativeEnvironment(repo,root,mode,services,**kwargs)


def main(argv=None):
    import argparse
    parser=argparse.ArgumentParser(description='Prepare and manage an ownership-scoped native runtime')
    parser.add_argument('action',choices=('prepare','start','stop','preflight','env'))
    parser.add_argument('--repo',default=Path.cwd()); parser.add_argument('--runtime',required=True); parser.add_argument('--mode',choices=('demo','test','load'),default='test')
    parser.add_argument('--services',default='postgresql,redis,minio')
    args=parser.parse_args(argv)
    env=NativeEnvironment(args.repo,args.runtime,args.mode,tuple(x for x in args.services.split(',') if x))
    if args.action=='prepare': result=env.prepare()
    elif args.action=='start': result=env.start()
    elif args.action=='stop': env.stop(); result={'stopped':True}
    elif args.action=='preflight': result=env.preflight()
    else: result=env.environment()
    print(json.dumps(result,sort_keys=True,indent=2))
    return 0

if __name__ == '__main__': raise SystemExit(main())
