# Prompt: deploy Fog Mode to AWS, from git clone to a working site

Copy everything below the line into the deploying agent. It is self-contained: every command, expected output and fix is written out. The code is already written and tested on branch `aws-deploy`. The agent only deploys.

---

You are deploying **Fog Mode**, a hackathon web app, to AWS. All code is written and tested. **Your job is to run the steps below in order, check each step's expected result, and report.** Do not redesign, refactor or "improve" anything. Do not edit code, unless a step or the troubleshooting table tells you exactly what to change.

## 0. What you will end up with

| AWS service | What it does in Fog Mode | Created by |
|---|---|---|
| CloudFormation (via AWS SAM) | One stack, `fog-mode`, in `ap-south-1`, holding everything below except Amplify and Budgets | `npm run deploy:api:live` |
| Lambda (2 functions, Node 22, arm64) | `api`: the HTTP API, including `GET /live/{train}`. `checker`: re-evaluates trips every minute. | stack |
| API Gateway (HTTP API) | Public HTTPS endpoint, CORS, throttling | stack |
| DynamoDB (`FogTable`) | Trips and events, plus the shared live-data cache, cooldowns and daily call counters | stack |
| EventBridge (2 schedules) | Checker every 1 min, API warm-up every 5 min | stack |
| SNS (2 topics) | `AlertTopic`: trip alerts by email. `OpsTopic`: live-data alarms to the team. | stack |
| Secrets Manager | Secret `fog-mode/live-api-keys`: the RailRadar and RailCore API keys | `npm run live:secret` |
| S3 | Bucket holding the gzipped train timetable, the last fallback for live lookups | stack + `npm run timetable:upload` |
| CloudWatch | Logs; metrics namespace `FogMode/Live`; dashboard `fog-mode-live`; 3 alarms | stack |
| X-Ray | Active tracing on both Lambdas | stack |
| Amplify Hosting | The React frontend | `npm run aws:amplify` + `npm run deploy:web` |
| AWS Budgets | Budget `fog-mode-credits`: emails at $25, $50 and $80 of usage before credits | `npm run aws:budget` |

Expected cost: well under $10 of the team's $100 credits. Secrets Manager costs about $0.40 a month, each alarm $0.10 a month, and everything else stays at pennies or in the free tier at hackathon traffic.

## 1. Hard rules (never break these)

1. **Never print, log, commit or paste API keys or AWS credentials.** They live only in the git-ignored `.env` file and in Secrets Manager. To check a key exists, check its *name* (step 4), never its value.
2. **Never run** `sam delete`, `aws cloudformation delete-stack`, `git push --force`, `git reset --hard`, or `rm -rf` on anything outside `.tmp-deploy/`. If a step seems to need one, **stop and ask the human.**
3. **Never edit** `packages/core/src/engine.ts` or `packages/core/src/engine.test.ts`.
4. **Region is always `ap-south-1`.** Every `aws` command below either passes `--region ap-south-1` or runs through a script that does.
5. **Do not call `/live/...` in a loop.** The RailRadar free quota is 500 calls a month for the whole team, and RailCore allows 100 a day. The smoke test makes at most one real upstream call. Run it at most 3 times in total.
6. **Work on branch `aws-deploy`.** Do not merge into `main` or any other branch.
7. If any step's result differs from "Expected", look it up in the troubleshooting table (section 6). If it isn't there, **stop and report** the exact command and output to the human. Don't guess.

## 2. Ask the human for these first (one message, then wait)

Send this message to the human, word for word, and wait for all the answers:

> Before I deploy, I need:
> 1. **AWS access.** Please run `aws configure` yourself in this terminal (Access key, Secret key, region `ap-south-1`, output `json`), or `aws configure sso` if you use SSO. Don't paste keys to me. The identity needs AdministratorAccess on the hackathon account, or at least: CloudFormation, IAM, Lambda, API Gateway, DynamoDB, SNS, EventBridge, S3, Secrets Manager, CloudWatch, X-Ray, Amplify, Budgets.
> 2. **The `.env` file.** Put it in the repo root (next to `package.json`), with the `RAILRADAR_API_KEY` and `RAILCORE_API_KEY` lines from the team guide "Fog Mode live data router: team guide".
> 3. **An email address for alarms and the budget** (for example, the team lead's). AWS will send one "Subscription Confirmation" email to it; someone must click "Confirm subscription". Budget alerts need no confirmation.
> 4. **Does the team already have an Amplify app for Fog Mode?** If yes, its App ID (looks like `d1a2b3c4d5e6f7`). If not, I'll create one.
> 5. **Access to the GitHub repo** `mr-00x/asdfgh` from this machine (SSH key or `gh auth login`), if the repo isn't cloned here already.

Write the email as `OPS_EMAIL` and the App ID (if any) as `AMPLIFY_APP_ID`. You'll use them below.

## 3. Shell

- **Windows:** use **Git Bash** for every command below, not PowerShell or cmd. In Git Bash, type `curl` normally.
- **macOS or Linux:** use bash or zsh.
- Run every command from the **repo root** unless a step says otherwise.

## 4. Steps

### Step 1: tools

Run:

```bash
git --version; node -v; npm -v; aws --version; sam --version
```

Expected: git 2.x, node **v22.x** (v20.12 or newer also works), npm 10 or newer, `aws-cli/2.x`, `SAM CLI, version 1.x`.

Install whatever is missing, then open a **new** terminal and run the line again:

| Missing | Windows (Git Bash or PowerShell) | macOS | Linux |
|---|---|---|---|
| Node 22 | `winget install CoreyButler.NVMforWindows`, then a new terminal: `nvm install 22 && nvm use 22` | `brew install node@22` | `curl -fsSL https://deb.nodesource.com/setup_22.x \| sudo -E bash - && sudo apt-get install -y nodejs` |
| AWS CLI v2 | `winget install Amazon.AWSCLI` | `brew install awscli` | `curl "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o awscliv2.zip && unzip awscliv2.zip && sudo ./aws/install` |
| SAM CLI | `winget install Amazon.SAM-CLI` | `brew install aws-sam-cli` | `pip install aws-sam-cli` |

Docker is **not** needed.

### Step 2: AWS identity and region

```bash
aws sts get-caller-identity --query "[Account,Arn]" --output text
aws configure get region
```

Expected: a 12-digit account number and an ARN, then `ap-south-1`. If the region is different, run `aws configure set region ap-south-1`. If the first command fails, the human hasn't finished `aws configure`: ask them, then wait.

### Step 3: get the code

If the repo is **not** on this machine yet:

```bash
git clone https://github.com/mr-00x/asdfgh.git
cd asdfgh
```

(Or `git clone git@github.com:mr-00x/asdfgh.git` with SSH.)

Then, in both cases:

```bash
git fetch origin
git switch aws-deploy
git pull --ff-only origin aws-deploy
git log --oneline -1
```

Expected: you are on `aws-deploy`, and the last commit message starts with `Deploy live-data router to AWS`, or is a later commit on that branch.

### Step 4: the .env file

Check the keys by **name only**. Never `cat` the file.

```bash
grep -c -E "^(RAILRADAR_API_KEY|RAILCORE_API_KEY)=.+" .env
git check-ignore .env
```

Expected: `2`, then `.env` (so git ignores it). If the count is less than 2, ask the human to fix `.env`.

Add the alarm email, using the `OPS_EMAIL` the human gave you:

```bash
grep -q "^OPS_EMAIL=" .env || printf "\nOPS_EMAIL=%s\n" "PUT_THE_EMAIL_HERE" >> .env
grep -c "^OPS_EMAIL=" .env
```

Replace `PUT_THE_EMAIL_HERE` with the real address before running. Expected: `1`.

### Step 5: install dependencies

```bash
npm ci
```

Expected: ends with `added N packages`, with no `ERR!` lines. Warnings and `npm audit` notices are fine. If `npm ci` fails, run `npm install` once instead.

### Step 6: verify the code locally

```bash
npm run test
npm run typecheck
npm run build --workspace=@fog/backend
npm run verify:sam
```

Expected:

- `test`: `Test Files 9 passed (9)` and `Tests 106 passed (106)`. A later commit may have more; any number is fine if 0 fail.
- `typecheck`: no lines containing `error TS`.
- `build`: lists `dist/api.js` (about 125 kb) and `dist/checker.js` (about 45 kb).
- `verify:sam`: `template.yaml is a valid SAM Template`. Lint warnings that are not errors are fine.

If any test fails, **stop and report**. Do not deploy failing code.

### Step 7: check the current stack state

```bash
aws cloudformation describe-stacks --stack-name fog-mode --region ap-south-1 --query "Stacks[0].StackStatus" --output text
```

| Output | Do |
|---|---|
| `Stack with id fog-mode does not exist` (an error) | Fine: step 10 creates it. |
| `CREATE_COMPLETE`, `UPDATE_COMPLETE` or `UPDATE_ROLLBACK_COMPLETE` | Fine: step 10 updates it. |
| Anything ending in `_IN_PROGRESS` | Wait 60 s and run it again until it isn't. |
| `ROLLBACK_COMPLETE`, `ROLLBACK_FAILED`, `DELETE_FAILED` or `UPDATE_ROLLBACK_FAILED` | **Stop and ask the human.** The stack must be deleted or repaired first, and you may not do that yourself. |

### Step 8: store the API keys in Secrets Manager

```bash
npm run live:secret
```

Expected: `Created secret fog-mode/live-api-keys in ap-south-1.` (or `Updated secret …` when re-run), then `Stored keys: RAILRADAR_API_KEY, RAILCORE_API_KEY (values not printed).`

### Step 9: build the timetable index (once per machine)

```bash
ls research/data/datameet/timetable_index.json 2>/dev/null || npm run timetable:index
```

Expected: the file path is printed, or the build ends with `5208 trains, 417080 stop rows -> research/data/datameet/timetable_index.json`. It downloads about 82 MB from GitHub (datameet/railways, CC0 licence) the first time.

### Step 10: deploy the backend stack

```bash
npm run deploy:api:live
```

It builds `dist/`, then runs `sam deploy --template-file template.yaml --parameter-overrides OpsEmail=<your OPS_EMAIL>`. It does **not** run `sam build`; that is deliberate, because the functions ship the prebuilt `dist/` folder.

Expected, after 2 to 6 minutes:

- a change set listing resources such as `TimetableBucket`, `OpsTopic`, `LiveDashboard`, `RailRadarQuotaAlarm` and `ApiFunction`;
- `Successfully created/updated stack - fog-mode in ap-south-1`;
- an **Outputs** table with `ApiUrl`, `TableName`, `TopicArn`, `TimetableBucketName`, `OpsTopicArn` and `DashboardUrl`.

Note `ApiUrl`, `TableName`, `TimetableBucketName` and `DashboardUrl` for the final report.

Always deploy with `npm run deploy:api:live`, never with plain `sam deploy`. The script passes `OpsEmail` every time; without it, a later deploy would remove the alarm email subscription.

### Step 11: upload the timetable to S3

```bash
npm run timetable:upload
```

Expected: `Gzipped 18.5 MB -> ~2 MB (...)`, then `Uploaded to s3://<TimetableBucketName>/timetable_index.json.gz`.

### Step 12: ask the human to confirm the alarm email

Tell the human:

> AWS sent an email "AWS Notification - Subscription Confirmation" to <OPS_EMAIL>, for the topic "Fog Mode Ops". Please click "Confirm subscription" in it.

You don't need to wait for this before continuing.

### Step 13: get the API URL for the frontend

```bash
npm run sync:api-url
cat apps/web/.env.production
```

Expected: `VITE_API_URL=https://<id>.execute-api.ap-south-1.amazonaws.com`. Store the value in a shell variable for the next steps:

```bash
export API_URL=$(sed -n 's/^VITE_API_URL=//p' apps/web/.env.production)
echo "$API_URL"
```

### Step 14: smoke-test the API

```bash
npm run smoke -- "$API_URL"
npm run smoke:live -- "$API_URL"
```

Expected:

- `smoke`: each call printed with status 200, 201 or 204 and its latency, ending with `Smoke check passed.`; no `ASSERTION FAILED`.
- `smoke:live`, three lines:
  - `GET /live/12004 (CNB arrival)  200 … source=railradar attempts=["railradar:ok"]`. `source=railcore` is also fine.
  - `GET /live/12004 again (cache)  200 … attempts=["railradar:cached"]`
  - `GET /live/12004 (bad station)  400 …`
  - then `smoke:live passed`.

The first live call after a deploy can take up to 3 s: it is a cold start, reading the secret.

If it prints `WARNING: only the timetable answered`, the live sources failed. Read `attempts` and use section 6.

### Step 15: deploy the frontend to Amplify

If the human gave an App ID, export it first: `export AMPLIFY_APP_ID=<id>`. Then:

```bash
npm run aws:amplify
```

Expected: `Using Amplify app <id>` or `Created Amplify app <id>`, then `AMPLIFY_APP_ID=<id>` and `Site URL (after deploy:web): https://main.<id>.amplifyapp.com`.

```bash
export AMPLIFY_APP_ID=<the id printed above>
npm run deploy:web
```

Expected: the Vite build output, then `Amplify deployment started (jobId=N).` Wait for it to finish:

```bash
aws amplify list-jobs --app-id "$AMPLIFY_APP_ID" --branch-name main --max-items 1 --region ap-south-1 --query "jobSummaries[0].status" --output text
```

Run that every 20 s until it prints `SUCCEED`; this usually takes under 2 minutes. If it prints `FAILED`, stop and report.

Then:

```bash
curl -s -o /dev/null -w "%{http_code}\n" "https://main.$AMPLIFY_APP_ID.amplifyapp.com/"
curl -s -o /dev/null -w "%{http_code}\n" "https://main.$AMPLIFY_APP_ID.amplifyapp.com/lab"
```

Expected: `200` and `200`. The second one proves the single-page-app rewrite rule works.

### Step 16: budget alert

```bash
npm run aws:budget -- "<OPS_EMAIL>"
```

Expected: `Created budget fog-mode-credits (account …): alerts to <email> at $25, $50, $80 of usage before credits.`, or `already exists`.

If it fails with `AccessDenied`, tell the human to do it in the console:

1. Open Billing and Cost Management, then Budgets, then Create budget.
2. Choose "Customize (advanced)", then "Cost budget".
3. Name it `fog-mode-credits`, set the period to Monthly and the amount to $100.
4. Under Advanced options, untick **Credits**.
5. Add alert thresholds of 25%, 50% and 80% of actual cost, sent to <OPS_EMAIL>.

### Step 17: check every service is really in use

Run each command; all should match "Expected". Metrics and traces can take up to 5 minutes to appear after step 14; if one is empty, wait 5 minutes and run it once more.

```bash
R="--region ap-south-1"
TABLE=$(aws cloudformation describe-stacks --stack-name fog-mode $R --query "Stacks[0].Outputs[?OutputKey=='TableName'].OutputValue" --output text)
BUCKET=$(aws cloudformation describe-stacks --stack-name fog-mode $R --query "Stacks[0].Outputs[?OutputKey=='TimetableBucketName'].OutputValue" --output text)

# Lambda + X-Ray: both functions should show Active
aws lambda list-functions $R --query "Functions[?starts_with(FunctionName,'fog-mode')].[FunctionName,TracingConfig.Mode]" --output table

# Secrets Manager
aws secretsmanager describe-secret --secret-id fog-mode/live-api-keys $R --query Name --output text

# S3
aws s3 ls "s3://$BUCKET/" $R

# DynamoDB shared live cache (items with pk LIVE#..., LIVECAP#...)
aws dynamodb scan --table-name "$TABLE" $R --filter-expression "begins_with(pk, :p)" --expression-attribute-values '{":p":{"S":"LIVE"}}' --projection-expression "pk,sk" --output table

# CloudWatch metrics and alarms
aws cloudwatch list-metrics --namespace FogMode/Live $R --query "Metrics[].[MetricName,Dimensions[0].Value]" --output table
aws cloudwatch describe-alarms --alarm-name-prefix fog-mode $R --query "MetricAlarms[].[AlarmName,StateValue]" --output table

# SNS subscriptions (PendingConfirmation until the human clicks the email)
aws sns list-subscriptions $R --query "Subscriptions[?contains(TopicArn,'fog-mode')].[Protocol,SubscriptionArn]" --output table

# EventBridge schedules
aws events list-rules $R --query "Rules[?contains(Name,'fog-mode')].[Name,ScheduleExpression,State]" --output table

# X-Ray traces from the last 30 minutes (Git Bash / Linux date syntax; on macOS use: date -u -v-30M +%s)
aws xray get-trace-summaries $R --start-time $(date -u -d '-30 min' +%s) --end-time $(date -u +%s) --query "length(TraceSummaries)"
```

Expected:

- both functions `Active`;
- the secret name;
- `timetable_index.json.gz`;
- at least `LIVE#railradar:12004 | CACHE` and one `LIVECAP#railradar#<date> | COUNT`;
- metrics including `Answers railradar` and `LatencyMs railradar`;
- 3 alarms, `OK` or `INSUFFICIENT_DATA`;
- the email subscriptions;
- 2 rules, `ENABLED`;
- a trace count above 0.

### Step 18: commit and push

The deploy should not change any tracked file. Check:

```bash
git status --short
```

Expected: empty. `.env`, `apps/web/.env.production`, `.tmp-deploy/` and `research/data/` are git-ignored.

If you had to change a tracked file because of the troubleshooting table, commit only that file:

```bash
git add <that file>
git commit -m "Fix <what> for AWS deploy"
git push origin aws-deploy
```

**Never** `git add -A` or `git add .`, and never push with `--force`.

### Step 19: final report to the human

Reply with exactly this, filled in:

```
Fog Mode is deployed (ap-south-1, account <12-digit id>).

Site:        https://main.<AMPLIFY_APP_ID>.amplifyapp.com
API:         <ApiUrl>
Live lookup: <ApiUrl>/live/12004?station=CNB&side=arrival
Dashboard:   <DashboardUrl>

Checks:
- npm run test: <N> passed, 0 failed
- smoke: passed | smoke:live: passed (source = <railradar/railcore>)
- Site / and /lab: 200 / 200
- Services verified (step 17): Lambda+X-Ray, API Gateway, DynamoDB, EventBridge, SNS, Secrets Manager, S3, CloudWatch (metrics, 3 alarms, dashboard), Amplify, Budgets

Waiting on you:
- Click "Confirm subscription" in the AWS email sent to <OPS_EMAIL> (topic Fog Mode Ops).
<anything that failed or was skipped, with the exact error>
```

## 5. How the live lookup works (background only; you don't need to act on this)

`GET /live/{train}?station=CNB&side=arrival|departure[&date=YYYY-MM-DD]` tries RailRadar, then RailCore, then the S3 timetable. It always returns `{ok, query, source, live, data, quota?, attempts, error?}`, with HTTP 200, 400 (`BAD_REQUEST`), 404 (`NOT_FOUND`) or 502 (`ALL_SOURCES_FAILED`).

- Answers are cached in DynamoDB for 10 minutes.
- A source that returns 401, 403 or 429 is skipped for 10 minutes; after a timeout or 5xx, for 1 minute.
- Daily caps of 15 RailRadar and 60 RailCore calls are counted in DynamoDB. A capped source shows `skipped: daily call cap reached`.
- The trip checker still uses the simulator: this is intended.
- Full guide: `LIVE_DATA_ROUTER.md`.

## 6. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `aws: command not found` / `sam: command not found` | Not installed, or the terminal was opened before installing | Step 1, then open a new terminal |
| `Unable to locate credentials` / `ExpiredToken` | AWS login missing or expired | Ask the human to run `aws configure` (or `aws sso login`) again |
| `npm ci` fails with `Cannot read properties of null (reading 'location')` | npm bug with workspaces | Run `npm install` instead |
| `process.loadEnvFile is not a function` | Node older than 20.12 | Install Node 22 (step 1) |
| Step 6 test failures | Code problem | Stop and report the failing test names and messages |
| `verify:sam` → `Error: Template file not found` | Wrong directory | Run it from the repo root |
| deploy → `Requires capabilities : [CAPABILITY_IAM]` | samconfig not read | Run from the repo root with `npm run deploy:api:live`, not `sam deploy` by hand |
| deploy → `S3 Bucket not specified` / `resolve_s3` error | samconfig not read | Same as above |
| deploy → `No changes to deploy` | Already up to date | Fine, continue |
| deploy → `CREATE_FAILED` / `UPDATE_ROLLBACK_COMPLETE` | A resource failed | Run `aws cloudformation describe-stack-events --stack-name fog-mode --region ap-south-1 --max-items 15 --query "StackEvents[?contains(ResourceStatus,'FAILED')].[LogicalResourceId,ResourceStatusReason]" --output table`, then stop and report that table |
| deploy → `is in ROLLBACK_COMPLETE state and can not be updated` | First create failed earlier | **Stop and ask the human**; the stack must be deleted, and you may not do that |
| deploy → `AccessDenied` / `not authorized to perform: iam:CreateRole` | The identity lacks permissions | Ask the human for AdministratorAccess (step 2 message) |
| `live:secret` → `AccessDeniedException` | No Secrets Manager rights | Same as above |
| `timetable:upload` → `Stack 'fog-mode' has no output 'TimetableBucketName'` | Old template deployed | Re-run step 10 on branch `aws-deploy` |
| `smoke:live` 502 with `railradar:skipped` `RAILRADAR_API_KEY not set` | Secret missing, or the Lambda started before the secret existed | Re-run step 8, wait 1 minute, run `smoke:live` again (counts toward the 3-run limit) |
| `smoke:live` attempts show `failed:401` | Wrong key in `.env` | Ask the human for the correct key, fix `.env`, re-run step 8. The source then rests 10 minutes: wait 10 minutes before testing again. |
| `smoke:live` attempts show `failed:429` or `skipped` `daily call cap reached` | Quota or daily cap used up | Normal protection. RailCore or the timetable should still answer; report it. Do not raise the caps. |
| `smoke:live` only `datameet` answered and `datameet` failed with `NoSuchKey` | Timetable not uploaded | Step 11 |
| `smoke:live` 500 `INTERNAL_ERROR` | Lambda error | `aws logs tail /aws/lambda/$(aws lambda list-functions --region ap-south-1 --query "Functions[?contains(FunctionName,'ApiFunction')].FunctionName" --output text) --since 15m --region ap-south-1`, then report the error lines |
| `deploy:web` → `VITE_API_URL is missing` | Step 13 skipped | Step 13 |
| `deploy:web` → `Compress-Archive` error (Windows) | PowerShell missing from PATH in Git Bash | Run `npm run deploy:web` from PowerShell instead, after `$env:AMPLIFY_APP_ID='<id>'` |
| `deploy:web` → `BadRequestException ... branch ... connected to a repository` | The Amplify app is linked to Git, not manual deploy | Stop and ask the human; they may want a new app (unset `AMPLIFY_APP_ID`, run step 15) |
| Site `/lab` returns 404 | Rewrite rule missing | Re-run `npm run aws:amplify` |
| Browser shows CORS errors | Wrong API URL baked in | Repeat step 13, then `npm run deploy:web` |
| `aws:budget` → `AccessDenied` | Budgets rights missing (IAM access to billing not enabled) | Console steps in step 16 |
| step 17 metrics or traces empty | Not flushed yet | Wait 5 minutes and run once more; if still empty, report it |
| `date: invalid option -- 'd'` (macOS) | BSD date | Use `date -u -v-30M +%s` |

## 7. Re-deploying later

After pulling new commits on `aws-deploy`, run steps 6, 10 and 14 (and step 15's `npm run deploy:web` if the frontend changed). Steps 8, 9, 11, 12 and 16 are one-time; re-run step 8 only when the API keys change.

## 8. Things you must not do

- Don't open the AWS console to "fix" resources by hand. Every change goes through the template and `npm run deploy:api:live`.
- Don't raise `LIVE_CAP_RAILRADAR` or `LIVE_CAP_RAILCORE`, or lower `LIVE_CACHE_MS`.
- Don't put API keys in `template.yaml`, in Lambda environment variables, in `apps/web`, or in any `VITE_` variable.
- Don't wire the live router into the checker or into trip creation. That is a product decision for the team.
- Don't delete the stack, the bucket, the secret or the table.
