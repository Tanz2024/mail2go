# Passkeys (Mail2Go ID)

Optional sign-in with a fingerprint, face, device PIN or security key instead of a password. It is off by default and needs PostgreSQL, HTTPS and working email.

It has been tested with software and simulated authenticators, not yet with a range of real devices. Try it with a few people first.

## Turn it on

| Setting | Value |
| --- | --- |
| `UNIMAIL_ID_ENABLED` | `true` |
| `UNIMAIL_ID_RP_ID` | Your domain, for example `parcels.example.org`. **It cannot change later**: passkeys are tied to it. |
| `UNIMAIL_MEMBER_EMAIL_DOMAINS`, `UNIMAIL_STAFF_EMAIL_DOMAINS` | Who may enrol or apply |
| `UNIMAIL_REGISTRATION_UNIVERSITY_ID` | `org`, unless you chose another id at set-up |
| `UNIMAIL_ID_PILOT_ALLOWED_EMAILS` | Optional: only these addresses can enrol during a trial |

People find it at `/id`. Password sign-in keeps working. To switch it off, set `UNIMAIL_ID_ENABLED=false`.

## How people get in

| Who | What they prove | Result |
| --- | --- | --- |
| Member, first time | A link sent to an address that matches your rules | Account, then a passkey |
| Anyone, later | The passkey | Signed in |
| Staff, first time | A link sent to a work address, and a staff number | A request only |
| Staff approval | An administrator approves, after a passkey check in the last 10 minutes | Access to one collection point and a link to add a passkey |
| Member who lost a device | A link sent to their address | Other sessions end; they can add a new passkey |
| Staff who lost a device | Approval by another administrator, then the link | All old passkeys and sessions are removed |

Administrators can only give permissions they hold themselves, and cannot approve themselves.

## Protection

| Risk | What prevents it |
| --- | --- |
| Phishing and stolen passwords | A passkey works only on your domain |
| Replaying a sign-in | Challenges are random, work once and expire after 5 minutes |
| Copied security key | The signature counter must increase |
| Finding out who has an account | The same reply either way |
| Taking over staff through email alone | Recovery needs another administrator too |
| Stolen session | New token at each sign-in, time limits, and a list of devices to sign out |

Fingerprints and faces never leave the device. The server stores a public key.

## Limits

- One administrator is enough for each decision; there is no two-person approval.
- You must check for yourself that a staff applicant is who they say they are.
- There is no list of permitted authenticator models.
- No independent security assessment has been made.
