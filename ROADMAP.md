# Roadmap

What we hope to do in 2027. These are plans, not promises: Mail2Go is a volunteer project, so the order and the dates depend on who helps. Something matters to you? Comment on its [issue](https://github.com/Tanz2024/mail2go/issues), or open one.

**Principles that will not change:** free, hosted by yourself, no required paid service, no tracking, and nobody is told to come before staff confirm that the parcel is there.

## Needed before version 1.0

These decide whether we can call Mail2Go ready for daily use. Everything else on this page is optional.

- [ ] Tested in Safari and Firefox, on real phones and on a Linux server
- [ ] Staff pages load in parts, so that a long history does not slow them down
- [ ] Measured with many people working at once
- [ ] Updating from one version to the next is tested
- [ ] An independent look at the security
- [ ] A trial at a real parcel desk

## Plan for 2027

| When | Theme | Work | Already there |
| --- | --- | --- | --- |
| **January to March** | A solid base | Safari, Firefox and real phones · Staff view in parts · Load measurement · Screen reader test · Ready-made container images | Tests in Chromium, automatic accessibility checks, building from source |
| **April to June** | Larger buildings | Advanced search with pages · Directory of members and rooms · Shelving a whole delivery at once · Parcel statistics with PostgreSQL | Simple search, adding members by command, batch scanning and CSV import of up to 500 parcels, statistics in the SQLite trial |
| **July to September** | On every phone, in more languages | Installable app with an offline page · Telegram and other channels · Push notifications · More languages · Email in the person's language · Administration pages in Malay · Couriers of more countries | Web app manifest, email, English and Malay, courier guessing for Malaysia |
| **October to December** | Working with other systems | API with tokens · Webhooks · Design for a courier portal and smart lockers | An internal API |

## Later, or if someone needs it

- WhatsApp messages. They need a business account and may cost money, so only ever as an option
- A courier portal and smart lockers, after their design
- RFID readers. USB barcode scanners that type like a keyboard can already be used in the tracking field, but have not been tested with real devices
- Ready-made connections to property management systems, after the API
- Couriers beyond the built-in list, named by the operator
- A metrics endpoint for Prometheus
- Continuous archiving of the database, to lose minutes instead of a day
- Neutral names in the code: `student`, `university` and `campus` today mean member, organisation and site

## Not planned

- Tracking parcels at the courier
- Payments
- Recognising people by face, or by the name on a label alone
- Measuring the performance of individual members of staff
