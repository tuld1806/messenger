const fs = require('node:fs');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {Pool} = require('pg');
const exec = promisify(execFile);

// Supplemental container metrics. Docker memory is cgroup usage, not process RSS.
function startResourceSampler(output, {project, databaseUrl}) {
  const stream = fs.createWriteStream(`${output}/app-db-resources.csv`);
  stream.write('timestamp_utc,source,cpu_percent,cgroup_memory,db_connections,db_bytes,error\n');
  const pool = new Pool({connectionString: databaseUrl, max: 1,
    connectionTimeoutMillis: 2000, query_timeout: 2000});
  pool.on('error', () => {});
  let stopped = false, pending = Promise.resolve();
  const csv = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const row = values => stream.write(values.map(csv).join(',') + '\n');
  async function sample() {
    const now = new Date().toISOString();
    if (project) {
      try {
        const {stdout: ids} = await exec('docker', ['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`], {timeout: 5000});
        if (ids.trim()) {
          const {stdout} = await exec('docker', ['stats', '--no-stream', '--format', '{{json .}}', ...ids.trim().split(/\s+/)], {timeout: 8000});
          for (const line of stdout.trim().split('\n')) {
            const data = JSON.parse(line);
            row([now, data.Name, data.CPUPerc, data.MemUsage, '', '', '']);
          }
        }
      } catch { row([now, 'docker', '', '', '', '', 'container metrics unavailable']); }
    }
    try {
      const {rows: [data]} = await pool.query(`SELECT
        (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database()) AS connections,
        pg_database_size(current_database())::text AS bytes`);
      row([now, 'postgresql', '', '', data.connections, data.bytes, '']);
    } catch { row([now, 'postgresql', '', '', '', '', 'database sample unavailable']); }
  }
  const tick = () => { if (!stopped) pending = pending.then(sample).catch(() => {}); };
  tick();
  const timer = setInterval(tick, 10000);
  timer.unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await pending;
    await pool.end();
    await new Promise(resolve => stream.end(resolve));
  };
}
module.exports = {startResourceSampler};
