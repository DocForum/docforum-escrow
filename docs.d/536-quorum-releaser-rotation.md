---
file: README.md
section: Prepare, sign elsewhere, submit
---

The SDK also supports M-of-N releaser rotation through
`prepareRotateReleaserWithApprovals`. Distinct current releasers must meet
the configured threshold, and the payer must authorize unless included
among the approvers. The outgoing releaser may approve its own replacement.
