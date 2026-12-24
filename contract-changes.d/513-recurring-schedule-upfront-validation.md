bump: patch
---
Issue #513: `create_schedule` now rejects self-directed payees/releasers and due-time or refund-window arithmetic overflow before storing a schedule. No public contract surface or error codes changed.