Issue #512: streamed escrow `withdraw` now emits a `Withdrawn` event after a
successful payee transfer, including the paid amount and running withdrawn
total. Failed and unauthorized withdrawals emit no event.
