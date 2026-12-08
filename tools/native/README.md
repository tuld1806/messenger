# Native runtime bootstrap

`NativeEnvironment` owns every file, port, and process below one explicit absolute runtime root. It supports Linux/amd64 first and has no Docker or systemd dependency:

```python
from tools.native.bootstrap import NativeEnvironment
env = NativeEnvironment(repo, runtime_root, mode="test", services=("postgresql", "redis", "minio"))
env.prepare()                 # verifies/downloads pinned artifacts and writes private config (0600)
env.start()                   # starts only processes recorded in this runtime root
env.preflight()
private = env.environment()   # never publish this mapping
url = env.create_database("messenger_test")
env.stop()
```

`mode` is explicit (`demo`, `test`, or `load`); each mode gets a separate database name and cloud scope. Baseline may pass `services=("postgresql",)` to avoid Redis/MinIO. Downloaded archives are checked against `versions.json`, and MinIO is built once from the pinned source archive with `NATIVE_GO_BIN`, `GOMAXPROCS=2`, and `go build -p 2`. PostgreSQL must be supplied as a pinned PostgreSQL 16 binary with `NATIVE_POSTGRES_BIN`; the bootstrap does not silently use a system daemon or PATH binary.

The command form is `python -m tools.native.bootstrap prepare --runtime /absolute/path --mode test --services postgresql,redis,minio`. `stop` reads only the ownership state and PID files it wrote, so it cannot terminate a same-named service from another run.
