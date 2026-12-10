# Amazon RDS CA bundle

`rds-global-bundle.pem` is the Amazon RDS global CA bundle (all regions, all RDS root CAs), downloaded on 2026-12-10 from
https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem

SHA-256: `90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b`

It is baked into the api and worker images at `/etc/bms/rds-ca.pem` (infra/docker/Dockerfile). Every Postgres URL
uses `sslmode=verify-full&sslrootcert=/etc/bms/rds-ca.pem`: node-postgres (pg-connection-string 2.x) treats
`sslmode=require` as verify-full, and Node does not trust the RDS CA on its own. Never use `rejectUnauthorized=false`
or `sslmode=no-verify`.

Refresh: download the same URL, check the SHA-256 against a second download, update the hash above, rebuild images.
`.gitattributes` keeps the file byte-exact (`-text`).
