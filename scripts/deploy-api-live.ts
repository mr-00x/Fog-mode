/**
 * npm run deploy:api:live
 * Builds the backend bundle and deploys the SAM stack straight from template.yaml (no `sam build`: the
 * functions ship the prebuilt dist/ folder). Passes OpsEmail (from OPS_EMAIL in the environment or .env)
 * every time, so the alarm email subscription is never dropped by a later deploy.
 */
import { resolve } from 'node:path';
import { EMAIL_RE, loadDotEnv, sh } from './aws-cli';

loadDotEnv();
const email = (process.env.OPS_EMAIL ?? '').trim();
if (email && !EMAIL_RE.test(email)) {
  console.error(`OPS_EMAIL '${email}' does not look like an email address.`);
  process.exit(1);
}
if (!email) console.warn('OPS_EMAIL not set: deploying without an alarm email subscription.');

sh('npm run build --workspace=@fog/backend');
const overrides = email ? ` --parameter-overrides OpsEmail=${email}` : '';
sh(`sam deploy --template-file template.yaml --no-fail-on-empty-changeset${overrides}`, resolve('services/backend'));
