# Buildings and collection points

```
Organisation        Riverside Apartments
└── Site            Building A, Building B        (a building or campus)
    └── Collection point   Front desk, Lobby      (where staff work)
        └── Shelf or slot  A-01, A-02 …           (storage)
```

Add more at any time; names must be unique.

```bash
docker compose run --rm manage add-site   --name "Building B"
docker compose run --rm manage add-centre --site building-b --name "Lobby" \
  --address "2 River Road" --hours "Daily 8:00-20:00" --racks A,B --levels 5
```

Administrators change shelves later under Staff → Administration → Storage. A **shared shelf** holds many parcels up to its capacity; a **numbered slot** holds one. The database enforces both limits, also when two people register parcels at the same moment.

## What works

- Any number of sites, collection points and shelves in one organisation.
- Each member belongs to a site. Parcels are matched only to members of the site that received them.
- Staff see and handle only the collection point they work at. `manage move-staff` moves someone to another one. Staff on the eligibility list can choose their own on the site.
- Permissions can cover the organisation, one site or one collection point.
- Members see where each parcel is waiting, with its address and hours.

## What does not

- **One organisation per installation.** The tables could hold more, but the pages and set-up assume one. Run a second installation for a second organisation.
- A member belongs to one site at a time. A member of staff works at one collection point at a time.
- A parcel cannot be transferred between collection points. Register it again at the other one.
- Tracking numbers are unique in each collection point, not across all of them.
- Sites and collection points are created with the `manage` command, not in the browser, and cannot yet be renamed or closed there.
- A shelf suggestion considers size and free space, not walking distance or opening hours.
