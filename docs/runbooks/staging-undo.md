# Undo a trial on staging

Staging only. In production nothing is undone this way: a mistake with money is corrected by a reversal (spec §5).

Needs Git Bash, the AWS CLI and the `bms-staging` profile (`access.md`). From the repository root:

```sh
export AWS_PROFILE=bms-staging AWS_REGION=eu-central-1
infra/scripts/staging-snapshot.sh                      # before the trial: prints the snapshot's name
infra/scripts/staging-restore.sh                       # lists the snapshots
infra/scripts/staging-restore.sh bms-staging-test-...  # after the trial: back to that snapshot
infra/scripts/staging-restore.sh --at 2027-01-02T10:00:00Z   # without a snapshot: a moment of about the last day, in UTC
```

- **What goes:** everything anybody saved in staging after that point, not only the trial. Tell the others first.
- **How long:** RDS usually needs 15 to 30 minutes to restore, while staging still runs; then staging is down while the names are swapped and the host starts. Do not deploy meanwhile.
- **How it works:** the restored instance takes over the name of the running one, so the address, Parameter Store and CloudFormation stay as they are. The host then runs the migrations that came after the restore point.
- **What does not go back:** uploaded files, sign-in accounts made in Cognito after that point (they have no user in the system any more) and messages already sent. A message that was waiting at that point is sent again, if staging may send to that number or address.
- **Secrets:** a database password or the ID-number key changed after that point no longer fits the restored data.
- **Afterwards:** the replaced database is kept as `<name>-old-<time>` and billed. The script prints the command that deletes it. Snapshots also stay until deleted.
- **If it fails:** the script says what to run. Until "stopping the host" staging was not touched.
