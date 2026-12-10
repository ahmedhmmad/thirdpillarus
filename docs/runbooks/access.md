# Access: short-lived credentials only

No IAM users and no access keys exist anywhere in this system (CDK tests assert that no `AWS::IAM::User` or
`AWS::IAM::AccessKey` is synthesized). Everything uses temporary credentials:

- **Deploys:** GitHub Actions assumes `bms-<env>-github-deploy` through OIDC. `MaxSessionDuration` is 1 hour.
- **Operators:** IAM Identity Center (SSO). This is set up by hand, not in CDK: it is a one-time, account-level setup
  that depends on AWS Organizations.

## Order (nothing happens before the credit is confirmed)

Identity Center needs AWS Organizations, and there is no IAM user to work with in the meantime (root cannot assume
roles, and IAM users are forbidden). So, **only after the user confirms the nonprofit credit is redeemed and active on
479323463192**, the first actions in the account are, in this order:

1. **Root** (with MFA) creates the Organization: `backup-account.md`, gated section, step 1.
2. **Root** enables Identity Center and creates `BmsAdmin` (1 h, MFA required) and the operator users: the steps below.
3. Root signs out and is not used again except for break-glass. **Everything after this** (`cdk bootstrap`, `cdk deploy`,
   SSM parameters, the bms-backup account) is done through `aws sso login` with `BmsAdmin`.

## Identity Center setup (management account 479323463192, us-east-1)

1. Console > IAM Identity Center > **Enable** (organization instance), home region us-east-1.
2. Settings > Authentication > **Multi-factor authentication**: "Every time they sign in", "Security keys and built-in
   authenticators" plus "Authenticator apps"; "If a user does not yet have a registered MFA device": **Require them to
   register an MFA device at sign in**.
3. Permission sets:
   - `BmsAdmin`: AWS managed `AdministratorAccess`, **session duration 1 hour**.
   - `BmsReadOnly`: AWS managed `ReadOnlyAccess`, session duration 1 hour.
4. Users / groups: create each operator (their work email) and a group `bms-admins` and `bms-readonly`.
5. AWS accounts > 479323463192 (and `bms-backup` once it exists) > Assign users or groups: `bms-admins` ->
   `BmsAdmin`, `bms-readonly` -> `BmsReadOnly`. Give admin to as few people as possible.

## CLI

```bash
aws configure sso          # SSO start URL from the Identity Center dashboard, region us-east-1,
                           # pick the account and permission set; name the profile e.g. bms-admin
aws sso login --profile bms-admin
export AWS_PROFILE=bms-admin
aws sts get-caller-identity
```

Sessions expire after 1 hour; run `aws sso login` again.

## Root user

- Hardware or virtual **MFA on root** (two devices if possible), stored with two officers.
- **No root access keys**: IAM > Security credentials as root, confirm "Access keys: none". Delete any that exist.
- Root is used for **break-glass only** (account recovery, billing tasks that require root). Log every use in the
  incident log. CloudTrail records root sign-ins.
