const { spawnSync } = require('node:child_process');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../tests');
const tests = readdirSync(root).filter(name => name.endsWith('.test.js') && !name.endsWith('.integration.test.js') && name !== 'packaging.test.js').sort().map(name => path.join(root, name));
const result = spawnSync(process.execPath, ['--test', '--test-isolation=none', ...tests], { stdio: 'inherit' });
process.exit(result.status === null ? 1 : result.status);
