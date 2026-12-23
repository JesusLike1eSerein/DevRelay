import fs from 'node:fs/promises';
const id=(await fs.readFile('image-id.txt','utf8')).trim();if(!/^sha256:[a-f0-9]{64}$/.test(id))throw new Error('Actual docker image ID required');
const data={schemaVersion:1,commitSha:process.env.CI_COMMIT_SHA,images:[{reference:'devrelay-'+process.env.CI_PROJECT_ID+':sha-'+process.env.CI_COMMIT_SHA,digest:id,digestKind:'docker-image-config',format:'docker-archive',artifact:'image.docker.tar'}]};
await fs.writeFile('devrelay-artifacts.json',JSON.stringify(data,null,2)+'\n');
