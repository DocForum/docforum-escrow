Fixed the last two nightly testnet soak failures against contract 3.5.0.
`getEscrow` mapped a reclaimed escrow's `NotFunded` contract error to an untyped
empty `Error`, so `accept` after `cancel` failed with the wrong error. The failed
pooled round test still expected `Funded` after the final refund claim, which has
settled the round as `Refunded` since #404.
