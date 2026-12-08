const {validateDatabaseUrl}=require('../../../src/config/env');
const {loadCloudConfig}=require('../config');
function validateIntegrationEnvironment(env){
 for(const name of ['TEST_DATABASE_URL','CLOUD_TEST_REDIS_URL','CLOUD_TEST_S3_ENDPOINT','CLOUD_TEST_S3_ACCESS_KEY','CLOUD_TEST_S3_SECRET_KEY']){
  if(!env[name])throw new Error(`NOT RUN: ${name} is required for real integration tests.`);
 }
 validateDatabaseUrl(env.TEST_DATABASE_URL,'TEST_DATABASE_URL');
 const url=new URL(env.TEST_DATABASE_URL);
 if(env.NODE_ENV==='production'||!/^\/[a-zA-Z0-9_]+_test$/.test(url.pathname)||(url.searchParams.has('schema')&&url.searchParams.get('schema')!=='public'))throw new Error('NOT RUN: an explicit database ending in _test and public schema are required.');
 loadCloudConfig({...env,CLOUD_VARIANT:'combined',CLOUD_SCOPE:env.CLOUD_SCOPE||'integration-validation'});
}
module.exports={validateIntegrationEnvironment};
