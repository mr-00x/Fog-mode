# Deploying Fog Mode

How Fog Mode is deployed on AWS, and how to deploy or update it yourself. For a version written for another AI agent to follow step by step, with expected output for every command, see [DEPLOY_AWS_PROMPT.md](DEPLOY_AWS_PROMPT.md).

## Live deployment

| What | Where |
|---|---|
| Website | **https://main.d1gh11akt625ef.amplifyapp.com/** |
| API | `https://w5ec4286y7.execute-api.ap-southeast-2.amazonaws.com` |
| Region | **ap-southeast-2 (Sydney)**. The repo's default (`samconfig.toml` and the scripts) is still ap-south-1, so always set `AWS_REGION` as shown below. |
| Amplify app ID | `d1gh11akt625ef`, branch `main` |
| Stack | CloudFormation stack `fog-mode` |
| Branch deployed | `v2` |

Quick health check, no AWS login needed:

```bash
curl -s https://w5ec4286y7.execute-api.ap-southeast-2.amazonaws.com/meta | head -c 300   # JSON with "runtime":"aws"
curl -s -o /dev/null -w "%{http_code}\n" https://main.d1gh11akt625ef.amplifyapp.com/lab   # 200
```

## What gets deployed

| AWS service | What it does | Created by |
|---|---|---|
| CloudFormation (AWS SAM) | One stack, `fog-mode`, that holds everything below except Amplify and Budgets | `npm run deploy:api:live` |
| Lambda | `api` serves the HTTP API, including `GET /live/{train}`. `checker` re-evaluates active trips every minute. Node 22, arm64. | stack |
| API Gateway (HTTP API) | Public HTTPS endpoint with CORS and throttling | stack |
| DynamoDB (`FogTable`) | Trips and events, plus the live-data cache, cooldowns and daily call counters | stack |
| EventBridge | Runs the checker every minute and warms up `api` every 5 minutes | stack |
| SNS | `AlertTopic` sends trip alert emails; `OpsTopic` sends live-data alarms to the team | stack |
| Secrets Manager | `fog-mode/live-api-keys`, holding the RailRadar and RailCore keys | `npm run live:secret` |
| S3 | Gzipped train timetable, the last fallback for `/live` lookups | stack + `npm run timetable:upload` |
| CloudWatch | Logs, `FogMode/Live` metrics, dashboard `fog-mode-live`, 3 alarms | stack |
| X-Ray | Tracing on both Lambdas | stack |
| Amplify Hosting | The React site | `npm run aws:amplify` + `npm run deploy:web` |
| AWS Budgets | Budget `fog-mode-credits`, emails at $25, $50 and $80 | `npm run aws:budget` |

Expected cost at hackathon traffic: well under $10 of the $100 credits. Secrets Manager is about $0.40 a month and each alarm $0.10 a month; everything else is pennies or free tier.

## Before you start

1. **Tools:** Node 22, npm 10+, AWS CLI v2 and SAM CLI. Docker is not needed.

   ```bash
   node -v; aws --version; sam --version
   ```

2. **AWS access:** run `aws configure` (or `aws configure sso`) yourself. The identity needs AdministratorAccess on the hackathon account, or at least CloudFormation, IAM, Lambda, API Gateway, DynamoDB, SNS, EventBridge, S3, Secrets Manager, CloudWatch, X-Ray, Amplify and Budgets.

3. **`.env` in the repo root** (git-ignored, never commit it), with at least:

   ```
   RAILRADAR_API_KEY=...
   RAILCORE_API_KEY=...
   OPS_EMAIL=team-lead@example.com
   ```

   The keys are in the team guide "Fog Mode live data router: team guide". `OPS_EMAIL` receives the alarm and budget emails.

4. **Region:** export it in the shell, not in `.env`. Some scripts read it before `.env` is loaded.

   ```bash
   export AWS_REGION=ap-southeast-2        # Git Bash / macOS / Linux
   $env:AWS_REGION = "ap-southeast-2"      # PowerShell
   ```

On Windows, use Git Bash for the commands below, except `deploy:web`, which also works from PowerShell.

## First deploy (one time)

Skip the steps marked *once* if the stack already exists. The live deployment above has already been through all of them.

```bash
# 1. Code
git clone https://github.com/mr-00x/asdfgh.git && cd asdfgh
git switch v2 && git pull --ff-only origin v2

# 2. Install and check
npm install
npm run test && npm run typecheck && npm run verify:sam

# 3. Store the live API keys in Secrets Manager (once; again only when a key changes)
npm run live:secret

# 4. Build the timetable index (once per machine, downloads ~82 MB from datameet/railways)
npm run timetable:index

# 5. Deploy the backend stack: builds dist/ and runs sam deploy (2-6 minutes)
npm run deploy:api:live

# 6. Upload the timetable to the stack's S3 bucket (once)
npm run timetable:upload

# 7. Write the API URL for the frontend into apps/web/.env.production (git-ignored)
npm run sync:api-url

# 8. Smoke-test the API (smoke:live makes one real upstream call; don't loop it)
API_URL=$(sed -n 's/^VITE_API_URL=//p' apps/web/.env.production)
npm run smoke -- "$API_URL"
npm run smoke:live -- "$API_URL"

# 9. Amplify app with the SPA rewrite rule (once). Reuses the app if AMPLIFY_APP_ID is set.
export AMPLIFY_APP_ID=d1gh11akt625ef
npm run aws:amplify

# 10. Build the site with VITE_API_URL and upload it to Amplify
npm run deploy:web

# 11. Budget alerts to OPS_EMAIL from .env (once)
npm run aws:budget
```

After step 5, AWS emails `OPS_EMAIL` an "AWS Notification - Subscription Confirmation" for the topic "Fog Mode Ops". Someone has to click **Confirm subscription**.

Always deploy the backend with `npm run deploy:api:live`, not plain `sam deploy`. The script passes `OpsEmail` every time (without it the alarm email subscription is removed) and, with `AWS_REGION` set, the right region.

### Live trains (beta) needs one extra setting

The **Live trains (beta)** option on the home page reads `RAILCORE_API_KEY` from the **`api` and `checker` Lambda environment variables**, not from Secrets Manager. `template.yaml` doesn't set it, so after a deploy from the repo the option is greyed out. On the live deployment it was added outside the repo. To turn it on, open the Lambda console, go to each function's Configuration, then Environment variables, add `RAILCORE_API_KEY`, and save. See [Known issues](#known-issues).

## Check that it works

```bash
curl -s -o /dev/null -w "%{http_code}\n" "https://main.$AMPLIFY_APP_ID.amplifyapp.com/"      # 200
curl -s -o /dev/null -w "%{http_code}\n" "https://main.$AMPLIFY_APP_ID.amplifyapp.com/lab"   # 200: SPA rewrite works
aws amplify list-jobs --app-id "$AMPLIFY_APP_ID" --branch-name main --max-items 1 \
  --query "jobSummaries[0].status" --output text                                            # SUCCEED
```

In the browser: **Run the fog demo** should open a trip that goes from Safe to Watch to At risk over a few minutes. The header should end in "running on AWS".

To check every service is really in use (Lambda and X-Ray, Secrets Manager, S3, the DynamoDB live cache, CloudWatch metrics and alarms, SNS, EventBridge), run the commands in step 17 of [DEPLOY_AWS_PROMPT.md](DEPLOY_AWS_PROMPT.md#step-17-check-every-service-is-really-in-use) with `--region ap-southeast-2` in place of `ap-south-1`.

## Updating the live deployment

After pulling new commits on `v2`, with `AWS_REGION` exported:

| What changed | Run |
|---|---|
| Backend (`services/backend`, `packages/core`) | `npm run test`, then `npm run deploy:api:live`, then `npm run smoke -- "$API_URL"` |
| Frontend only (`apps/web`) | `npm run sync:api-url`, then `AMPLIFY_APP_ID=d1gh11akt625ef npm run deploy:web` |
| A live API key | Update `.env`, then `npm run live:secret`. For Live trains also update the Lambda variable. |
| Timetable data | `npm run timetable:index`, then `npm run timetable:upload` |

After a backend deploy, check that Live trains (beta) is still enabled on the site. If it's greyed out, re-add the Lambda variable (see above).

## Known issues

- **Live trains key lives outside the template.** As described above, a backend deploy can remove the `RAILCORE_API_KEY` Lambda variable. The proper fix is to have the Live trains provider read the key from the `fog-mode/live-api-keys` secret, as `/live` already does. That's a small code change that hasn't been made yet.
- **The RailCore daily counter doesn't persist in Lambda.** The Live trains client stops at 80 calls a day, but it saves its counter to `.data/railcore-quota.json`, which Lambda can't write. So each running Lambda instance counts separately, and the count resets on cold starts. RailCore's own limit (100 a day, 500 a month) still applies and answers 429 when it's hit. The `/live` router is not affected: its caps are kept in DynamoDB.
- **Video size.** The background video (`apps/web/public/media/train-bg.mp4`) is 11 MB, and every first visit downloads it. Re-encode it to about 2-3 MB (720p) before heavy use.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| The stack appears in ap-south-1, not ap-southeast-2 | `AWS_REGION` not exported | `export AWS_REGION=ap-southeast-2` and run again |
| `Unable to locate credentials` / `ExpiredToken` | AWS login missing or expired | `aws configure` or `aws sso login` |
| `npm ci` fails with `Cannot read properties of null (reading 'location')` | npm workspaces bug | Use `npm install` |
| deploy says `ROLLBACK_COMPLETE ... can not be updated` | An earlier first deploy failed | Ask the team before deleting anything; the stack has to be deleted first |
| deploy says `AccessDenied` / `iam:CreateRole` | Missing permissions | Get AdministratorAccess on the account |
| `deploy:web` says `VITE_API_URL is missing` | Step 7 skipped | `npm run sync:api-url` |
| Site `/lab` returns 404 | SPA rewrite rule missing | `npm run aws:amplify` |
| Browser shows CORS errors | The site was built with the wrong API URL | `npm run sync:api-url`, then `npm run deploy:web` |
| Live trains option greyed out on the site | `RAILCORE_API_KEY` missing from the Lambda environment | See [Live trains](#live-trains-beta-needs-one-extra-setting) |
| `smoke:live` shows `failed:401` | Wrong key | Fix `.env`, then `npm run live:secret`; wait 10 minutes before testing again |
| `smoke:live` shows `failed:429` or `daily call cap reached` | Quota used up | Expected protection; don't raise the caps |

More cases, with exact commands: [DEPLOY_AWS_PROMPT.md section 6](DEPLOY_AWS_PROMPT.md#6-troubleshooting).

## Tearing it down

Only after judging, and only with the team's agreement. This deletes the table, the bucket contents and all trips.

```bash
aws s3 rm "s3://$(aws cloudformation describe-stacks --stack-name fog-mode --query "Stacks[0].Outputs[?OutputKey=='TimetableBucketName'].OutputValue" --output text)" --recursive
sam delete --stack-name fog-mode --region "$AWS_REGION"
aws secretsmanager delete-secret --secret-id fog-mode/live-api-keys --region "$AWS_REGION"
```

Then delete the Amplify app and the `fog-mode-credits` budget in the console.
