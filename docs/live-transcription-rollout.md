# AWS live transcription: rollout plan

Status on the date of writing (November 30, 2026): **not deployed, not
verified in AWS.** The hosted demo shows live words through the browser's own
speech recognition. The read-only security review on November 29 found that
the `POST /transcription-streams` route is not deployed. The frontend flag
`NEXT_PUBLIC_SPEAKUP_AWS_STREAMING` is off in the hosted build. Update this
line only after the verification steps below pass.

This plan enables the streaming code that already exists. It does not rebuild
it, and it does not apply the rest of `infra/speakup.yaml` to the stack.

## What already exists

| Part | Where | State |
| --- | --- | --- |
| Session endpoint `POST /transcription-streams` | `infra/lambda/api/index.py` (`_streaming_session`) | Built; returns a SigV4 WebSocket URL signed with the Lambda role's temporary credentials, valid for 60 seconds, with `cache-control: no-store` |
| Route, behind the Cognito JWT authorizer | `infra/speakup.yaml` (`CreateTranscriptionStreamRoute`, development stacks only) | In the repository template; not deployed |
| Permission `transcribe:StartStreamTranscriptionWebSocket` | `infra/speakup.yaml` (`ApiFunctionRole`, development stacks only) | In the repository template; not deployed |
| Browser client: 16 kHz PCM over the event-stream WebSocket | `frontend/web/lib/live-transcription.ts` | Built; off unless `NEXT_PUBLIC_SPEAKUP_AWS_STREAMING=1` |
| Recorder integration, notices and fallbacks | `frontend/web/components/RecorderUploader.tsx` | Built |
| Tests | `tests/test_aws_payload_api_handler.py`, `tests/test_api_checkpoints.py`, `frontend/web/tests/unit/live-transcription.test.ts`, `frontend/web/tests/components/RecorderUploader.live-transcript.test.tsx` | Passing; all mocked, so they do not show that a real AWS stream works |

The handler and its tests cover:
- a request without a signed-in user returns 401;
- a credential failure returns a generic 503;
- the signed URL carries a session token and no secret key;
- the URL is not written to the logs.

The API Gateway access log format records the request ID, route, status and
latency only, never response bodies.

## Signed-in and signed-out behaviour

With `NEXT_PUBLIC_SPEAKUP_AWS_STREAMING=1`:

- **Signed in:** while recording, live words and pace come from Amazon
  Transcribe. The recorder says that Amazon Transcribe receives microphone
  audio while recording.
- **Signed out** (for example on the 2-minute practice page, where sign-in
  happens before the score is saved):
  - there are **no live words**, and the browser's own speech recognition
    is **not** used as a fallback;
  - the recorder says: "Sign in before recording to use the live transcript.
    You can still record and submit this take."
  - recording and submission (after sign-in) work as before.
- **Stream fails** (session request, connection or Transcribe error): the
  recorder says "Live transcription is unavailable. You can still submit this
  recording for analysis." Recording continues, and the take can be
  submitted. There is no fallback to browser speech recognition during that
  take.

With the flag unset (today's hosted demo), everyone gets the browser's speech
recognition where the browser supports it, signed in or not.

So enabling the flag is a trade: signed-in users get Amazon Transcribe's live
words, while signed-out visitors lose the live words they get today. If
signed-out visitors should keep browser live words, that is a small,
separate frontend change; it is not part of this rollout.

## What the deployment changes

Only these resource changes are expected. Anything else in the change set means
stop and investigate.

| Logical ID | Type | Action | Why |
| --- | --- | --- | --- |
| `CreateTranscriptionStreamRoute` | `AWS::ApiGatewayV2::Route` | Add | The JWT-protected session route |
| `ApiFunctionRole` | `AWS::IAM::Role` | Modify, no replacement | Adds the streaming permission to the inline policy |
| `ApiFunction` | `AWS::Lambda::Function` | Modify, no replacement | New API package (`ApiCodeS3Key`/`ApiCodeS3Version`) |
| `UploadTriggerFunction` | `AWS::Lambda::Function` | Modify, no replacement | Shares the API package, so its code version changes too |

The HTTP API stage uses `AutoDeploy`, so the new route goes live with the
stack update.

The patch is built from the template that is **actually deployed**, which
`get-template` saves, not from this repository's template. It adds only the
route and the permission. Every stack parameter keeps its previous value except
`ApiCodeS3Key` and `ApiCodeS3Version`. That preserves:
- both CORS origins;
- the processor key and version;
- the Bedrock mode, model and feedback switch;
- the audio image;
- the bucket, limits and alarm topic;
- the empty Google client ID, so Google sign-in stays off.

`scripts/streaming_rollout.py` does the patching locally and never calls AWS.
It refuses to continue when:
- the deployed template lacks the development condition;
- the route exists under another name;
- the patch would remove any deployed line.

## Local preparation (no AWS)

From the repository root of the demo-readiness checkout:

```bash
cd /Users/james/DS3/DS3_SpeakUp-mvp
python -m pytest -q -p no:cacheprovider tests/test_aws_payload_api_handler.py tests/test_api_checkpoints.py tests/test_streaming_rollout.py
python scripts/build_lambda_packages.py
shasum -a 256 build/lambda/api.zip
```

Every command below writes into `build/streaming-rollout/`. The `build/` folder
is ignored by git. Never commit those files: they hold account IDs and the
deployed configuration.

## 1. Read-only inspection

These commands only read from AWS. Run them in one terminal session:

```bash
export AWS_PROFILE=speakup AWS_REGION=us-east-2 STACK=speakup-dev
OUT=build/streaming-rollout; mkdir -p "$OUT"

aws sts get-caller-identity --query '{Account:Account,Arn:Arn}'
aws cloudformation describe-stacks --stack-name "$STACK" > "$OUT/stack.json"
aws cloudformation get-template --stack-name "$STACK" --template-stage Original > "$OUT/get-template.json"
aws cloudformation list-change-sets --stack-name "$STACK" --query 'Summaries[].{Name:ChangeSetName,Status:Status,Exec:ExecutionStatus}'

API_ID=$(aws cloudformation describe-stack-resource --stack-name "$STACK" --logical-resource-id HttpApi --query StackResourceDetail.PhysicalResourceId --output text)
API_FN=$(aws cloudformation describe-stack-resource --stack-name "$STACK" --logical-resource-id ApiFunction --query StackResourceDetail.PhysicalResourceId --output text)
API_ROLE=$(aws cloudformation describe-stack-resource --stack-name "$STACK" --logical-resource-id ApiFunctionRole --query StackResourceDetail.PhysicalResourceId --output text)
BUCKET=$(aws cloudformation describe-stack-resource --stack-name "$STACK" --logical-resource-id DataBucket --query StackResourceDetail.PhysicalResourceId --output text)

aws apigatewayv2 get-routes --api-id "$API_ID" > "$OUT/routes.json"
aws apigatewayv2 get-api --api-id "$API_ID" --query CorsConfiguration
aws lambda get-function-configuration --function-name "$API_FN" --query '{CodeSha256:CodeSha256,LastModified:LastModified,Runtime:Runtime}'
aws iam get-role-policy --role-name "$API_ROLE" --policy-name ApiDataAccess > "$OUT/api-role-policy.json"
aws iam simulate-principal-policy --policy-source-arn "$(aws iam get-role --role-name "$API_ROLE" --query Role.Arn --output text)" \
  --action-names transcribe:StartStreamTranscriptionWebSocket --query 'EvaluationResults[].{Decision:EvalDecision,Org:OrganizationsDecisionDetail}'
aws s3api get-bucket-cors --bucket "$BUCKET"

# The deployed API package, for comparing handlers. The download link is signed:
# it is used directly and never printed.
curl -sf -o "$OUT/deployed-api.zip" "$(aws lambda get-function --function-name "$API_FN" --query Code.Location --output text)"

python scripts/streaming_rollout.py summarize "$OUT"
```

Before going on, check that:

- the stack status ends in `_COMPLETE` and has no rollback;
- no change set is pending;
- `Environment` is `dev`;
- both CORS origins are listed (`http://localhost:3000` and `https://ds3speakup.vercel.app`);
- `GoogleClientId` is empty;
- the simulation decision is `implicitDeny` before the change. An
  `explicitDeny` from Organizations would block streaming even after the change;
  stop and resolve that with the account owner first.

Then read `build/streaming-rollout/api-handler.diff`. It shows how the deployed
API handler differs from this branch's handler. The new package replaces the
whole handler, so any difference beyond the streaming session (lines around
`_streaming_session` and the `POST /transcription-streams` dispatch) also
ships. Decide whether those changes may ship too. If not, stop: the API package
would need to be built from the deployed revision plus the streaming code.

## 2. Upload and create the change set (no execution)

Uploading new objects and creating a change set do not change the running
stack.

```bash
SHA=$(shasum -a 256 build/lambda/api.zip | cut -c1-12)
API_KEY="deployments/speakup-dev/api-live-transcription-$SHA.zip"
aws s3api put-object --bucket "$BUCKET" --key "$API_KEY" --body build/lambda/api.zip --query VersionId --output text > "$OUT/api-version.txt"
API_VERSION=$(cat "$OUT/api-version.txt")

python scripts/streaming_rollout.py patch "$OUT" --api-key "$API_KEY" --api-version "$API_VERSION"
diff -u "$OUT/rollback-template.yaml" "$OUT/streaming-template.yaml"   # .json if the deployed template is JSON
```

The diff must contain only added lines:
- the `StartLiveTranscription` statement under `ApiFunctionRole`;
- the `CreateTranscriptionStreamRoute` resource.

```bash
TEMPLATE_KEY="deployments/speakup-dev/templates/live-transcription-$SHA.yaml"
aws s3api put-object --bucket "$BUCKET" --key "$TEMPLATE_KEY" --body "$OUT/streaming-template.yaml" --query VersionId --output text
aws cloudformation create-change-set --stack-name "$STACK" \
  --change-set-name "live-transcription-$SHA" \
  --template-url "https://$BUCKET.s3.$AWS_REGION.amazonaws.com/$TEMPLATE_KEY" \
  --parameters "file://$OUT/parameters.json" \
  --capabilities CAPABILITY_IAM
aws cloudformation wait change-set-create-complete --stack-name "$STACK" --change-set-name "live-transcription-$SHA"
aws cloudformation describe-change-set --stack-name "$STACK" --change-set-name "live-transcription-$SHA" \
  --query 'Changes[].ResourceChange.{Action:Action,Id:LogicalResourceId,Type:ResourceType,Replace:Replacement,Scope:Scope}' --output table
```

Compare the table with [What the deployment changes](#what-the-deployment-changes):
- four rows;
- `Replace` is `False` on each modified row;
- no deletions;
- nothing touching storage, tables, the state machine, the processor, Cognito or CORS.

If anything else appears, delete the change set and stop:

```bash
aws cloudformation delete-change-set --stack-name "$STACK" --change-set-name "live-transcription-$SHA"
```

## 3. Execute

This is the only step that changes the running stack.

```bash
aws cloudformation execute-change-set --stack-name "$STACK" --change-set-name "live-transcription-$SHA"
aws cloudformation wait stack-update-complete --stack-name "$STACK"
aws cloudformation describe-stacks --stack-name "$STACK" --query 'Stacks[0].StackStatus'
```

A failed update rolls back automatically. Check the result with
`aws cloudformation describe-stack-events --stack-name "$STACK" --max-items 30`.

## 4. Verify the backend (no frontend change)

```bash
API_URL=$(aws cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='ApiEndpoint'].OutputValue" --output text)
aws apigatewayv2 get-routes --api-id "$API_ID" --query "Items[?RouteKey=='POST /transcription-streams'].{Auth:AuthorizationType,Target:Target}"
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$API_URL/transcription-streams"   # expect 401
aws iam simulate-principal-policy --policy-source-arn "$(aws iam get-role --role-name "$API_ROLE" --query Role.Arn --output text)" \
  --action-names transcribe:StartStreamTranscriptionWebSocket --query 'EvaluationResults[].EvalDecision'   # expect allowed
```

If the stack's API output has a different name, read it from
`describe-stacks` first. With a signed-in test user's access token in
`SPEAKUP_E2E_JWT`, this prints only the response's field names and expiry,
never the signed URL:

```bash
curl -s -X POST -H "Authorization: Bearer $SPEAKUP_E2E_JWT" -H 'content-type: application/json' -d '{}' "$API_URL/transcription-streams" \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print(sorted(d), d.get("expires_at"))'
```

Check the API log group for the session request: it should show a 201 and no
URL. Hosted processing is unchanged; the processor and workflow are not part
of this update.

## 5. Verify streaming without deploying the visual redesign

Build **this demo-readiness checkout** locally against the deployed backend.
`http://localhost:3000` is already an allowed CORS origin, the browser treats
localhost as secure for microphone access, and nothing on Vercel changes.

```bash
cd /Users/james/DS3/DS3_SpeakUp-mvp/frontend/web
export NEXT_PUBLIC_SPEAKUP_API_URL="$API_URL"
export NEXT_PUBLIC_COGNITO_USER_POOL_ID=$(aws cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue" --output text)
export NEXT_PUBLIC_COGNITO_USER_POOL_CLIENT_ID=$(aws cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='UserPoolClientId'].OutputValue" --output text)
export NEXT_PUBLIC_SPEAKUP_AWS_STREAMING=1
npm run build && npx next start --port 3000
```

Leave `NEXT_PUBLIC_COGNITO_DOMAIN` unset so Google sign-in stays off.

### Rehearsal checklist

Use a non-private script read aloud. Keep DevTools open on the Network and
Console tabs; the console should show no signed URL.

1. Signed in, start a new presentation and record. Within a few seconds, grey
   partial words appear and settle into final words. The pace display updates.
2. Pause, wait, then resume. The earlier words stay. New words continue after
   them; each resume opens a new 60-second session. The pace ignores the paused
   time.
3. Stop. The last words settle, and the take is kept for playback.
4. Submit. The recording uploads and processes normally.
5. Cancel and discard: start recording, then discard the take. The live stream
   closes (its WebSocket ends in DevTools) and no recording is kept.
6. Connection failure: start recording, then block
   `transcribestreaming.us-east-2.amazonaws.com` (DevTools, Network request
   blocking) or switch the network off briefly.
   - The notice says live transcription is unavailable.
   - Recording continues.
   - After you stop, the take can still be submitted and processes.
7. Signed out, open the 2-minute practice and record.
   - The notice asks to sign in for the live transcript.
   - Recording works.
   - Sign-in is requested before the score is saved.
8. Check the recorder's note that Amazon Transcribe receives microphone audio
   while recording (signed in only).

Mocked unit and browser tests passing does not show that the real stream
works; only this checklist on real AWS does.

## 6. Enabling it on the hosted site (later, separate)

Only after the checklist passes, set `NEXT_PUBLIC_SPEAKUP_AWS_STREAMING=1` for
the hosted build and redeploy the frontend. Repeat checks 1, 6 and 7 on
`https://ds3speakup.vercel.app`. To turn it off, rebuild without the variable;
the backend route can stay in place unused.

## Rollback

- **Frontend only:** rebuild without `NEXT_PUBLIC_SPEAKUP_AWS_STREAMING`. This
  restores browser speech recognition for everyone, and the backend route can
  stay. Try this first.
- **Backend:** restore the template and API package that were deployed before
  the update. `patch` saved both:

```bash
ROLLBACK_KEY="deployments/speakup-dev/templates/rollback-before-live-transcription-$SHA.yaml"
aws s3api put-object --bucket "$BUCKET" --key "$ROLLBACK_KEY" --body "$OUT/rollback-template.yaml" --query VersionId --output text
aws cloudformation create-change-set --stack-name "$STACK" --change-set-name "rollback-live-transcription-$SHA" \
  --template-url "https://$BUCKET.s3.$AWS_REGION.amazonaws.com/$ROLLBACK_KEY" \
  --parameters "file://$OUT/rollback-parameters.json" --capabilities CAPABILITY_IAM
aws cloudformation wait change-set-create-complete --stack-name "$STACK" --change-set-name "rollback-live-transcription-$SHA"
aws cloudformation describe-change-set --stack-name "$STACK" --change-set-name "rollback-live-transcription-$SHA" \
  --query 'Changes[].ResourceChange.{Action:Action,Id:LogicalResourceId,Replace:Replacement}' --output table
# Expect: Remove CreateTranscriptionStreamRoute; Modify ApiFunctionRole, ApiFunction, UploadTriggerFunction.
aws cloudformation execute-change-set --stack-name "$STACK" --change-set-name "rollback-live-transcription-$SHA"
aws cloudformation wait stack-update-complete --stack-name "$STACK"
```

The uploaded objects are versioned and immutable, so the previous API package
is still available. After either rollback, the existing demo configuration
(browser live words, batch processing) keeps working.
