const {spawnSync}=require('node:child_process');
const {readdirSync}=require('node:fs');
const path=require('node:path');
const {validateIntegrationEnvironment}=require('./integration-environment');
try{validateIntegrationEnvironment(process.env);}catch{console.error('NOT RUN: provide explicit test database, Redis, S3 test credentials and complete combined configuration.');process.exit(1);}
const tests=readdirSync(path.join(__dirname,'../tests')).filter(name=>name.endsWith('.integration.test.js')).sort().map(name=>path.join(__dirname,'../tests',name));
const child=spawnSync(process.execPath,['--test','--test-isolation=none',...tests],{stdio:'inherit',env:process.env});
process.exit(child.status===null?1:child.status);
