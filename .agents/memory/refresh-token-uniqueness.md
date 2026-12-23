---
name: Refresh token uniqueness
description: Why persisted refresh sessions require unique token IDs and rotation.
---

Refresh JWTs need a unique `jti`, and the server should rotate the stored refresh token after each successful refresh. Compare the presented token to the one stored for the account; clear that stored token when an administrator resets the MPIN.

**Why:** JWTs often use second-resolution `iat` values. Issuing a token for the same account twice in one second can produce an identical token, so an older session may appear valid after a password reset or a new login.

**How to apply:** When changing refresh-token signing, persistence, or reset behavior, test two logins in the same second, stale-token rejection, and single-use refresh rotation.
