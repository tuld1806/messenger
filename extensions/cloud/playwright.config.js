const {defineConfig,devices}=require('@playwright/test');
const path=require('node:path');
const os=require('node:os');
process.env.CLOUD_BROWSER_RUN=process.env.CLOUD_BROWSER_RUN||`cb_${Date.now().toString(36)}`;
module.exports=defineConfig({
 testDir:'./tests',testMatch:'valet-browser.spec.js',fullyParallel:false,workers:1,
 timeout:45000,expect:{timeout:10000},reporter:[['list']],
 outputDir:process.env.CLOUD_BROWSER_OUTPUT_DIR||path.join(os.tmpdir(),'messenger-cloud-browser-artifacts'),
 use:{baseURL:'http://127.0.0.1:3107',trace:'retain-on-failure',screenshot:'only-on-failure',permissions:['microphone'],launchOptions:{args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']}},
 projects:[{name:'chromium',use:{...devices['Desktop Chrome']}}],
 webServer:{command:`${process.execPath} tests/browser-server.js`,cwd:__dirname,url:'http://127.0.0.1:3107/api/health',reuseExistingServer:false,timeout:60000,env:{NODE_ENV:'test',CLOUD_BROWSER_RUN:process.env.CLOUD_BROWSER_RUN}},
});
