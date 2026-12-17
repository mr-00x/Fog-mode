import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const stackName = process.env.STACK_NAME ?? 'fog-mode';
const region = process.env.AWS_REGION ?? 'ap-south-1';

const cmd = `aws cloudformation describe-stacks --stack-name ${stackName} --region ${region} --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue" --output text`;

const apiUrl = execSync(cmd, { encoding: 'utf8' }).trim();
if (!apiUrl || apiUrl === 'None' || !apiUrl.startsWith('https://')) {
  console.error(`Failed to read valid ApiUrl from CloudFormation stack '${stackName}' in ${region}. Got: '${apiUrl}'`);
  process.exit(1);
}

const outPath = resolve(process.cwd(), 'apps/web/.env.production');
writeFileSync(outPath, `VITE_API_URL=${apiUrl}\n`, 'utf8');
console.log(`Wrote ${outPath} -> VITE_API_URL=${apiUrl}`);
