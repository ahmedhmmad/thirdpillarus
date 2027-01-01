# Create the first System Admin (once per environment)

A new environment has no users, so nobody can sign in to create one. `apps/api/scripts/create-first-admin.ts` creates
the first System Admin. It:

- **refuses** (exit 2, `refused: an active System Admin already exists`) while any active user holds `system_admin`.
  After the first admin exists, create every other account from the Users screen ("Create user" or "Invite");
- creates the Cognito user with a generated temporary password (Cognito sends no email), then the `users` row bound to
  its `sub`, plus `system_admin` in every country, in one database transaction. If the database step fails, it deletes
  the Cognito user again;
- writes one business audit row per grant (`role_change`, reason `first System Admin (create-first-admin script)`)
  with no acting user (`user_id` null), as for every system action;
- prints the temporary password **once**, to your terminal. Nothing else it writes contains the password, and the
  password is not stored anywhere.

At first sign-in the person must choose a new password: the hosted UI does this because the user is in
`FORCE_CHANGE_PASSWORD`. Two-step sign-in (TOTP) is optional: the pool's MFA is OPTIONAL, and each person turns it on
under "Two-step sign-in" in the web app. The temporary password expires after 3 days
(pool `tempPasswordValidity`). The script will not run again once the admin exists, so if it expires unused, set a new
temporary password on the same Cognito user (the `users` row and grants stay as they are). The password must not
appear in any process's arguments (other local users can list them), so it goes to the CLI in a 0600 JSON file:

```bash
# AWS_PROFILE and COGNITO_USER_POOL_ID set as in "Steps" below; EMAIL is the admin's address.
read -rs TMP_PW   # type a new policy-compliant password; it is not echoed or kept in shell history
f="$(umask 077 && mktemp)"
printf '%s' "$TMP_PW" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>process.stdout.write(JSON.stringify(
  {UserPoolId:process.env.COGNITO_USER_POOL_ID,Username:process.argv[1],Password:d,Permanent:false})))' "$EMAIL" > "$f"
unset TMP_PW
native="$f"; if command -v cygpath >/dev/null 2>&1; then native="$(cygpath -m "$f")"; fi   # Git Bash: aws is a Windows program
aws cognito-idp admin-set-user-password --cli-input-json "file://$native"
rm -f "$f"
```

(`printf` is a shell builtin, so the password never becomes a command-line argument.)

## Why it runs on your machine, not through `ssm-run.sh`

`ssm-run.sh` sends a command to the host, and SSM keeps the command's output in its history, which would keep the
password. So the script runs on the operator's machine, signed in to AWS as `BmsAdmin` (`access.md`, "CLI"), and reaches the private database through an SSM port-forward via the host:
the same path as first-deploy step 4. It connects with the API's own login (`bms_api`, password in SSM), like the API.

## Preconditions

- The environment is deployed and migrated (`first-deploy.md` steps 1-5 and 7).
- A checkout of this repository at the deployed commit, with dependencies installed (`pnpm install`).
- The AWS CLI and the Session Manager plugin.

## Steps

Use a separate AWS CLI profile per environment (`aws configure sso`, `access.md`), so staging credentials can never
be used against production or the other way round. Below they are called `bms-staging` and `bms-prod`;
use your own names if they differ, but never one profile for both. The commands are for staging; for production, see
the end.

Terminal 1, the tunnel (leave it running):

```bash
export AWS_PROFILE=bms-staging AWS_REGION=us-east-1 ENV_NAME=staging
aws sso login
aws sts get-caller-identity   # check the account is the one this environment lives in
INSTANCE_ID="$(aws cloudformation describe-stacks --stack-name "bms-${ENV_NAME}-compute" \
  --query "Stacks[0].Outputs[?OutputKey=='HostInstanceId'].OutputValue" --output text)"
RDS_HOST="$(aws ssm get-parameter --name /bms/db/host --query Parameter.Value --output text)"
aws ssm start-session --target "$INSTANCE_ID" --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters "{\"host\":[\"$RDS_HOST\"],\"portNumber\":[\"5432\"],\"localPortNumber\":[\"15432\"]}"
```

TLS is verified against the RDS CA, so the client must use the RDS endpoint name. For the session, add
`127.0.0.1 <RDS_HOST>` to your hosts file (`/etc/hosts`, or `C:\Windows\System32\drivers\etc\hosts`).

Without admin rights to the hosts file (common on Windows), resolve the name inside the script's own process instead.
TLS still verifies against the RDS name, and no system file changes. In terminal 2, before running the script:

```bash
export TUNNEL_HOST="$RDS_HOST" NODE_OPTIONS="--require $PWD/infra/scripts/tunnel-dns.cjs"
```

and `unset NODE_OPTIONS TUNNEL_HOST` afterwards. In Git Bash, also `export MSYS_NO_PATHCONV=1`, so that `/bms/...`
parameter names are not rewritten as Windows paths.

Terminal 2, from the repository root:

```bash
export AWS_PROFILE=bms-staging AWS_REGION=us-east-1
RDS_HOST="$(aws ssm get-parameter --name /bms/db/host --query Parameter.Value --output text)"
export COGNITO_USER_POOL_ID="$(aws ssm get-parameter --name /bms/cognito/user-pool-id --query Parameter.Value --output text)"
API_PW_ENC="$(aws ssm get-parameter --with-decryption --name /bms/db/api-password --query Parameter.Value --output text \
  | node -e 'process.stdin.on("data",d=>process.stdout.write(encodeURIComponent(String(d).trim())))')"
export DATABASE_URL="postgres://bms_api:${API_PW_ENC}@${RDS_HOST}:15432/bms?sslmode=verify-full&sslrootcert=$PWD/infra/certs/rds-global-bundle.pem"
unset API_PW_ENC

cd apps/api   # run from apps/api so tsx uses the API's tsconfig
npx tsx scripts/create-first-admin.ts --email admin@example.org --name-en "Full Name" --name-ar "الاسم الكامل" --locale ar
unset DATABASE_URL
```

- `--email` and `--name-en` are required; `--name-ar` and `--locale` (`ar` default, or `en`) are optional.
- Do not redirect or pipe the output to a file. Give the password to the person over a channel other than the one
  that carries their email address (for example, read it out on a call), and clear your terminal afterwards.
- Exit codes: 0 created; 2 refused (an active System Admin exists, or the email is already a user); 64 bad arguments or
  missing environment; 1 any other failure (the Cognito user has been removed again).

Then close the tunnel (Ctrl-C in terminal 1) and remove the hosts-file line.

Check: the person signs in through the web app, sets a new password, and sees the Users screen.
`GET /api/audit` shows the `role_change` rows with no user.

## Production

The same steps, in both terminals, with the production profile and environment instead:

```bash
export AWS_PROFILE=bms-prod AWS_REGION=eu-central-1 ENV_NAME=prod   # terminal 1
export AWS_PROFILE=bms-prod AWS_REGION=eu-central-1                 # terminal 2
```

Run `aws sso login` and check `aws sts get-caller-identity` shows the production account before going on. Use a
checkout of the commit that is deployed to production. Run it once, right after the first production deploy, for the officer who will own user
administration. Create the second System Admin from the Users screen straight away: nobody can change
their own permissions, and the system refuses to remove a System Admin when fewer than two would remain.
Locking or unlocking a country needs only one.

## Make another System Admin

A System Admin has full access to the whole system: `system_admin` in every country, the same as the first admin. Do
this from the Users screen, signed in as a System Admin:

- **New person:** in the create form, tick "System Admin (full access to the whole system)".
- **Existing user:** give a reason, press "Make System Admin (full access)", then confirm "Yes, make System Admin".
  Only the countries the person does not already hold are added, with one audit row per new grant.
- The minimum-System-Admins floor still applies when revoking.

### Two-step sign-in (TOTP) is optional

Each person turns it on or off on the "Two-step sign-in" page (sidebar link, `/account/two-step`): scan the QR code and
enter a 6-digit code. People who sign in with Google or Microsoft manage it in that account instead. Anyone who had
already set up an authenticator keeps it until they turn it off.

If someone loses their phone, a System Admin presses "Reset two-step sign-in" on the Users screen. The reset needs a
reason (the Reason field at the top of the Manage panel) and a confirmation ("Yes, reset"). It is audited with that
reason; the person can then sign in with their password and set it up again. An admin may reset their own two-step
sign-in this way too (for example after replacing their phone while still signed in). A person who has no password
sign-in here (Google or Microsoft) is refused with a clear message: their account provider manages it.
