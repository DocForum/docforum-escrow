`transfer_payee` on a split escrow now fails with
`SplitPayeeTransferUnsupported` instead of succeeding without moving the
payout. The TypeScript, Go and Python SDKs recognise the new error.
