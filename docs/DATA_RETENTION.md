# Keeping and deleting records

Mail2Go keeps everything until you decide otherwise. Deleting takes three separate decisions, so it cannot happen by accident:

1. **The operator allows it** with `UNIMAIL_RETENTION_DELETION` in `.env`:

   | Value | Effect |
   | --- | --- |
   | `off` (default) | Nothing can be deleted, whatever an administrator sets |
   | `manual` | An administrator or the operator deletes, and confirms each time |
   | `automatic` | As `manual`, and the worker also deletes every hour |

   Run `docker compose up -d` after changing it.

2. **An administrator sets a period** under Staff → Administration → Retention: 30 days to 10 years for each kind of record, with a reference to the decision, such as the minutes of a meeting. A period without a reference has no effect.

3. **Someone confirms**, unless you chose `automatic`. The page shows how many records will go. If the numbers have changed since, nothing is deleted and you look again.

Ask whoever is responsible for privacy at your organisation how long to keep records. Mail2Go does not suggest a period, and this page is not legal advice.

## What is deleted

| Kind | Age counts from | What goes |
| --- | --- | --- |
| Collected parcels | Collection | The parcel and everything attached to it: codes, handover record, notes, claims, its notifications and email |
| Returned parcels | Return | The same |
| Notifications | Sending | The notification and its email |
| Sent email | Creation | The stored copy of the message. Email still waiting to be sent stays |
| Parcel history | The event | Entries in the audit log about parcels |

These always stay:

- parcels that have not been collected or returned, however old;
- parcels with an open claim, pickup request or return case;
- everything under a legal hold;
- the security log: sign-ins, permissions, settings and deletions.

Every deletion is itself recorded in the audit log, with the kind and number of records but no personal data.

Only an administrator with the retention permission for the whole organisation can delete. Site administrators can see the figures for their own site.

## Legal holds

Place a hold on a parcel, person, collection point or site when records must be kept, for example during a dispute. Holds win over every period and over erasure until someone releases them.

## Erasing one person

For someone who asks to be forgotten. First make sure that the request really comes from them. Use the Retention page, or:

```bash
docker compose run --rm manage erase-person --email person@example.org                    # shows what would happen
docker compose run --rm manage erase-person --email person@example.org --confirm ERASE
```

This removes their account, ways to sign in, contact details, eligibility entry, delivery reference, messages, claims and pickup requests. Parcels they collected stay for your statistics, without a name, number or note.

It is refused while they have a parcel waiting, are under a legal hold, or still have staff access. Finish that first.

What it cannot reach:

- **Backups** made earlier. They still contain the person until they are replaced: after 14 days on this computer and 30 days off-site, unless you changed that. If you restore one, erase the person again. Keep a private list of erasures for this.
- Email already delivered, exported CSV files, printed labels and the logs of your mail server or proxy.
- Text that staff typed about this person into the record of someone else, if it does not contain their exact name, email address or number.

## From the command line

```bash
docker compose run --rm manage delete-old                      # shows what is past its period
docker compose run --rm manage delete-old --confirm DELETE
```

## Always tidied up

Whatever the setting, the worker removes expired sessions, used or expired links and codes, and old rate-limit counters every hour. They are of no use to anyone.

The SQLite trial shows the figures but never deletes.
