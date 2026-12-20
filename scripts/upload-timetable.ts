/**
 * npm run timetable:upload
 * Builds the datameet timetable index if it is missing, gzips it, and uploads it to the stack's S3 bucket
 * (output TimetableBucketName) as timetable_index.json.gz. The Lambda reads it from there.
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { aws, stackOutput } from './aws-cli';

const INDEX = process.env.TIMETABLE_INDEX ?? 'research/data/datameet/timetable_index.json';
const GZ = `${INDEX}.gz`;

if (!existsSync(INDEX)) {
  console.log(`${INDEX} missing: building it (downloads ~82 MB once).`);
  execSync('npm run timetable:index', { stdio: 'inherit' });
}
const raw = readFileSync(INDEX);
const gz = gzipSync(raw, { level: 9 });
writeFileSync(GZ, gz);
console.log(`Gzipped ${(raw.length / 1e6).toFixed(1)} MB -> ${(gz.length / 1e6).toFixed(1)} MB (${GZ}).`);

const bucket = stackOutput('TimetableBucketName');
aws(['s3', 'cp', GZ, `s3://${bucket}/timetable_index.json.gz`, '--content-type', 'application/gzip', '--only-show-errors']);
console.log(`Uploaded to s3://${bucket}/timetable_index.json.gz`);
