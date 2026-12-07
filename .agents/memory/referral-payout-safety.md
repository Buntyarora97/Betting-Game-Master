---
name: Referral payout safety
description: Rules for enabling signup bonuses, referrer bonuses, and bet commissions.
---
Do not activate or alter automatic signup/referral wallet payouts until the user confirms who receives each payout, what event triggers it, and the amount or percentage.

**Why:** These settings can create real wallet credits. Existing labels do not settle whether a referrer is paid once or on every deposit, or whether a signup bonus applies to every user or only referred users.

**How to apply:** Keep unimplemented payout controls read-only and clearly labeled. Once the user confirms the rules, implement the payout flow transactionally and add idempotency and tests before enabling the controls.
